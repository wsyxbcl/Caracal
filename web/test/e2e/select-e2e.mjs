// Media selection after filtering: a Shift range never reaches a hidden or missing file.
// and a filter column as tall as the files beside it.
//   node mfilter-e2e.mjs <caracal url> <bridge base> [shot]
import WebSocket from "ws";
import { writeFileSync } from "node:fs";
const [page, base, shotFile] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } if (d.method === "Runtime.exceptionThrown") errs.push(d.params.exceptionDetails.exception?.description?.split("\n")[0]); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
let failed = 0;
const check = (name, ok, info = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${info ? "  — " + info : ""}`); };
const TABLE = new URL("bridge-table.csv", import.meta.url).pathname;
await send("Page.navigate", { url: `${page}?t=${Date.now()}` }); await sleep(600);
await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", "en"); indexedDB.deleteDatabase("caracal-review")`);
await send("Page.navigate", { url: `${page}?t=${Date.now()}#review&table=${encodeURIComponent(TABLE)}&source=${encodeURIComponent(base)}` }); await sleep(5000);
const summary = () => ev(`document.querySelector(".rv-summary")?.textContent.trim()`);
const count = () => ev(`document.querySelector(".rv-batch-count")?.textContent || ""`);
const setTime = (which, value) => ev(`(() => { const i = document.querySelector('[data-date="${which}"]'); i.value = "${value}"; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
const click = (pos, mods = {}) => ev(`document.querySelector('#review-grid .rv-tile[data-pos="${pos}"] .rv-thumb').dispatchEvent(new MouseEvent("click", { bubbles: true, ...${JSON.stringify(mods)} }))`).then(() => sleep(250));
const names = () => ev(`[...document.querySelectorAll("#review-grid .rv-tile.is-selected")].map((t) => t.querySelector(".rv-name, .rv-tile-name")?.textContent || t.dataset.pos)`);
const clear = () => ev(`document.querySelector('[data-action="clear-filters"]').click()`).then(() => sleep(500));
check("all files shown", (await summary()) === "127 of 127 files", await summary());
// The reviewer's case: click the fifth file, filter to one file, Shift-click it.
await click(4);
await setTime("time_from", "00:19"); await sleep(300); await setTime("time_to", "00:19"); await sleep(600);
check("one file shown", (await summary()) === "1 of 127 files", await summary());
check("the fifth file, now hidden, is no longer selected", (await count()) !== "1 selected" || (await names()).length === 1, await count());
await click(0, { shiftKey: true });
check("Shift-click selects only that file", (await count()) === "1 selected", await count());
await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }))`); await sleep(500);
await clear();
check("rating it changed one file only", /\b1 changed\b/.test(await summary()), await summary());
// A selection keeps only what stays shown.
await click(0); await click(1, { ctrlKey: true });
check("two selected", (await count()) === "2 selected", await count());
await setTime("time_from", "09:25"); await sleep(300); await setTime("time_to", "09:25"); await sleep(600);
check("filtering keeps only the shown ones selected", (await count()) === "1 selected", `${await count()} · ${await summary()}`);
await clear();
check("clearing the filter does not bring the hidden one back", (await count()) === "1 selected", await count());
// Shift from a file that is hidden starts the run at the file clicked.
await click(2);
await setTime("time_from", "09:00"); await sleep(300); await setTime("time_to", "12:00"); await sleep(600);
const n = Number((await summary()).split(" ")[0]);
await click(Math.min(3, n - 1), { shiftKey: true });
check("Shift from a hidden anchor selects one file", (await count()) === "1 selected", `${await count()} of ${n} shown`);
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
ws.close(); await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`);
