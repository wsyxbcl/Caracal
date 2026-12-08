import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

const page = process.argv[2];
const table = "/survey/tags_writeback_test.csv";
const a = "/survey/a.jpg", b = "/survey/b.jpg";
const tableCsv = [
    "path,species,individual,rating,datetime",
    a + ",Fox,A1,1,2026-01-01",
    a + ",Owl,,1,2026-01-01",
    b + ",Owl,,2,2026-01-02",
].join("\n");
const submissions = [];
const bridge = createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", new URL(page).origin);
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Caracal-View");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST");
    res.setHeader("Access-Control-Expose-Headers", "X-Caracal-View");
    if (req.method === "OPTIONS") return res.end();
    switch (req.url) {
        case "/test/info": return res.end(JSON.stringify({ bridge: 1, table }));
        case "/test/table":
            res.setHeader("X-Caracal-View", "synthetic-view");
            return res.end(tableCsv);
        case "/test/missing": return res.end("[]");
        case "/test/apply": {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const submission = JSON.parse(Buffer.concat(chunks));
            submissions.push({ ...submission, view: req.headers["x-caracal-view"] });
            if (submissions.length === 2) return res.end(JSON.stringify({ results: {} }));
            const results = Object.keys(submission.fields).map(path => ({
                path, status: submissions.length === 1 && path === b ? "retry" : "applied",
                detail: "fixture",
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
    assert.fail("Timed out: " + predicate);
}
const apply = 'document.querySelector("#review-export-panel > button")';
try {
    const url = new URL(page);
    url.hash = "review&table=" + encodeURIComponent(table) + "&source=" +
        encodeURIComponent("http://127.0.0.1:" + bridge.address().port + "/test/");
    await send("Page.navigate", { url: url.href });
    await until(() => ev('document.querySelector("#review-summary")?.textContent.includes("2")'));
    await ev('document.querySelector(\'[data-view="table"]\').click()');
    await until(() => ev('document.querySelectorAll("#review-list tbody tr").length === 2'));
    for (const [i, rating] of [[0, 4], [1, 5]]) {
        await ev(`document.querySelectorAll("#review-list tbody tr")[${i}].querySelector('[data-action="rate"][data-value="${rating}"]').click()`);
    }
    await ev('document.querySelector("#review-export-open").click()');
    async function submit(n) {
        await ev(apply + ".click()");
        await until(async () => submissions.length === n && await ev(apply + ".disabled === false"));
        return submissions[n - 1];
    }
    const first = await submit(1);
    assert.equal(first.view, "synthetic-view");
    assert.deepEqual(first.fields, { [a]: ["rating"], [b]: ["rating"] });
    assert.equal(first.csv.split(a).length - 1, 2);
    assert.ok(await ev('document.querySelector("#review-export-panel [role=status]").textContent.includes("fixture")'));
    console.log("ok    two edited files, all observation rows and separate per-file outcomes");
    await submit(2);
    const status = () => ev('document.querySelector("#review-export-panel [role=status]").textContent');
    assert.match(await status(), /Invalid per-file results|逐文件结果格式异常/);
    assert.ok((await status()).includes(a));
    console.log("ok    malformed success response preserves the previous acknowledgement");
    const retry = await submit(3);
    assert.deepEqual(retry.fields, { [b]: ["rating"] });
    console.log("ok    retry submits only the failed file");
    await ev('document.querySelector("#review-undo").click()');
    const undo = await submit(4);
    assert.deepEqual(undo.fields, { [b]: ["rating"] });
    assert.match(undo.csv, /Owl,,2,/);
    console.log("ok    undo of an acknowledged rating offers the original value for writeback");
    await send("Page.reload", {});
    await until(() => ev('/writeback status has not been verified|尚未核实/.test(document.querySelector("#review-note")?.textContent)'));
    assert.equal(submissions.length, 4);
    console.log("ok    reload restores CSV edits and labels the XMP state unverified");
} finally {
    ws.close();
    await fetch(cdp + "/json/close/" + tab.id);
    bridge.closeAllConnections();
    await new Promise(resolve => bridge.close(resolve));
}
