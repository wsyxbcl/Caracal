// Review's media copy from a picked folder (the OPFS "data" folder media-e2e.mjs
// fills): every shown file, with the four the folder lacks reported.
//   node copy-folder-e2e.mjs <caracal url> <table.csv>
import WebSocket from "ws";
const [page, table] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const logs = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + (d.params.exceptionDetails.exception?.description || "").slice(0, 300)); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
const until = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(200); } return false; };
let fails = 0; const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "ok  " : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.showDirectoryPicker = async (options) => {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(options?.mode === "readwrite" ? "out" : "data", { create: true });
};` });
await send("Page.navigate", { url: `${page}/?f=1` }); await sleep(800);
await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", "en"); localStorage.setItem("caracal.review.view", "grid"); indexedDB.deleteDatabase("caracal-review"); navigator.storage.getDirectory().then((r) => r.removeEntry("out", { recursive: true }).catch(() => {}))`);
await send("Page.navigate", { url: `${page}/?f=2#review` }); await sleep(1500);
const doc = await send("DOM.getDocument");
const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#csv-upload" });
await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [table] }); await sleep(2500);
await ev(`document.querySelector("#review-media-link").click()`);
await until(`document.querySelector("#review-media-status").textContent.startsWith("Media from")`);
check("folder linked", true, await ev(`document.querySelector("#review-media-status").textContent`));
await ev(`document.querySelector("#review-copy-open").click()`); await sleep(200);
await ev(`document.querySelector('[data-action="copy-start"]').click()`);
await until(`document.querySelector("#review-copy-panel").dataset.phase === "done"`, 120000);
const text = await ev(`document.querySelector("#review-copy-panel").innerText`);
check("copied what the folder has, the rest reported", text.startsWith("Copied 122 of 126 files into “out”. 4 could not be copied:"), text.split("\n").filter(Boolean).join(" | "));
const out = await ev(`(async () => { const root = await navigator.storage.getDirectory(); const out = await root.getDirectoryHandle("out"); const data = await root.getDirectoryHandle("data"); let n = 0, same = 0; for await (const [name, h] of out.entries()) { n++; const f = await h.getFile(); const [dep, orig] = name.split("__").slice(-2); const d = await (await data.getDirectoryHandle("地青")).getDirectoryHandle(dep); const o = await (await d.getFileHandle(orig)).getFile(); if (o.size === f.size) same++; } return { n, same }; })()`);
check("  122 files, each the original's size", out?.n === 122 && out.same === 122, JSON.stringify(out));
check("no exceptions", !logs.length, logs.join(" | "));
console.log(fails ? `${fails} failed` : "all passed");
await ev(`navigator.storage.getDirectory().then((r) => r.removeEntry("out", { recursive: true }).catch(() => {}))`);
await send("Page.close").catch(() => {}); ws.close(); process.exit(0);
