// Media filters on a big table: long lists are cut short with "Show all",
// a ticked value stays in view, a search shows every match, one scroll bar.
//   node facet-e2e.mjs <caracal url> <table.csv> [shot]
import WebSocket from "ws";
import { writeFileSync } from "node:fs";
const [page, table, shotFile] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } if (d.method === "Runtime.exceptionThrown") errs.push(d.params.exceptionDetails.exception?.description?.split("\n")[0]); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
let failed = 0;
const check = (name, ok, info = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${info ? "  — " + info : ""}`); };
await send("Page.navigate", { url: `${page}#review` }); await sleep(800);
await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", "en")`);
await send("Page.navigate", { url: `${page}?t=${Date.now()}#review` }); await sleep(1500);
const doc = await send("DOM.getDocument");
const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#csv-upload" });
await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [table] });
for (let i = 0; i < 60 && !(await ev(`document.querySelector(".rv-summary")?.textContent.length > 0`)); i++) await sleep(500);
const rows = (facet) => ev(`document.querySelectorAll('[data-list="${facet}"] .rv-check').length`);
const more = (facet) => ev(`document.querySelector('[data-action="facet-more"][data-facet="${facet}"]')?.textContent ?? null`);
const deployments = await ev(`document.querySelectorAll('[data-facet="deployments"]').length`);
check("deployments cut to 8, with Show all", (await rows("deployments")) === 8 && /^Show all \d+$/.test(await more("deployments")), `${await rows("deployments")} | ${await more("deployments")}`);
const total = Number((await more("deployments")).match(/\d+/)[0]);
await ev(`document.querySelector('[data-action="facet-more"][data-facet="deployments"]').click()`); await sleep(600);
check("Show all shows every deployment", (await rows("deployments")) === total && (await more("deployments")) === "Show fewer", `${await rows("deployments")} of ${total}`);
// Tick the last one, collapse: it stays in view.
const last = await ev(`(() => { const r = [...document.querySelectorAll('[data-list="deployments"] .rv-check')].at(-1); r.querySelector("input").click(); return r.querySelector(".rv-check-label").textContent; })()`); await sleep(1500);
await ev(`document.querySelector('[data-action="facet-more"][data-facet="deployments"]').click()`); await sleep(600);
const labels = await ev(`[...document.querySelectorAll('[data-list="deployments"] .rv-check-label')].map((l) => l.textContent)`);
check("collapsed: 8 plus the ticked one", labels.length === 9 && labels.includes(last), `${labels.length}, ${last}`);
// A search shows every match.
await ev(`(() => { const i = document.querySelector('[data-search="deployments"]'); i.value = "pl1"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`); await sleep(600);
const matches = await ev(`[...document.querySelectorAll('[data-list="deployments"] .rv-check-label')].map((l) => l.textContent)`);
check("search shows every match, no Show all", matches.length > 0 && matches.every((l) => l.includes("pl1")) && (await more("deployments")) === null, `${matches.length}`);
const scrollers = await ev(`[...document.querySelectorAll(".rv-filters *")].filter((e) => { const o = getComputedStyle(e).overflowY; return (o === "auto" || o === "scroll") && e.scrollHeight > e.clientHeight; }).length`);
check("one scroll bar: nothing inside the filters scrolls", scrollers === 0, String(scrollers));
check("the filter column scrolls itself", await ev(`(() => { const f = document.querySelector(".rv-filters"); return f.scrollHeight > f.clientHeight; })()`));
// Scrolled down, a tick keeps the column where it was.
await ev(`document.querySelector(".rv-filters").scrollTop = 150`); await sleep(200);
const before = await ev(`document.querySelector(".rv-filters").scrollTop`);
await ev(`document.querySelector('[data-list="deployments"] .rv-check input').click()`); await sleep(1500);
// (The other lists may shrink with the tick, so the column can end sooner.)
const after = await ev(`(() => { const f = document.querySelector(".rv-filters"); return [f.scrollTop, f.scrollHeight - f.clientHeight]; })()`);
check("ticking keeps the column's scroll", before > 0 && Math.abs(after[0] - Math.min(before, after[1])) < 2, `${before} → ${after.join(" of ")}`);
await ev(`document.querySelector('[data-action="clear-filters"]').click()`); await sleep(1500);
await ev(`document.querySelector(".rv-filters").scrollTop = 0`); await sleep(300);
if (shotFile) { const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(shotFile, Buffer.from(r.result.data, "base64")); }
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
await send("Page.close").catch(() => {}); ws.close(); process.exit(failed ? 1 : 0);
