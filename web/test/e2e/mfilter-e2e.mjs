// Media filters: no rating shortcuts, a time-of-day range (also over midnight),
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
const setTime = (which, value) => ev(`(() => { const i = document.querySelector('[data-date="${which}"]'); i.value = "${value}"; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
check("all files shown", (await summary()) === "127 of 127 files", await summary());
check("no rating shortcut buttons", (await ev(`document.querySelectorAll(".rv-shortcut, [data-action=ratings]").length`)) === 0);
check("rating checkboxes are still there", (await ev(`document.querySelectorAll('[data-facet="ratings"]').length`)) >= 6);
await setTime("time_from", "06:00"); await sleep(300); await setTime("time_to", "18:00"); await sleep(500);
check("06:00 to 18:00", (await summary()) === "106 of 127 files", await summary());
check("no over-midnight note", !(await ev(`!!document.querySelector(".rv-facet-note")`)));
await setTime("time_from", "20:00"); await sleep(300); await setTime("time_to", "05:00"); await sleep(500);
check("20:00 to 05:00, over midnight", (await summary()) === "13 of 127 files", await summary());
check("the note says it runs over midnight", (await ev(`document.querySelector(".rv-facet-note")?.textContent`)) === "Runs over midnight.");
check("inputs keep their values after redraw", (await ev(`[document.querySelector('[data-date="time_from"]').value, document.querySelector('[data-date="time_to"]').value].join("-")`)) === "20:00-05:00");
await ev(`document.querySelector('[data-action="clear-filters"]').click()`); await sleep(500);
check("Clear empties the time range", (await summary()) === "127 of 127 files" && (await ev(`document.querySelector('[data-date="time_from"]').value`)) === "", await summary());
const h = await ev(`(() => { const f = document.querySelector(".rv-filters").getBoundingClientRect(), m = document.querySelector(".rv-main").getBoundingClientRect(); return [Math.round(f.top), Math.round(f.bottom), Math.round(m.top), Math.round(m.bottom), document.querySelector(".rv-filters").scrollHeight]; })()`);
check("filters end where the files end", Math.abs(h[1] - h[3]) <= 1 && Math.abs(h[0] - h[2]) <= 1, h.join(","));
// One scrolling column: no list scrolls inside it.
const scrollers = await ev(`[...document.querySelectorAll(".rv-filters *")].filter((e) => { const o = getComputedStyle(e).overflowY; return (o === "auto" || o === "scroll") && e.scrollHeight > e.clientHeight; }).length`);
check("no list scrolls inside the filters", scrollers === 0, String(scrollers));
await ev(`localStorage.setItem("serval_charton.lang", "zh")`); await ev(`document.querySelector("#lang-select").value = "zh"; document.querySelector("#lang-select").dispatchEvent(new Event("change"))`); await sleep(800);
check("Chinese legend", (await ev(`[...document.querySelectorAll(".rv-facet legend")].map((l) => l.textContent).includes("时段")`)));
if (shotFile) { const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(shotFile, Buffer.from(r.result.data, "base64")); }
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
await send("Page.close").catch(() => {}); ws.close(); process.exit(failed ? 1 : 0);
