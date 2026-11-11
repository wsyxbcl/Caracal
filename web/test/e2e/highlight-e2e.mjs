// Time: the deployment picked in the detail menu or on either heatmap is the one marked on both.
// on screen, marks the one being read; the back-to-top button.
//   node highlight-e2e.mjs <caracal url> <bridge base> [shotDir]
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
const shots = shotFile; if (shots) (await import("node:fs")).mkdirSync(shots, { recursive: true });
const shot = async (name) => { if (!shots) return; await sleep(500); const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${shots}/${name}.png`, Buffer.from(r.result.data, "base64")); };
await send("Page.navigate", { url: `${page}?t=${Date.now()}` }); await sleep(600);
await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", "en"); indexedDB.deleteDatabase("caracal-review")`);
await send("Page.navigate", { url: `${page}?t=${Date.now()}#time&table=${encodeURIComponent(TABLE)}&source=${encodeURIComponent(base)}` }); await sleep(5000);
// Which deployment each heatmap marks, or null; and whether its label is bold.
const marked = (frame) => ev(`(() => { const f = document.getElementById("${frame}"); const r = f._rowHighlightRect;
  if (!r || r.style.display === "none") return null; return f._activeDeploymentHighlight ?? "?"; })()`);
const boldLabel = (frame) => ev(`[...document.querySelectorAll("#${frame} [data-deployment-axis='true']")].filter((n) => n.style.fontWeight === "700").map((n) => n.dataset.deploymentLabel).join(",")`);
const options = await ev(`[...document.getElementById("deployment-select").options].map((o) => o.value)`);
check("several deployments", options.length >= 2, String(options.length));
check("nothing marked on open", (await marked("overview-frame")) === null && (await marked("hour-frame")) === null);
const pick = options[1];
await ev(`const s = document.getElementById("deployment-select"); s.value = ${JSON.stringify(pick)}; s.dispatchEvent(new Event("change"))`); await sleep(800);
check("menu pick marks the overview", (await marked("overview-frame")) === pick, await marked("overview-frame"));
check("menu pick marks the hour heatmap", (await marked("hour-frame")) === pick, await marked("hour-frame"));
check("its labels are bold on both", (await boldLabel("overview-frame")) === pick && (await boldLabel("hour-frame")) === pick);
await shot("1-menu");
const other = options[0];
await ev(`[...document.querySelectorAll("#hour-frame [data-deployment-axis='true']")].find((n) => n.dataset.deploymentLabel === ${JSON.stringify(other)}).dispatchEvent(new MouseEvent("click", { bubbles: true }))`); await sleep(800);
check("hour label click sets the menu", (await ev(`document.getElementById("deployment-select").value`)) === other);
check("…and moves the overview's mark", (await marked("overview-frame")) === other && (await marked("hour-frame")) === other, `${await marked("overview-frame")} / ${await marked("hour-frame")}`);
check("…and the detail shows it", (await ev(`document.getElementById("detail-copy").textContent`)).includes(other) || (await ev(`document.querySelector("#section-detail h2")?.textContent || ""`)).includes(other));
await ev(`const b = document.getElementById("bucket-select"); b.value = [...b.options].map((o) => o.value).find((v) => v !== b.value); b.dispatchEvent(new Event("change"))`); await sleep(1200);
check("a redrawn overview keeps the mark", (await marked("overview-frame")) === other, await marked("overview-frame"));
await ev(`[...document.querySelectorAll("#overview-frame [data-deployment-axis='true']")].find((n) => n.dataset.deploymentLabel === ${JSON.stringify(other)}).dispatchEvent(new MouseEvent("click", { bubbles: true }))`); await sleep(800);
check("clicking the marked row again clears both", (await marked("overview-frame")) === null && (await marked("hour-frame")) === null);
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} failed` : "all passed");
ws.close(); await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`);
