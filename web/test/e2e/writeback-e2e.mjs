import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

const page = process.argv[2];
let table = "/survey/tags_writeback_test.csv";
const a = "/survey/a.jpg", b = "/survey/b.jpg";
let tableCsv = [
    "path,species,individual,rating,datetime",
    a + ",Fox,A1,1,2026-01-01",
    a + ",Owl,,1,2026-01-01",
    b + ",Owl,,2,2026-01-02",
].join("\n");
const submissions = [];
let releaseTable, releaseApply, batch = false;
const hold = new Promise(resolve => { releaseApply = resolve; });
const ready = new Promise(resolve => { releaseTable = resolve; });
const bridge = createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", new URL(page).origin);
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Caracal-View");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST");
    res.setHeader("Access-Control-Expose-Headers", "X-Caracal-View");
    if (req.method === "OPTIONS") return res.end();
    switch (req.url) {
        case "/test/info": return res.end(JSON.stringify({ bridge: 1, table, capabilities: batch ? { batchWriteback: true } : undefined }));
        case "/test/table":
            await ready;
            res.setHeader("X-Caracal-View", "synthetic-view");
            return res.end(tableCsv);
        case "/test/missing": return res.end("[]");
        case "/test/apply": {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const submission = JSON.parse(Buffer.concat(chunks));
            submissions.push({ ...submission, view: req.headers["x-caracal-view"] });
            if (submissions.length === 5) await hold;
            if (submissions.length === 6) {
                res.write('{"results":');
                await delay(40);
                return res.destroy();
            }
            if (submissions.length === 7) return res.end(JSON.stringify({
                results: Object.keys(submission.fields).map((path, i) => i < 2
                    ? { path, status: "retry", code: i ? "missing" : "failed" }
                    : { path, status: "applied", code: "written" }),
            }));
            if (batch) return res.end(JSON.stringify({ results: Object.keys(submission.fields).map(path =>
                ({ path, status: "applied", code: path === a ? "written" : "already" })) }));
            if (submissions.length === 4) return res.end(JSON.stringify({
                results: [{ path: b, status: "retry", detail: "XMP conflict" }],
            }));
            if (submissions.length === 2) return res.end(JSON.stringify({ results: {} }));
            const results = Object.keys(submission.fields).map(path => ({
                path, status: submissions.length === 1 && path === b ? "retry" : "applied",
                detail: "Next confirmation batch; retry remaining edits",
            }));
            return res.end(JSON.stringify({ results }));
        }
        default: res.writeHead(404).end();
    }
});
await new Promise(resolve => bridge.listen(0, "127.0.0.1", resolve));
const cdp = "http://127.0.0.1:9223";
const tab = await (await fetch(cdp + "/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(resolve => ws.once("open", resolve));
let id = 0;
const pending = new Map();
ws.on("message", bytes => {
    const reply = JSON.parse(bytes);
    pending.get(reply.id)?.(reply);
    pending.delete(reply.id);
});
function send(method, params) {
    return new Promise(resolve => {
        pending.set(++id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
    });
}
async function ev(expression) {
    const { result } = await send("Runtime.evaluate", { expression, returnByValue: true });
    assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
    return result.result.value;
}
async function until(predicate) {
    for (let i = 0; i < 100; i++) {
        if (await predicate()) return;
        await delay(100);
    }
    assert.fail("Timed out after " + submissions.length + " submissions: " + predicate);
}
const apply = 'document.querySelector("#review-export-panel .rv-writeback button")';
try {
    const url = new URL(page);
    url.hash = "review&table=" + encodeURIComponent(table) + "&source=" +
        encodeURIComponent("http://127.0.0.1:" + bridge.address().port + "/test/");
    await send("Page.navigate", { url: url.href });
    await until(() => ev('document.querySelector("#link-note.is-loading")?.getClientRects().length && /Connected to Waxbill|已连接 Waxbill/.test(document.querySelector("#link-note").textContent)'));
    releaseTable();
    await until(() => ev('document.querySelector("#review-summary")?.textContent.includes("2")'));
    await ev('document.querySelector(\'[data-view="table"]\').click()');
    await until(() => ev('document.querySelectorAll("#review-list tbody tr").length === 2'));
    await ev(`window.confirm = () => { window.confirmed = true; return true; };
        document.querySelector('[data-action="select-all"]').click();
        window.changeSpecies = (op, value) => {
            const mode = document.querySelector('.rv-batch-op');
            mode.value = op;
            mode.dispatchEvent(new Event('change', { bubbles: true }));
            document.querySelector('.rv-batch-from').value = "Owl";
            document.querySelector('.rv-batch-species').value = value;
            document.querySelector('[data-action="batch-species"]').click();
        }`);
    const owls = () => ev(`[...document.querySelectorAll("#review-list tbody tr")].filter(row => row.textContent.includes('Owl')).length`);
    await ev('changeSpecies("remove_species", "Cat")');
    assert.ok(await ev('!!document.querySelector(".rv-batch-error").textContent'));
    await ev('changeSpecies("remove_species", "Owl")');
    assert.equal(await owls(), 2);
    assert.ok(await ev('!window.confirmed && document.querySelector(".rv-batch-error").textContent.includes("b.jpg")'));
    await ev('changeSpecies("rename_species", "Fox")');
    assert.equal(await owls(), 0);
    await ev('document.querySelector("#review-undo").click()');
    assert.equal(await owls(), 2);
    await ev(`delete window.confirm; document.querySelector('[data-action="clear-selection"]')?.click()`);
    console.log("ok    batch removal is atomic and species replacement undoes in one step");

    await ev(`document.querySelector("#review-list .rv-time").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        document.querySelector(".rv-observations summary").click()`);
    await until(() => ev('!!document.querySelector("[data-observation]")'));
    assert.deepEqual(await ev(`[...document.querySelectorAll('[data-observation="1"] .rv-behaviors option')].slice(1).map(o => o.value)`),
        ["marking", "vigilance", "investigating", "resting", "feeding", "drinking",
            "social", "mating", "courtship", "parental_care", "grooming", "other"]);
    await ev(`window.setObservation = (name, value) => {
            const input = document.querySelector('[data-observation="1"] [data-field="' + name + '"]');
            input.value = value;
            input.dispatchEvent(new Event("change", { bubbles: true }));
        };
        setObservation("count", "3");
        const toggleChoice = v => document.querySelector('[data-observation="1"] button[value="' + v + '"]').click();
        for (const choice of ["male", "female", "juvenile", "adult", "subadult", "subadult"]) toggleChoice(choice);
        setObservation("behavior", "courtship");
        setObservation("behavior", "parental_care");
        setObservation("behavior", "marking");
        const field = document.querySelector(".rv-description");
        field.value = "private-note,复核\\n第二行";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        document.querySelector('[data-action="close"]').click();
        document.querySelector("#review-export-open").click()`);
    assert.ok(await ev(apply + ".disabled"));
    await ev(`(() => {
        const create = URL.createObjectURL;
        URL.createObjectURL = blob => {
            blob.text().then(csv => { window.noteCsv = csv; });
            return create.call(URL, blob);
        };
        document.querySelector('[data-action="export-download"]').click();
        URL.createObjectURL = create;
        document.querySelector('[data-action="export-close"]').click();
    })()`);
    await until(() => ev("!!window.noteCsv"));
    assert.equal((await ev("window.noteCsv")).split("private-note,复核\n第二行").length, 3);
    assert.equal((await ev("window.noteCsv")).split("3,female|male,adult|juvenile,courtship|parental_care|marking").length, 2);
    console.log("ok    observation attributes stay on the chosen row and behaviors keep input order");
    console.log("ok    viewer note exports on both rows without a pending XMP write");
    await send("Page.reload", {});
    await until(() => ev('document.querySelector("#review-summary")?.textContent.includes("2")'));
    await ev(`document.querySelector('[data-view="table"]').click()`);
    await until(() => ev('!!document.querySelector("#review-list .rv-note-mark")'));
    await ev(`document.querySelector("#review-list .rv-time").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
    await ev('document.querySelector(".rv-observations summary").click()');
    await until(() => ev('!!document.querySelector("[data-observation]")'));
    assert.equal(await ev(`document.querySelector('[data-observation="1"] [data-field="count"]').value`), "3");
    assert.deepEqual(await ev(`[...document.querySelectorAll('.rv-choices [aria-pressed="true"]')].map(b => b.value)`),
        ["female", "male", "adult", "juvenile"]);
    assert.equal(await ev('document.querySelector(".rv-description").value'), "private-note,复核\n第二行");
    await ev(`document.querySelector('[data-action="close"]').click()`);
    console.log("ok    reopening the same table restores the multiline note");
    for (const [i, rating] of [[0, 4], [1, 5]]) {
        await ev(`document.querySelectorAll("#review-list tbody tr")[${i}].querySelector('[data-action="rate"][data-value="${rating}"]').click()`);
    }
    await ev('document.querySelector("#review-export-open").click()');
    async function submit(n) {
        await ev(apply + ".click()");
        await until(async () => submissions.length === n && await ev(apply + ".getAttribute('aria-busy') === 'false'"));
        return submissions[n - 1];
    }
    const first = await submit(1);
    assert.doesNotMatch(first.csv, /description|private-note|count|female|courtship|parental_care|behavior/);
    assert.equal(first.view, "synthetic-view");
    assert.deepEqual(first.fields, { [a]: ["rating"], [b]: ["rating"] });
    assert.equal(first.csv.split(a).length - 1, 2);
    const status = () => ev('document.querySelector("#review-export-panel [role=status]").textContent');
    const summary = await status();
    assert.match(summary, /Confirmed 1 · Awaiting next batch 1|已确认 1 · 等待下一批 1/);
    assert.match(await ev(apply + ".textContent"), /Continue|下一批/);
    console.log("ok    two edited files, all observation rows and separate per-file outcomes");
    await submit(2);
    assert.match(await status(), /unverified|未核实/i);
    assert.match(await status(), /Confirmed 1|已确认 1/);
    assert.ok((await status()).includes(b));
    console.log("ok    malformed success response preserves the previous acknowledgement");
    const retry = await submit(3);
    assert.deepEqual(retry.fields, { [b]: ["rating"] });
    console.log("ok    retry submits only the failed file");
    assert.ok(await ev(apply + ".disabled"));
    await ev('document.querySelector("#review-undo").click()');
    const undo = await submit(4);
    assert.deepEqual(undo.fields, { [b]: ["rating"] });
    assert.match(undo.csv, /Owl,,2,/);
    assert.match(await status(), /XMP conflict/);
    assert.ok(await ev('document.querySelector("#review-export-panel [role=status] details").open'));
    console.log("ok    undo of an acknowledged rating offers the original value for writeback");
    batch = true;
    await send("Page.reload", {});
    await until(() => ev('/writeback status has not been verified|尚未核实/.test(document.querySelector("#review-note")?.textContent)'));
    assert.equal(submissions.length, 4);
    console.log("ok    reload restores CSV edits and labels the XMP state unverified");
    await ev(`document.querySelector('[data-view="table"]').click()`);
    const row = 'document.querySelector("#review-list tbody tr")';
    await until(() => ev(row + ' != null'));
    await ev('document.querySelector("#review-export-open").click()');
    const scope = () => ev('document.querySelector(".rv-writeback p").textContent');
    assert.match(await ev(apply + ".textContent"), /1 file|1 个文件/);
    const clickInRow = selector => ev(row + ".querySelector(" + JSON.stringify(selector) + ").click()");
    await clickInRow('[data-action="remove"][data-value="A1"]');
    assert.ok(await ev(row + ".querySelector('[data-value=\"A1\"]') !== null"));
    await clickInRow('[data-action="remove"][data-value="Owl"]');
    await clickInRow('[data-action="rate"][data-value="4"]');
    assert.match(await scope(), /Species 1|物种 1/);
    assert.match(await scope(), /Rating 1|评分 1/);
    assert.match(await ev('document.querySelector(".rv-writeback").textContent'), /subset|子集/);
    await ev(apply + ".click()");
    await until(() => submissions.length === 5);
    assert.deepEqual(submissions[4].fields, { [a]: ["rating","species"] });
    assert.match(submissions[4].csv, /Fox,A1,0,/);
    assert.ok(!submissions[4].csv.includes("Owl"));
    console.log("ok    batch capability, empty fields, list replacement and explicit zero rating");
    await clickInRow('[data-action="rate"][data-value="3"]');
    assert.ok(await ev(apply + ".disabled"));
    await ev(apply + ".click()");
    releaseApply();
    await until(() => ev(apply + ".disabled === false"));
    assert.equal(submissions.length, 5);
    assert.doesNotMatch(await scope(), /Species|物种/);
    const next = await submit(6);
    assert.deepEqual(next.fields, { [a]: ["rating"] });
    assert.match(next.csv, /Fox,A1,3,/);
    assert.match(await status(), /unverified|未核实/i);
    assert.equal(submissions.length, 6);
    console.log("ok    edits in flight survive success and disconnection leaves an unverified result");

    table = "/survey/tags_large.csv";
    tableCsv = ["path,species,rating,datetime", ...Array.from({ length: 156 },
        (_, i) => "/survey/" + i + ".jpg,Fox,1,2026-01-02")].join("\n");
    await send("Page.reload", {});
    await until(() => ev('document.querySelector("#review-summary")?.textContent.includes("156")'));
    await ev(`document.querySelector('[data-view="table"]').click()`);
    await until(() => ev(`!!document.querySelector('[data-action="select-all"]')`));
    await ev(`document.querySelector('[data-action="select-all"]').click()`);
    await ev(`document.querySelector('[data-action="batch-rate"][data-value="5"]').click()`);
    await ev(`document.querySelector('[data-action="select-all"]').click()`);
    await ev('document.querySelector("#review-export-open").click()');
    assert.match(await scope(), /Rating 156|评分 156/);
    const many = await submit(7);
    assert.equal(Object.keys(many.fields).length, 156);
    assert.match(await status(), /Confirmed 154|已确认 154/);
    assert.match(await scope(), /Rating 2|评分 2/);
    const remaining = await submit(8);
    assert.deepEqual(Object.keys(remaining.fields).sort(), Object.keys(many.fields).slice(0, 2).sort());
    assert.ok(await ev(apply + ".disabled"));
    console.log("ok    156 files submit together without a selection and only two failed paths remain");

    table = "/survey/tags_conflict.csv";
    tableCsv = ["path,species,description,behavior,datetime",
        a + ",Fox,first,Marking|Nursing,2026-01-01", a + ",Owl,second,,2026-01-01",
        b + ",,,,2026-01-02"].join("\n");
    await send("Page.reload", {});
    await until(() => ev('document.querySelector("#review-summary")?.textContent.includes("2")'));
    await ev(`window.q = selector => document.querySelector(selector);
        window.act = name => q('#review-viewer [data-action="' + name + '"]').click();
        window.typeNote = value => {
            q('.rv-description').value = value;
            q('.rv-description').dispatchEvent(new Event('input', {bubbles:true}));
        };
        q('[data-view="table"]').click()`);
    await until(() => ev('!!q("#review-list .rv-time")'));
    await ev(`q("#review-list .rv-time").dispatchEvent(new MouseEvent("dblclick", {bubbles:true}));
        q(".rv-observations summary").click()`);
    await until(() => ev('!!q("[data-observation]")'));
    assert.ok(await ev('q("#review-viewer").matches(":modal")'));
    assert.ok(await ev('!q(\'[data-observation="0"] .rv-behaviors option[value="marking"]\')'));
    assert.match(await ev(`q('[data-observation="0"] .rv-behaviors button[data-remove-behavior="1"]').textContent`), /Nursing|哺乳/);
    async function escape() {
        for (const type of ["rawKeyDown", "keyUp"]) {
            await send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        }
    }
    await ev(`q('#review-viewer .rv-add[data-field="species"]').click()`);
    assert.ok(await ev('document.activeElement.classList.contains("rv-add-input")'));
    await escape();
    assert.ok(await ev('q("#review-viewer").open && !q(".rv-add-input")'));
    await ev(`act("next"); q(".rv-description").focus(); typeNote("unfinished")`);
    assert.ok(await ev(`!document.activeElement.dispatchEvent(new KeyboardEvent("keydown",
        { key: "Escape", isComposing: true, bubbles: true, cancelable: true })) && document.activeElement.matches(".rv-description")`));
    await escape();
    assert.ok(await ev('q("#review-viewer").open && q(".rv-description").value === "unfinished" && q("#review-undo").disabled'));
    console.log("ok    Escape exits the editor without closing the viewer or saving a draft");
    await ev(`typeNote("   "); act("prev")`);
    assert.ok(await ev('q("#review-undo").disabled && q(".rv-observations").open'));
    console.log("ok    observation panel survives unlabelled media and whitespace creates no undo step");

    await ev(`window.confirm = () => false; typeNote("pending"); q("#mode-time").click()`);
    assert.ok(await ev('location.hash.startsWith("#review") && q("#review-viewer").open && q(".rv-description").value === "pending"'));
    await ev(`act("cancel-note"); window.confirm = () => true; act("unify-note")`);
    assert.ok(await ev('!q("[data-action=unify-note]") && q(".rv-description").value === "first"'));
    console.log("ok    cancelling a conflict keeps the draft and first-note unification is explicit");

    await ev(`window.enterCount = value => {
        const input = q('[data-field=count]');
        input.focus();
        input.value = value;
        input.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter",bubbles:true}));
    };
    enterCount("-1"); act("next")`);
    assert.ok(await ev('q("[data-field=count]")?.getAttribute("aria-invalid") === "true"'));
    await ev(`Storage.prototype.setItem = () => { throw new Error("full"); }; enterCount("3")`);
    assert.ok(await ev('!q(".rv-storage-warning").hidden && !q("#review-storage-warning").hidden'));
    await ev('act("close")');
    assert.ok(await ev('!q("#review-viewer").open && !document.documentElement.classList.contains("rv-viewer-open")'));
    console.log("ok    invalid counts stay editable and failed storage is visible inside and outside viewer");
} finally {
    releaseApply();
    releaseTable();
    ws.close();
    await fetch(cdp + "/json/close/" + tab.id);
    bridge.closeAllConnections();
    await new Promise(resolve => bridge.close(resolve));
}
