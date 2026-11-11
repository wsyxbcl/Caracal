// The page before and after a table opens: the opener, the table's line,
// opening by dropping a file anywhere, and the states in between.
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

// ---- landing --------------------------------------------------------------
await visit();
check("landing: intro and opener shown", (await shown("#intro")) && (await shown("#opener")) && (await shown("#filedrop")));
check("  no empty chart cards", !(await shown("#section-overview")) && !(await shown("#section-detail")) && !(await shown("#section-review")));
check("  no table line", !(await shown("#current-source")));
check("  header button says Open table", (await text("#header-upload")) === "Open table", await text("#header-upload"));
check("  reload off, with what it does", await ev(`document.querySelector("#header-reload").disabled && document.querySelector("#header-reload").title === "Read the table again, after it was edited"`));
await shot("landing");

// ---- a table that is not text -------------------------------------------------
await upload(here("notutf8.csv"));
check("not UTF-8: the error shows on the landing page", (await shown("#error")) && (await shown("#opener")), await text("#error"));

// ---- open by the picker ---------------------------------------------------------
await upload(here("bridge-table.csv"));
check("opened: intro and opener gone", !(await shown("#intro")) && !(await shown("#opener")));
check("  the error is gone", !(await shown("#error")));
check("  the line names the table", (await text("#current-source-name")) === "bridge-table.csv", await text("#current-source-name"));
check("  and its facts", (await text("#source-facts")) === "129 rows2 deployments2023-02-08 to 2023-04-30", await text("#source-facts"));
check("  the charts are on the first screen", await ev(`document.querySelector("#section-overview").getBoundingClientRect().top < ${W < 480 ? 260 : 200}`), String(await ev(`Math.round(document.querySelector("#section-overview").getBoundingClientRect().top)`)));
check("  reload on", await ev(`!document.querySelector("#header-reload").disabled`));
await shot("opened");

// ---- the language changes the line -------------------------------------------------
await ev(`(() => { const s = document.querySelector("#lang-select"); s.value = "zh"; s.dispatchEvent(new Event("change")); })()`); await sleep(1500);
check("Chinese facts", (await text("#source-facts")) === "129 条记录2 个位点2023-02-08 至 2023-04-30", await text("#source-facts"));
check("  header", (await text("#header-upload")) === "打开表格" && (await text("#header-reload")) === "重新加载");
await ev(`(() => { const s = document.querySelector("#lang-select"); s.value = "en"; s.dispatchEvent(new Event("change")); })()`); await sleep(1500);

// ---- drop anywhere -------------------------------------------------------------------
const sub = readFileSync(here("subset.csv")).toString("base64");
await ev(dropJs("dragenter", "subset.csv", sub));
check("dragging a file in: the overlay", await overlayUp());
check("  says what dropping does", (await text("#drop-overlay")) === "Drop to open the table", await text("#drop-overlay"));
await ev(dropJs("dragleave", "subset.csv", sub));
check("  leaving the page: gone", !(await overlayUp()));
await ev(dropJs("dragenter", "subset.csv", sub)); await ev(dropJs("dragenter", "subset.csv", sub)); await ev(dropJs("dragleave", "subset.csv", sub));
check("  crossing into a child element: still up", await overlayUp());
await ev(dropJs("drop", "subset.csv", sub)); await sleep(3500);
check("dropped: the table opens", (await text("#current-source-name")) === "subset.csv", await text("#current-source-name"));
check("  overlay gone", !(await overlayUp()));
await ev(`document.querySelector("#section-overview").dispatchEvent(new DragEvent("dragstart", { bubbles: true }))`);
await ev(dropJs("dragenter", "bridge-table.csv", readFileSync(here("bridge-table.csv")).toString("base64")));
check("a drag from the page itself: no overlay", !(await overlayUp()));
await ev(dropJs("drop", "bridge-table.csv", readFileSync(here("bridge-table.csv")).toString("base64"))); await sleep(2000);
check("  and its drop opens nothing", (await text("#current-source-name")) === "subset.csv", await text("#current-source-name"));
await ev(`window.dispatchEvent(new DragEvent("dragend"))`);
await ev(dropJs("dragenter", null)); 
check("a drag with no file (text): no overlay", !(await overlayUp()));

// ---- a table that does not open: the open one stays (fail-e2e has the rest) ----------
await upload(here("badpath.csv"));
check("a table that fails: the error", (await shown("#error")) && !(await shown("#opener")), await text("#error"));
check("  the open table is still named, with its counts", (await text("#current-source-name")) === "subset.csv" && (await shown("#source-facts")), await text("#current-source-name"));
await shot("failed");

// ---- Media first ----------------------------------------------------------------------
await visit();
await ev(`document.querySelector("#mode-review").click()`); await sleep(1500);
check("Media with no table: the landing page", (await shown("#opener")) && !(await shown("#section-review")));
await upload(here("bridge-table.csv"));
check("  opened in Media: the line and the media", (await text("#current-source-name")) === "bridge-table.csv" && (await shown("#section-review")));
check("  facts wait for the charts", !(await shown("#source-facts")));
await ev(`document.querySelector("#mode-time").click()`); await sleep(3000);
check("  Time: the facts", (await text("#source-facts"))?.startsWith("129 rows"), await text("#source-facts"));

// ---- where Open and Reload are -------------------------------------------------------------
const phone = W < 480;
check(phone ? "phone: Open and Reload on the table's line" : "desktop: Open and Reload in the header only",
    phone ? (await shown("#bar-upload")) && (await shown("#bar-reload")) && !(await shown("#header-upload"))
          : (await shown("#header-upload")) && !(await shown("#bar-upload")));
check("  reload enabled for an opened table", await ev(`!document.querySelector("#bar-reload").disabled`));
await shot("actions");

check("no console errors / exceptions", !errs.length, errs.join(" | ").slice(0, 300));
console.log(failed ? `${failed} failed` : "all passed");
await send("Page.close").catch(() => {}); ws.close(); process.exit(failed ? 1 : 0);
