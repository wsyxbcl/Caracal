// Review's media copy, end to end: media from Waxbill's bridge (bridge-harness),
// written into a folder in the origin-private file system (the folder dialog
// cannot be driven headlessly, so showDirectoryPicker returns that folder).
//   node copy-e2e.mjs <caracal url> <bridge base for bridge-table.csv>
import WebSocket from "ws";
import { readFileSync, statSync } from "node:fs";
const [page, base] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const logs = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => {
  const d = JSON.parse(m);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true });
  if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).slice(0, 300));
  if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") logs.push("error " + d.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300));
});
const ev = async (expr) => { let done = false; const r = await Promise.race([send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }).then((x) => { done = true; return x; }), sleep(30000).then(() => { if (!done) logs.push("HUNG " + expr.slice(0, 100)); return {}; })]); if (r.result?.exceptionDetails) logs.push("EVAL " + expr.slice(0, 60) + " :: " + (r.result.exceptionDetails.exception?.description || "").slice(0, 200)); return r.result?.result?.value; };
const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(150); } return false; };
let fails = 0; const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "ok  " : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.showDirectoryPicker = async (options) => {
  window.pickedWith = options;
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("out", { create: true });
};` });

const TABLE = new URL("bridge-table.csv", import.meta.url).pathname;
const link = `#review&table=${encodeURIComponent(TABLE)}&source=${encodeURIComponent(base)}`;
async function visit(lang = "en") {
  await send("Page.navigate", { url: `${page}?c=${Date.now()}` }); await sleep(600);
  await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", ${JSON.stringify(lang)}); localStorage.setItem("caracal.review.view", "grid"); indexedDB.deleteDatabase("caracal-review")`);
  await send("Page.navigate", { url: `${page}?c=${Date.now()}${link}` });
  await until(`document.querySelector("#review-media-status")?.textContent.includes("found")`, 15000);
}
const outFiles = () => ev(`(async () => { const root = await navigator.storage.getDirectory(); const out = await root.getDirectoryHandle("out", { create: true }); const list = {}; for await (const [name, h] of out.entries()) list[name] = (await h.getFile()).size; return list; })()`);
const clearOut = () => ev(`navigator.storage.getDirectory().then((root) => root.removeEntry("out", { recursive: true }).catch(() => {}))`);
const panel = () => ev(`(() => { const p = document.querySelector("#review-copy-panel"); return p.classList.contains("hidden") ? null : p.innerText; })()`);
const finished = `document.querySelector("#review-copy-panel")?.dataset.phase === "done"`;
const tileClick = (pos, mods = {}) => ev(`document.querySelector('#review-grid .rv-tile[data-pos="${pos}"] .rv-thumb').dispatchEvent(new MouseEvent("click", { bubbles: true, ...${JSON.stringify(mods)} }))`);
const tileName = (pos) => ev(`(() => { const t = document.querySelector('#review-grid .rv-tile[data-pos="${pos}"]'); return t.querySelector("img")?.alt || t.querySelector(".rv-thumb").textContent; })()`);
const mediaOf = (rel) => `${process.env.CARACAL_TEST_MEDIA}/地青/${rel}`;

await visit();
await clearOut();
check("the copy button is offered once media are linked", await ev(`!document.querySelector("#review-copy-open").disabled && document.querySelector("#review-copy-open").textContent === "Copy media…"`));
await ev(`document.querySelector("#review-copy-open").click()`); await sleep(200);
let text = await panel();
check("nothing selected: all shown files", text?.startsWith("Copy all 127 shown files into one folder, each named by its tags."), text?.split("\n")[0]);
check("  example names: tags, deployment, file name", /untagged__DQ606\d__Ere \d{4}\.(JPG|MP4)/.test(text), text?.split("\n").slice(1, 5).join(" | "));
check("  says the files themselves are not changed", text?.includes("the files themselves are not changed"));

// Three files ticked: the panel follows the selection.
const picks = [0, 1, 2];
await tileClick(0, { ctrlKey: true }); await tileClick(1, { ctrlKey: true }); await tileClick(2, { ctrlKey: true }); await sleep(300);
const names = []; for (const p of picks) names.push(await tileName(p));
text = await panel();
check("three ticked: the selected files", text?.startsWith("Copy the 3 selected files"), text?.split("\n")[0]);

// Tag one of them, so its name carries the edit.
await ev(`(() => { const i = document.querySelector(".rv-batch-species"); i.value = "Snow leopard"; i.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector('[data-action="batch-species"]').click(); })()`);
await sleep(500);
await ev(`document.querySelector('[data-action="copy-start"]').click()`);
await until(finished, 20000);
text = await panel();
check("copied the three", text?.startsWith("Copied 3 of 3 files into “out”."), String(text) + " | " + logs.join(" | "));
check("  the folder was asked for read and write", await ev(`window.pickedWith?.mode === "readwrite"`));
let out = await outFiles(); if (!out) { console.log(logs.join("\n")); process.exit(1); }
// Ere 0014.JPG already had Red fox with individual RF01: two species, sorted.
const expect = names.map((n) => (n === "Ere 0014.JPG" ? `Red fox+Snow leopard__RF01__DQ6061__${n}` : `Snow leopard__DQ6061__${n}`));
check("  named by the edited tags", expect.every((n) => n in out), Object.keys(out).join(" | "));
const dq = (n) => mediaOf(`DQ6061/${n}`);
check("  each the original's size", names.every((n, i) => out[expect[i]] === statSync(dq(n)).size));
const same = await ev(`(async () => { const root = await navigator.storage.getDirectory(); const out = await root.getDirectoryHandle("out"); const f = await (await out.getFileHandle(${JSON.stringify(expect[0])})).getFile(); const a = new Uint8Array(await f.arrayBuffer()); const b = new Uint8Array(await (await fetch(${JSON.stringify(base)} + "media?path=" + encodeURIComponent(${JSON.stringify(dq(names[0]))}))).arrayBuffer()); return a.length === b.length && a.every((x, i) => x === b[i]); })()`);
check("  byte for byte", same);

// Again: already there, nothing new.
await ev(`document.querySelector('[data-action="copy-close"]').click()`); await sleep(100);
await ev(`document.querySelector("#review-copy-open").click()`); await sleep(100);
await ev(`document.querySelector('[data-action="copy-start"]').click()`);
await until(finished, 20000);
text = await panel();
check("copying again: all there already", text?.startsWith("Copied 0 of 3 files into “out”. 3 were there already."), text);
check("  no new files", Object.keys(await outFiles()).length === 3);

// A different file under one of the names: this copy becomes _1.
await ev(`(async () => { const root = await navigator.storage.getDirectory(); const out = await root.getDirectoryHandle("out"); const h = await out.getFileHandle(${JSON.stringify(expect[1])}); const w = await h.createWritable(); await w.write("something else"); await w.close(); })()`);
await ev(`document.querySelector('[data-action="copy-close"]').click()`); await sleep(100);
await ev(`document.querySelector("#review-copy-open").click()`); await sleep(100);
await ev(`document.querySelector('[data-action="copy-start"]').click()`);
await until(finished, 20000);
text = await panel();
out = await outFiles();
const numbered = expect[1].replace(/(\.[^.]+)$/, "_1$1");
check("a different file with the name: this copy ends in _1", text?.startsWith("Copied 1 of 3") && out[numbered] === statSync(dq(names[1])).size && out[expect[1]] === 14, `${text} | ${Object.keys(out).join(" | ")}`);

// Everything shown, including the file Waxbill does not have.
await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`); await sleep(200);
await clearOut();
await ev(`document.querySelector('[data-action="copy-close"]').click()`); await sleep(100);
await ev(`document.querySelector("#review-copy-open").click()`); await sleep(100);
check("selection cleared: back to all shown", (await panel())?.startsWith("Copy all 127 shown files"), (await panel())?.split("\n")[0]);
const t0 = Date.now();
await ev(`document.querySelector('[data-action="copy-start"]').click()`);
await sleep(150);
const mid = await ev(`document.querySelector("#review-copy-panel progress") ? document.querySelector("#review-copy-panel p").textContent : null`);
check("while copying: progress and Cancel", /^Copying into “out”: \d+ of 127$/.test(mid ?? "") && await ev(`!!document.querySelector('[data-action="copy-cancel"]')`), String(mid));
await until(finished, 120000);
text = await panel();
out = await outFiles();
check("all shown: 126 copied, 1 failed", text?.startsWith("Copied 126 of 127 files into “out”. 1 could not be copied:"), `${text?.split("\n").join(" | ")} (${Date.now() - t0} ms)`);
check("  the failure names the file and why", text?.includes("DQ6061/Gone 9999.JPG — not found"));
check("  126 files, none for the missing one", Object.keys(out).length === 126 && !Object.keys(out).some((n) => n.includes("Gone 9999")), `${Object.keys(out).length} files`);
const totalBytes = Object.values(out).reduce((a, b) => a + b, 0);
check("  every file complete", Object.entries(out).every(([n, size]) => { const orig = n.split("__").pop(); const dep = n.split("__").slice(-2, -1)[0]; return size === statSync(mediaOf(`${dep}/${orig}`)).size; }), `${(totalBytes / 1e6).toFixed(0)} MB`);

// Cancel part way: what is in the folder is whole, and the summary says so.
await clearOut();
await ev(`document.querySelector('[data-action="copy-close"]').click()`); await sleep(100);
await ev(`document.querySelector("#review-copy-open").click()`); await sleep(100);
await ev(`document.querySelector('[data-action="copy-start"]').click()`);
await until(`/: ([3-9]|\\d\\d+) of/.test(document.querySelector("#review-copy-panel p")?.textContent || "")`, 20000);
await ev(`document.querySelector('[data-action="copy-cancel"]').click()`);
await until(finished, 20000);
text = await panel();
out = await outFiles();
const m = /^Cancelled after (\d+) of 127 files; (\d+) were copied into “out”\./.exec(text || "");
check("cancel: the summary says how far it got", !!m && Number(m[2]) === Object.keys(out).length, `${text} | ${Object.keys(out).length} in the folder`);
check("  nothing half-written", Object.entries(out).every(([n, size]) => size === statSync(mediaOf(`${n.split("__").slice(-2, -1)[0]}/${n.split("__").pop()}`)).size));

// Chinese.
await visit("zh");
await ev(`document.querySelector("#review-copy-open").click()`); await sleep(200);
text = await panel();
check("Chinese", (await ev(`document.querySelector("#review-copy-open").textContent`)) === "复制媒体…" && text?.startsWith("把当前显示的全部 127 个文件复制到一个文件夹"), text?.split("\n")[0]);

// Without media, the button says why it cannot copy.
await send("Page.navigate", { url: `${page}?c=${Date.now()}#review` }); await sleep(1500);
const upload = await send("DOM.getDocument");
const node = await send("DOM.querySelector", { nodeId: upload.result.root.nodeId, selector: "#csv-upload" });
await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [TABLE] }); await sleep(2500);
check("no media linked: the button is off and says why", await ev(`(() => { const b = document.querySelector("#review-copy-open"); return b.disabled && ["Link the media first.", "请先关联媒体。"].includes(b.title); })()`), await ev(`(() => { const b = document.querySelector("#review-copy-open"); return JSON.stringify({ disabled: b.disabled, title: b.title, text: b.textContent, status: document.querySelector("#review-media-status").textContent, hash: location.hash }); })()`));

check("no console errors / exceptions", !logs.length, logs.slice(0, 5).join(" || "));
console.log(fails ? `${fails} failed` : "all passed");
await clearOut();
await send("Page.close").catch(() => {}); ws.close(); process.exit(0);
