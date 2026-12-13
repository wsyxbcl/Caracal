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
} finally {
    releaseApply();
    releaseTable();
    ws.close();
    await fetch(cdp + "/json/close/" + tab.id);
    bridge.closeAllConnections();
    await new Promise(resolve => bridge.close(resolve));
}
