// Species: the new taglist (protection levels), the richness and protection
// Media: until files are linked, the way to link them sits at the top of the files.
//   node link-prompt-e2e.mjs <caracal url> <bridge base>
// Media: until files are linked, the way to link them sits at the top of the files.
//   node link-prompt-e2e.mjs <caracal url> <bridge base>
import WebSocket from "ws";
import { writeFileSync, mkdirSync } from "node:fs";
const [page, base, shots] = process.argv.slice(2);
if (shots) mkdirSync(shots, { recursive: true });
const here = (f) => new URL(f, import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } if (d.method === "Runtime.exceptionThrown") errs.push(d.params.exceptionDetails.exception?.description?.split("\n")[0]); if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errs.push(d.params.args.map((a) => a.value ?? a.description).join(" ")); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || JSON.stringify(r.result.exceptionDetails)); return r.result?.result?.value; };
await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
const W = Number(process.env.W || 1440);
await send("Emulation.setDeviceMetricsOverride", { width: W, height: 1000, deviceScaleFactor: 1, mobile: W < 600 });
let failed = 0;
const check = (name, ok, info = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${info ? "  — " + info : ""}`); };
const shot = async (name, sel) => {
    if (!shots) return; await sleep(400);
    let clip;
    if (sel) { const r = await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [b.x, b.y + scrollY, b.width, b.height]; })()`); clip = { x: r[0], y: r[1], width: r[2], height: r[3], scale: 1 }; }
    const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, ...(clip ? { clip } : {}) });
    writeFileSync(`${shots}/${name}.png`, Buffer.from(r.result.data, "base64"));
};
const setFile = async (sel, file) => {
    const doc = await send("DOM.getDocument");
    const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: sel });
    await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [file] });
};
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim()`);
const shown = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const importAs = async (button, file) => { await click(button); await setFile("#info-file", file); await sleep(1500); };
const tableNames = () => ev(`[...document.querySelectorAll("#species-table-wrap tbody tr")].map((r) => r.cells[0].textContent.trim())`);

const where = () => ev(`(() => { const row = document.querySelector("#review-body .rv-media"); return { prompt: row.classList.contains("is-prompt"), inFiles: row.parentElement.classList.contains("rv-main"), beforeBar: row.nextElementSibling?.classList.contains("rv-bar") ?? false, button: document.getElementById("review-media-link").textContent }; })()`);
await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(1500);
await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", "en"); indexedDB.deleteDatabase("caracal-review")`);
await send("Page.navigate", { url: page + "?o=" + Date.now() + "#review" }); await sleep(2500);
await setFile("#csv-upload", here("as-tags.csv")); await sleep(4000);
let w = await where();
check("no media: the row is a prompt at the top of the files", w.prompt && w.inFiles && w.button === "Link media folder", JSON.stringify(w));
check("  it says what to do", (await text("#review-media-status")).startsWith("No media folder linked"), await text("#review-media-status"));
await send("Page.navigate", { url: `${page}?t=${Date.now()}#review&table=${encodeURIComponent(here("bridge-table.csv"))}&source=${encodeURIComponent(base)}` }); await sleep(5000);
w = await where();
check("media from Waxbill: a status line above the list", !w.prompt && !w.inFiles && w.beforeBar, JSON.stringify(w));
check("  saying where they come from", (await text("#review-media-status")).startsWith("Media from Waxbill"), await text("#review-media-status"));
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
ws.close(); await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`);
