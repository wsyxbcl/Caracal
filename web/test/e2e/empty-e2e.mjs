// Species: the new taglist (protection levels), the richness and protection
// Species empty states: one line until a species is picked; a few species keep their chart small.
// Species empty states: one line until a species is picked; a few species keep their chart small.
import WebSocket from "ws";
import { writeFileSync, mkdirSync } from "node:fs";
const [page, shots] = process.argv.slice(2);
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

await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(1500);
await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", "en")`);
await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(2500);
await setFile("#csv-upload", here("events.csv")); await sleep(4000);
await click("#mode-species"); await sleep(2000);
const h = (id) => ev(`Math.round(document.getElementById("${id}").getBoundingClientRect().height)`);
check("activity: one line until a species is picked", (await h("species-activity-frame")) < 40 && (await text("#species-activity-frame")).startsWith("Select a species"), `${await h("species-activity-frame")}px`);
check("map: hidden, a line says why", (await ev(`document.getElementById("species-map").hidden`)) && (await text("#species-map-note")).startsWith("Select a species"));
await ev(`[...document.querySelectorAll("#species-table-wrap tbody tr")].find((r) => r.dataset.species.startsWith("Snow leopard")).click()`); await sleep(2500);
const map = await ev(`(() => { const m = document.getElementById("species-map"); const r = m.getBoundingClientRect(); return { hidden: m.hidden, w: Math.round(r.width), h: Math.round(r.height), cells: m.querySelectorAll("path.leaflet-interactive").length }; })()`);
const zoom = await ev(`(() => { const t = document.querySelector("#species-map .leaflet-tile"); return t ? Number((t.src.match(/\\/(\\d+)\\/\\d+\\/\\d+\\.png/) || [])[1]) : null; })()`);
check("a species picked: the map shows its cells", !map.hidden && map.w > 300 && map.h > 300 && map.cells > 0, JSON.stringify(map));
check("  fitted to them, not left at the country view", zoom >= 6, `tile zoom ${zoom}`);
check("  the note is gone", (await text("#species-map-note")) === "" || !(await text("#species-map-note")).startsWith("Select"), await text("#species-map-note"));
check("activity drawn", await ev(`!!document.querySelector("#species-activity-frame svg")`));
// A table with two species: the chart keeps its own size, centred.
await setFile("#csv-upload", here("tblA.csv")); await sleep(3500);
const chart = await ev(`(() => { const f = document.getElementById("species-frame"), s = f.querySelector(".svg-stage"); return { frame: Math.round(f.clientWidth), stage: Math.round(s.getBoundingClientRect().width), height: Math.round(s.getBoundingClientRect().height) }; })()`);
check("two species: a small chart, not stretched", chart.stage < chart.frame * 0.6 && chart.height <= 420, JSON.stringify(chart));
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
ws.close(); await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`);
