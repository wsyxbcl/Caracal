// Synthetic browser timings, including the real UI, WASM and local edit history.
// Each step awaits an image decode. Timings are descriptive, never CI thresholds.
import assert from "node:assert/strict";
import WebSocket from "ws";

async function measure() {
    const q = selector => document.querySelector(selector);
    const viewer = selector => q("#review-viewer " + selector);
    const act = name => viewer('[data-action="' + name + '"]').click();
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    async function until(test) {
        const deadline = performance.now() + 20000;
        while (!test()) {
            if (performance.now() > deadline) throw new Error("Timeout: " + test);
            await frame();
        }
    }
    function upload(selector, files) {
        const data = new DataTransfer();
        for (const file of files) data.items.add(file);
        q(selector).files = data.files;
        q(selector).dispatchEvent(new Event("change", { bubbles: true }));
    }
    const name = i => String(i).padStart(5, "0") + ".jpg";
    const rows = Array.from({ length: 50000 }, (_, i) =>
        name(i) + ",Fox,rock|den,Survey note " + i + " #winter #camera" + i % 20 + ",0");
    upload("#csv-upload", [new File([["path,species,keywords,description,rating", ...rows].join("\n")],
        "viewer-perf-" + crypto.randomUUID() + ".csv", { type: "text/csv" })]);
    await until(() => q("#review-summary")?.textContent);
    q('[data-view="grid"]').click();
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const image = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg"));
    upload("#review-folder-input", Array.from({length: 48}, (_, i) => new File([image], name(i), { type: image.type })));
    await until(() => q("#review-grid .rv-tile img")?.naturalWidth);
    q("#review-grid .rv-tile").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await until(() => viewer("img") && q("#review-viewer-media img")?.complete);
    const filters = q("#review-filters legend");
    const timings = {};
    function time(label, fn) {
        const start = performance.now();
        fn();
        (timings[label] ??= []).push(performance.now() - start);
    }
    let ratingsInPlace = true;
    for (let i = 0; i < 30; i++) {
        const star = viewer('[data-action=rate][data-value="4"]');
        time("rate", () => star.click());
        ratingsInPlace &&= star.isConnected && star.classList.contains("is-on");
        await frame();
        const note = viewer(".rv-description");
        note.value += " edited";
        note.dispatchEvent(new Event("input", { bubbles:true }));
        const start = performance.now();
        time("saveAndNext", () => act("next"));
        await until(() => q("#review-viewer-media img")?.alt === name(i + 1));
        await q("#review-viewer-media img").decode();
        (timings.toDecode ??= []).push(performance.now() - start);
    }
    const filtersReplaced = !filters.isConnected;
    time("close", () => act("close"));
    const stats = {};
    for (const [label, values] of Object.entries(timings)) {
        values.sort((a, b) => a - b);
        stats[label] = [0.5, 0.95].map(p => +values[Math.ceil(p * values.length) - 1].toFixed(2));
    }
    q('[data-view="table"]').click();
    const annotated = [...document.querySelectorAll("#review-list tbody tr")]
        .filter(row => row.querySelector(".rv-note-mark")?.title.endsWith(" edited") &&
            row.querySelectorAll(".rv-star.is-on").length === 4).length;
    return { stats, filtersReplaced, ratingsInPlace, annotated, changed: q("#review-summary").textContent };
}

const cdp = "http://127.0.0.1:9223";
const tab = await (await fetch(cdp + "/json/new?about:blank", {method:"PUT"})).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(resolve => ws.once("open", resolve));
let id = 0;
function send(method, params) {
    return new Promise(resolve => {
        const request = ++id;
        function receive(bytes) {
            const reply = JSON.parse(bytes);
            if (reply.id !== request) return;
            ws.off("message", receive);
            resolve(reply.result);
        }
        ws.on("message", receive);
        ws.send(JSON.stringify({id:request, method, params}));
    });
}
try {
    const loaded = new Promise(resolve => ws.on("message", bytes => {
        if (JSON.parse(bytes).method === "Page.loadEventFired") resolve();
    }));
    await send("Page.enable", {});
    await send("Page.navigate", {url:process.argv[2] + "#review"});
    await loaded;
    const result = await send("Runtime.evaluate", {expression:"(" + measure + ")()", awaitPromise:true, returnByValue:true});
    assert.ok(!result.exceptionDetails, result.exceptionDetails?.exception?.description);
    const data = result.result.value;
    console.log("timing ms [median,p95]", JSON.stringify(data));
    assert.equal(data.filtersReplaced, false);
    assert.equal(data.ratingsInPlace, true);
    assert.equal(data.annotated, 30);
    assert.match(data.changed, /\b30\b/);
    console.log("ok    30 rated and annotated photos survived viewer close");
} finally {
    ws.close();
    await fetch(cdp + "/json/close/" + tab.id);
}
