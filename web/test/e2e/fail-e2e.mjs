// Tables that do not open: what stays, what the error says, and a table that
// waits for its path level.
//   node opener-e2e.mjs <caracal url> [shotDir]
import WebSocket from "ws";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const [page, shots] = process.argv.slice(2);
if (shots) mkdirSync(shots, { recursive: true });
const here = (f) => new URL(f, import.meta.url).pathname;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } if (d.method === "Runtime.exceptionThrown") errs.push(d.params.exceptionDetails.exception?.description?.split("\n")[0]); if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errs.push(d.params.args.map((a) => a.value ?? a.description).join(" ")); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
const W = Number(process.env.W || 1440);
await send("Emulation.setDeviceMetricsOverride", { width: W, height: 900, deviceScaleFactor: 1, mobile: W < 600 });
let failed = 0;
const check = (name, ok, info = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${info ? "  — " + info : ""}`); };
const shot = async (name) => { if (!shots) return; await sleep(300); const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${shots}/${name}.png`, Buffer.from(r.result.data, "base64")); };
const visit = async (lang = "en") => {
    await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(800);
    await ev(`localStorage.setItem("serval_charton.lang", "${lang}")`);
    await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(2500);
};
const upload = async (file) => {
    const doc = await send("DOM.getDocument");
    const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#csv-upload" });
    await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [file] }); await sleep(3500);
};
const shown = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim()`);
const overlayUp = () => ev(`!document.querySelector("#drop-overlay").hidden`);
// A drag of files from outside the page, as the browser would deliver it.
const dropJs = (type, name, b64) => `(() => {
    const dt = new DataTransfer();
    ${name ? `dt.items.add(new File([Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0))], ${JSON.stringify(name)}, { type: "text/csv" }));` : ""}
    const target = document.querySelector("#section-overview") || document.body;
    target.dispatchEvent(new DragEvent(${JSON.stringify(type)}, { dataTransfer: dt, bubbles: true, cancelable: true }));
})()`;

const svgs = () => ev(`document.querySelectorAll("#overview-frame svg").length`);
const placeholder = () => text("#overview-frame .placeholder");

// ---- a table that fails, with nothing open: back to the landing page ---------
await visit();
await upload(here("badpath.csv"));
check("fails with nothing open: still the landing page", (await shown("#opener")) && !(await shown("#current-source")));
check("  the error names the table, in words", (await text("#error"))?.startsWith("Could not open “badpath.csv”. Could not derive a deployment"), await text("#error"));

// ---- a table that fails while another is open: that one stays ------------------
await upload(here("bridge-table.csv"));
check("opened a good table", (await svgs()) > 0);
await upload(here("badpath.csv"));
check("then a bad one: the good one is still named", (await text("#current-source-name")) === "bridge-table.csv", await text("#current-source-name"));
check("  with its counts", (await text("#source-facts"))?.startsWith("129 rows"), await text("#source-facts"));
check("  and its charts, drawn again", (await svgs()) > 0 && !(await placeholder()), await placeholder());
check("  the error names the bad one", (await text("#error"))?.startsWith("Could not open “badpath.csv”."), await text("#error"));
check("  reload reads the good one", await ev(`!document.querySelector("#header-reload").disabled`));
await ev(`(() => { const s = document.querySelector("#lang-select"); s.value = "zh"; s.dispatchEvent(new Event("change")); })()`); await sleep(1500);
check("  in Chinese, both sentences", (await text("#error"))?.startsWith("无法打开“badpath.csv”。无法从 path 列"), await text("#error"));
await ev(`(() => { const s = document.querySelector("#lang-select"); s.value = "en"; s.dispatchEvent(new Event("change")); })()`); await sleep(1500);
await upload(here("notutf8.csv"));
check("not UTF-8 while open: named too, the good one stays", (await text("#error"))?.startsWith("Could not open “notutf8.csv”. This table is not UTF-8") && (await text("#current-source-name")) === "bridge-table.csv", await text("#error"));

// ---- a level to pick: the new table waits -----------------------------------------
await ev(`document.querySelector("#mode-species").click()`); await sleep(2000);
await upload(here("mixed.csv"));
check("a level to pick: the new table is named", (await text("#current-source-name")) === "mixed.csv", await text("#current-source-name"));
check("  shown in Time, where the chooser is", await ev(`document.querySelector("#mode-time").classList.contains("is-active")`) && (await shown("#path-level-select")));
check("  the cards say to pick a level", (await placeholder()) === "Pick the path level that names the deployment, above.", await placeholder());
check("  no counts yet", !(await shown("#source-facts")));
check("  Species is off", await ev(`document.querySelector("#mode-species").disabled`));
check("  the error says what to do", (await text("#error"))?.startsWith("This path level doesn't name"), await text("#error"));
await ev(`(() => { const s = document.querySelector("#path-level-select"); s.value = "1"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`); await sleep(3000);
check("  level 1 picked: it opens", (await svgs()) > 0 && (await text("#source-facts"))?.startsWith("2 rows"), await text("#source-facts"));
check("  error gone, Species on", !(await shown("#error")) && await ev(`!document.querySelector("#mode-species").disabled`));
await shot("picked");

check("no console errors / exceptions", !errs.length, errs.join(" | ").slice(0, 300));
console.log(failed ? `${failed} failed` : "all passed");
await send("Page.close").catch(() => {}); ws.close(); process.exit(failed ? 1 : 0);
