// Species: the new taglist (protection levels), the richness and protection
// Media: a table that does not open leaves the open one, its files and edits, as they were.
// Media: a table that does not open leaves the open one, its files and edits, as they were.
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
await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", "en"); indexedDB.deleteDatabase("caracal-review")`);
await send("Page.navigate", { url: page + "?o=" + Date.now() + "#review" }); await sleep(2500);
const summaryText = () => ev(`document.querySelector(".rv-summary")?.textContent.trim()`);
const name = () => ev(`document.getElementById("current-source-name")?.textContent`);
const errorText = () => ev(`document.getElementById("error")?.textContent.trim()`);
await setFile("#csv-upload", here("bridge-table.csv")); await sleep(3000);
check("a table opens in Media", (await summaryText()) === "127 of 127 files" && (await name()) === "bridge-table.csv", `${await summaryText()} · ${await name()}`);
await ev(`document.querySelector('#review-grid .rv-tile[data-pos="0"] .rv-thumb').dispatchEvent(new MouseEvent("click", { bubbles: true }))`); await sleep(300);
await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "4", bubbles: true }))`); await sleep(500);
check("one file rated", (await summaryText()).includes("1 changed"), await summaryText());
await setFile("#csv-upload", here("nonsense.csv")); await sleep(2500);
check("the bad table is reported", (await errorText()).includes("nonsense.csv"), await errorText());
check("the open table is still named", (await name()) === "bridge-table.csv", await name());
check("its files and the edit are still there", (await summaryText()) === "127 of 127 files · 1 changed" && (await ev(`document.querySelectorAll("#review-grid .rv-tile").length`)) > 0, await summaryText());
check("filters still work", await (async () => { await ev(`(() => { const i = document.querySelector('[data-date="time_from"]'); i.value = "00:19"; i.dispatchEvent(new Event("change", { bubbles: true })); const j = document.querySelector('[data-date="time_to"]'); j.value = "00:19"; j.dispatchEvent(new Event("change", { bubbles: true })); })()`); await sleep(500); return (await summaryText()).startsWith("1 of 127"); })(), await summaryText());
await click("#mode-time"); await sleep(3000);
check("Time opens the same table", (await name()) === "bridge-table.csv" && (await ev(`!!document.querySelector("#overview-frame svg")`)), await name());
// A bad table as the first one: reported, nothing breaks.
await send("Page.navigate", { url: page + "?o=" + Date.now() + "#review" }); await sleep(2500);
await setFile("#csv-upload", here("nonsense.csv")); await sleep(2500);
check("a bad first table is reported", (await errorText()).includes("nonsense.csv"), await errorText());
await setFile("#csv-upload", here("bridge-table.csv")); await sleep(3000);
check("and a good one opens after it", (await summaryText())?.startsWith("127 of 127 files") && (await name()) === "bridge-table.csv", `${await summaryText()} · ${await name()}`);
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
ws.close(); await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`);
