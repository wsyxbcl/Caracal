// Activity by hour: strip, bars, a 24-hour clock, and species compared as
// lines of their shares; species leaving the table leave the comparison.
//   node activity-e2e.mjs <caracal url> [shotDir]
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

await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(800);
await ev(`localStorage.setItem("serval_charton.lang", "en"); localStorage.setItem("caracal.theme", "light")`);
await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(2500);
await setFile("#csv-upload", here("events.csv")); await sleep(6000);
await click("#mode-species"); await sleep(1500);
const TAGLIST = process.env.CARACAL_TEST_TAGLIST ?? (() => { throw new Error("set CARACAL_TEST_TAGLIST (see web/test/README.md)"); })();
import { readFileSync, readdirSync, rmSync } from "node:fs";
const pick = async (name) => { await ev(`document.querySelector('#species-table-wrap tr[data-species="${name}"]').click()`); await sleep(1500); };
const view = async (v) => { await click(`#activity-view [data-view="${v}"]`); await sleep(1200); };
const svgInfo = () => ev(`(() => { const s = document.querySelector("#species-activity-frame svg"); if (!s) return null; const fills = [...s.querySelectorAll("path, rect")].map((e) => e.getAttribute("fill")); return { vb: s.getAttribute("viewBox"), bars: fills.filter((f) => f === "rgba(43,140,190,1.000)").length, texts: [...s.querySelectorAll("text")].map((t) => t.textContent) }; })()`);
check("no tools before a species is picked", !(await shown("#activity-tools")));
await pick("Snow leopard 雪豹");
check("tools appear with a species", await shown("#activity-tools"));
let info = await svgInfo();
check("bars by default", info.bars === 24 && info.vb === "0 0 1160 320");
await view("strip");
check("strip legend fits the chart", await ev(`(() => {
    const svg = document.querySelector("#species-activity-frame svg");
    const bounds = svg.getBoundingClientRect();
    const legend = svg.querySelector('rect[fill^="url("]');
    return !!legend && legend.getBoundingClientRect().bottom <= bounds.bottom &&
        [...svg.querySelectorAll("text")].every(t => t.getBoundingClientRect().bottom <= bounds.bottom + 1);
})()`));
await view("clock");
info = await svgInfo();
check("clock: 24 bars, square, every hour labelled", info.bars === 24 && info.vb === "0 0 560 560" && ["00", "06", "12", "18", "23"].every((h) => info.texts.includes(h)), JSON.stringify([info.bars, info.vb]));
await shot("1-clock", "#species-activity");
// Compare: lines, shares, the view buttons wait.
await ev(`(() => { const s = document.querySelector("#activity-compare"); s.value = "Red fox 赤狐"; s.dispatchEvent(new Event("change")); })()`); await sleep(1500);
info = await svgInfo();
check("compare: one line per species, % of events", info.texts.includes("Snow leopard 雪豹") && info.texts.includes("Red fox 赤狐") && info.texts.includes("% of events"), JSON.stringify(info.texts.slice(-6)));
check("compare: view buttons disabled, chip shown", (await ev(`[...document.querySelectorAll("#activity-view button")].every((b) => b.disabled)`)) && (await text("#activity-compared")) === "Red fox 赤狐");
check("compare: copy explains shares", (await text("#species-activity-copy")).includes("share"));
check("the compared species is not offered again", !(await ev(`[...document.querySelectorAll("#activity-compare option")].map((o) => o.value)`)).includes("Red fox 赤狐"));
await ev(`(() => { const s = document.querySelector("#activity-compare"); s.value = "Woolly hare 高原兔"; s.dispatchEvent(new Event("change")); })()`); await sleep(1500);
await shot("2-compare", "#species-activity");
// A compared species excluded from the counts leaves the comparison.
await ev(`document.querySelector('#species-table-wrap tr[data-species="Woolly hare 高原兔"] .species-exclude').click()`); await sleep(1500);
check("excluded species leaves the comparison", (await text("#activity-compared")) === "Red fox 赤狐", await text("#activity-compared"));
await click('#activity-compared button[data-species="Red fox 赤狐"]'); await sleep(1200);
check("remove the last: back to the clock", (await svgInfo()).vb === "0 0 560 560" && !(await ev(`document.querySelector("#activity-view button").disabled`)));
await ev(`document.querySelector("#theme-toggle").click()`); await sleep(1500);
check("dark: bars in the dark palette", (await ev(`document.querySelectorAll('#species-activity-frame [fill="rgba(78,179,211,1.000)"]').length`)) === 24);
await shot("3-dark-clock", "#species-activity");
await ev(`document.querySelector("#theme-toggle").click()`); await sleep(800);
await ev(`document.querySelector("#lang-select").value = "zh"; document.querySelector("#lang-select").dispatchEvent(new Event("change"))`); await sleep(1500);
check("Chinese buttons", (await ev(`[...document.querySelectorAll("#activity-view button")].map((b) => b.textContent).join("|")`)) === "条带|柱状|24 小时钟面");
check("events table: the RAI map is drawn", (await shown("#species-map")) && (await ev(`document.querySelectorAll("#species-map path.leaflet-interactive").length`)) > 0, String(await ev(`document.querySelectorAll("#species-map path.leaflet-interactive").length`)));
// A table without event_id: no activity, no RAI map, and each says why.
await ev(`document.querySelector("#lang-select").value = "en"; document.querySelector("#lang-select").dispatchEvent(new Event("change"))`); await sleep(500);
await setFile("#csv-upload", here("as-tags.csv")); await sleep(5000);
await click("#mode-species"); await sleep(1500);
await pick("Snow leopard 雪豹");
check("no event_id: activity says why", (await text("#species-activity-frame")).includes("need an event_id column") && !(await shown("#activity-tools")), await text("#species-activity-frame"));
check("no event_id: no map, a note instead", !(await shown("#species-map")) && (await text("#species-map-note")).includes("need an event_id column"), await text("#species-map-note"));
check("no event_id: captures not offered", await ev(`document.querySelector('#species-metric option[value="captures"]').disabled`));
await shot("4-no-events", "#species-activity");
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
await send("Page.close").catch(() => {}); ws.close(); process.exit(failed ? 1 : 0);
