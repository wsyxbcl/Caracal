// Remembering the media folder across visits, in headless Chromium:
//   node recall-e2e.mjs <baseUrl> <table.csv>
// Needs the OPFS "data" folder that media-e2e.mjs leaves behind. OPFS handles
// are always readable, so the "ask again" path is driven by stubbing
// queryPermission / requestPermission on FileSystemHandle.prototype.
import WebSocket from "ws";
const [base, csv] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const errors = [];
ws.on("message", (m) => {
  const d = JSON.parse(m);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === "Runtime.exceptionThrown") errors.push("EXC " + d.params.exceptionDetails.exception?.description);
  if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errors.push("console " + JSON.stringify(d.params.args.map((a) => a.value ?? a.description)));
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable"); await send("Log.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
ws.on("message", (m) => { const d = JSON.parse(m); if (d.method === "Log.entryAdded") errors.push("log " + d.params.entry.text); });
let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };
const status = () => ev(`document.querySelector("#review-media-status").textContent`);
const recallBtn = () => ev(`(() => { const b = document.querySelector("#review-media-recall"); return b.classList.contains("hidden") ? null : b.textContent; })()`);
const until = async (test, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await test()) return true; await sleep(100); } return false; };

let script = null;
let visits = 0;
async function visit(stub, lang = "en") {
  if (script) await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: script });
  script = (await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    localStorage.setItem("serval_charton.lang", ${JSON.stringify(lang)});
    localStorage.setItem("caracal.review.view", "grid");
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("data");
    ${stub}` })).result.identifier;
  await send("Page.navigate", { url: `${base}/?visit=${++visits}#review` });
  await sleep(1200);
  const doc = await send("DOM.getDocument");
  const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#csv-upload" });
  await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [csv] });
  await until(() => ev(`!!document.querySelector("#review-summary")?.textContent`));
  await sleep(600); // the remembered folder is looked up after the table opens
}
const linked = () => until(async () => (await status()).startsWith("Media from") || (await status()).startsWith("媒体来自"));

// 0. A clean start: nothing remembered, so nothing is offered.
await send("Page.navigate", { url: base + "/" }); await sleep(800);
await ev(`new Promise((r) => { const q = indexedDB.deleteDatabase("caracal-review"); q.onsuccess = q.onerror = q.onblocked = () => r(); })`);
await visit("");
check("first visit: nothing linked, nothing offered", !(await status()).startsWith("Media from") && (await recallBtn()) === null, await status());

// 1. Link by hand; it is remembered.
await ev(`document.querySelector("#review-media-link").click()`);
check("linked by hand", await linked(), await status());
if (fails) { console.log("errors:", errors); console.log(await ev(`location.href + " picker:" + String(window.showDirectoryPicker).slice(0, 80)`)); process.exit(1); }
check("the handle is in IndexedDB", await until(() => ev(`new Promise((r) => { const q = indexedDB.open("caracal-review"); q.onsuccess = () => { const g = q.result.transaction("kv").objectStore("kv").get("mediaFolder"); g.onsuccess = () => r(g.result?.name ?? null); g.onerror = () => r(null); }; q.onerror = () => r(null); })`).then((n) => n === "data")));

// 2. Next visit, permission still granted: linked with no click.
await visit("");
check("next visit, still allowed: linked without a click", await linked(), await status());
check("  and no button offered", (await recallBtn()) === null);
const thumbs = await until(() => ev(`document.querySelectorAll("#review-grid .rv-thumb img").length > 0`));
check("  and thumbnails load", thumbs);

// 3. Next visit, the browser would ask: one click offered, then linked.
const ask = (answer) => `
  FileSystemHandle.prototype.queryPermission = async () => "prompt";
  FileSystemHandle.prototype.requestPermission = async () => { window.__asked = (window.__asked || 0) + 1; return ${JSON.stringify(answer)}; };`;
await visit(ask("granted"));
const offer = await recallBtn();
check("next visit, must ask: button offered", offer === "Use “data” again", String(offer));
check("  and nothing linked yet", (await status()).startsWith("No media folder linked"), await status());
await ev(`document.querySelector("#review-media-recall").click()`);
check("  click: linked", await linked(), await status());
check("  the browser was asked once", (await ev(`window.__asked`)) === 1);
check("  button gone", (await recallBtn()) === null);

// 4. Refused: the offer goes away, nothing linked, picking by hand still works.
await visit(ask("denied"));
await ev(`document.querySelector("#review-media-recall").click()`);
await sleep(500);
check("refused: nothing linked", !(await status()).startsWith("Media from"), await status());
check("  button gone", (await recallBtn()) === null);
await ev(`document.querySelector("#review-media-link").click()`);
check("  picking by hand still links", await linked(), await status());

// 5. Picking by hand while the offer is up replaces it.
await visit(ask("granted"));
check("offer up again", (await recallBtn()) !== null);
await ev(`document.querySelector("#review-media-link").click()`);
check("picking by hand: linked", await linked(), await status());
check("  offer gone", (await recallBtn()) === null);

// 6. Picking by hand while the remembered folder is still being linked: the
// pick wins, and the grid still gets its thumbnails.
await visit(`
  const real = FileSystemHandle.prototype.queryPermission;
  FileSystemHandle.prototype.queryPermission = async function (o) { await new Promise((r) => setTimeout(r, 0)); return real.call(this, o); };`);
await ev(`document.querySelector("#review-media-link").click()`);
check("pick during the automatic link: linked", await linked(), await status());
check("  thumbnails load", await until(() => ev(`document.querySelectorAll("#review-grid .rv-thumb img").length > 0`)));
await sleep(1500);
check("  status still right afterwards", (await status()).startsWith("Media from"), await status());

// 6b. Relinking twice while thumbnails are loading: decode slots are not lost.
await ev(`document.querySelector("#review-media-link").click()`);
await sleep(30);
await ev(`document.querySelector("#review-media-link").click()`);
await sleep(30);
await ev(`document.querySelector("#review-media-link").click()`);
check("three quick relinks: linked", await linked(), await status());
await ev(`(() => { const g = document.querySelector("#review-grid"); g.scrollTop = g.scrollHeight; g.dispatchEvent(new Event("scroll")); })()`);
check("  thumbnails at the far end still load", await until(() => ev(`(() => { const g = document.querySelector("#review-grid").getBoundingClientRect(); const tiles = [...document.querySelectorAll("#review-grid .rv-tile")].filter((t) => { const r = t.getBoundingClientRect(); return r.bottom > g.top && r.top < g.bottom; }); return tiles.length > 0 && !tiles.some((t) => t.querySelector(".is-pending")); })()`), 20000));

// 7. Chinese.
await visit(ask("granted"), "zh");
check("Chinese button", (await recallBtn()) === "继续使用“data”", String(await recallBtn()));

check("no console errors / exceptions", errors.length === 0, errors.slice(0, 3).join(" | "));
console.log(fails ? `${fails} failed` : "all passed");
await send("Page.close").catch(() => {});
process.exit(fails ? 1 : 0);
