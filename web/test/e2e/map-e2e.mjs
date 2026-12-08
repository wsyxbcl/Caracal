// Species: the new taglist (protection levels), the richness and protection
// The RAI map's base maps: 天地图 / 高德 / OSM, cells shifted on 高德, a refused map gives way.
// The RAI map's base maps: 天地图 / 高德 / OSM, cells shifted on 高德, a refused map gives way.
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

// 天地图's key answers only caracal.hinature.cn: give its requests that referrer, as the live site would.
let asLive = true;
// When not, the refusal is given here, as 天地图 words it (403): left to 天地图, some of its
// eight servers answered a local address anyway on some runs, and the map stayed.
ws.on("message", (m) => { const d = JSON.parse(m); if (d.method !== "Fetch.requestPaused") return;
  if (!asLive) { send("Fetch.fulfillRequest", { requestId: d.params.requestId, responseCode: 403 }); return; }
  const headers = Object.entries({ ...d.params.request.headers, Referer: "https://caracal.hinature.cn/" }).map(([name, value]) => ({ name, value }));
  send("Fetch.continueRequest", { requestId: d.params.requestId, headers }); });
// On the live site itself 天地图 answers as it is: no referrer to add, and no refusal to fall back from.
const LIVE = page.startsWith("https://caracal.hinature.cn");
if (!LIVE) await send("Fetch.enable", { patterns: [{ urlPattern: "*tianditu.gov.cn*" }] });
const openSpecies = async (lang, clear) => {
  await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(1500);
  await ev(`${clear ? "localStorage.clear();" : ""} localStorage.setItem("serval_charton.lang", "${lang}")`);
  await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(2500);
  await setFile("#csv-upload", here("events.csv")); await sleep(4000);
  await click("#mode-species"); await sleep(1500);
  await ev(`[...document.querySelectorAll("#species-table-wrap tbody tr")].find((r) => r.dataset.species.startsWith("Snow leopard")).click()`); await sleep(4000);
};
const tiles = () => ev(`(() => { const t = [...document.querySelectorAll("#species-map img.leaflet-tile-loaded")].map((i) => new URL(i.src).hostname); return { tianditu: t.filter((h) => h.includes("tianditu")).length, amap: t.filter((h) => h.includes("autonavi")).length, osm: t.filter((h) => h.includes("openstreetmap")).length }; })()`);
const choice = () => ev(`[...document.querySelectorAll("#species-map .leaflet-control-layers-base input")].map((i, n) => i.checked ? i.nextElementSibling.textContent.trim() : null).filter(Boolean)[0]`);
const firstCell = () => ev(`document.querySelector("#species-map path.leaflet-interactive")?.getAttribute("d")`);
const center = () => ev(`(() => { const p = document.querySelector("#species-map .leaflet-map-pane").style.transform; return p; })()`);

await openSpecies("zh", true);
check("zh: 天地图 by default", (await choice()) === "天地图 Tianditu", await choice());
check("  its tiles load (as from the live site)", (await tiles()).tianditu > 0, JSON.stringify(await tiles()));
check("  five base maps to choose from", (await ev(`[...document.querySelectorAll("#species-map .leaflet-control-layers-base label")].map((l) => l.textContent.trim()).join(" / ")`)) === "天地图 Tianditu / 天地图影像 Tianditu imagery / 天地图地形 Tianditu terrain / 高德 AMap / OpenStreetMap", await ev(`[...document.querySelectorAll("#species-map .leaflet-control-layers-base label")].map((l) => l.textContent.trim()).join(" / ")`));
check("  the cells are drawn", (await ev(`document.querySelectorAll("#species-map path.leaflet-interactive").length`)) > 0);
const before = { cell: await firstCell(), pane: await center() };
await ev(`[...document.querySelectorAll("#species-map .leaflet-control-layers-base label")].find((l) => l.textContent.includes("高德")).querySelector("input").click()`); await sleep(3000);
check("switch to 高德: its tiles load", (await tiles()).amap > 0, JSON.stringify(await tiles()));
check("  the cells move (GCJ-02)", (await firstCell()) !== before.cell, `${before.cell?.slice(0, 40)} → ${(await firstCell())?.slice(0, 40)}`);
check("  the view stays", (await center()) === before.pane, `${before.pane} → ${await center()}`);
check("  remembered", (await ev(`localStorage.getItem("caracal.baseMap")`)) === "amap");
await openSpecies("zh", false);
check("next visit opens 高德", (await choice()) === "高德 AMap", await choice());
const pick = (name) => ev(`[...document.querySelectorAll("#species-map .leaflet-control-layers-base label")].find((l) => l.textContent.trim() === ${JSON.stringify(name)}).querySelector("input").click()`);
const imgs = () => ev(`[...document.querySelectorAll("#species-map img.leaflet-tile-loaded")].map((i) => (i.src.match(/LAYER=(\\w+)/) || [])[1]).filter(Boolean).reduce((m, l) => ({ ...m, [l]: (m[l] || 0) + 1 }), {})`);
const cellBefore = await firstCell();
await pick("天地图影像 Tianditu imagery"); await sleep(3500);
check("天地图影像: imagery and its labels load", (await imgs()).img > 0 && (await imgs()).cia > 0, JSON.stringify(await imgs()));
check("  the cells back in WGS-84", (await firstCell()) !== cellBefore, "");
await pick("天地图地形 Tianditu terrain"); await sleep(3500);
check("天地图地形: terrain and its labels load", (await imgs()).ter > 0 && (await imgs()).cta > 0, JSON.stringify(await imgs()));
check("  remembered", (await ev(`localStorage.getItem("caracal.baseMap")`)) === "tianditu-ter");
await pick("高德 AMap"); await sleep(1500);
if (!LIVE) {
// 天地图 refusing this address (local, no live referrer): it gives way, saying so.
asLive = false;
await ev(`localStorage.setItem("caracal.baseMap", "tianditu")`);
await openSpecies("zh", false); await sleep(2000);
check("a refused 天地图 gives way to 高德, not to its own imagery", (await choice()) === "高德 AMap" && (await tiles()).amap > 0, `${await choice()} ${JSON.stringify(await tiles())}`);
check("  and says so", (await text("#species-map-note")).includes("天地图 Tianditu 在这里没有返回地图，已改用 高德 AMap。"), await text("#species-map-note"));
check("  without changing the saved choice", (await ev(`localStorage.getItem("caracal.baseMap")`)) === "tianditu");
}
asLive = true;
await openSpecies("en", true);
check("en: OpenStreetMap by default", (await choice()) === "OpenStreetMap" && (await tiles()).osm > 0, `${await choice()} ${JSON.stringify(await tiles())}`);
await shot("map-en", "#species-map-section");
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
ws.close(); await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`);
