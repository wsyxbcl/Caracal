// End-to-end check of the Review tab through the page:
//   node review-e2e.mjs <baseUrl> <table.csv> <outDir> <serval>
import WebSocket from "ws";
import { writeFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
const [base, csv, out, serval] = process.argv.slice(2);
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/dl`, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const logs = []; const requests = [];
let dialogs = [];
ws.on("message", (m) => {
  const d = JSON.parse(m);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).slice(0, 400));
  if (d.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(d.params.type)) logs.push(d.params.type + " " + d.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300));
  if (d.method === "Network.requestWillBeSent") requests.push(d.params.request.url);
  if (d.method === "Network.responseReceived" && d.params.response.status >= 400 && !d.params.response.url.endsWith("favicon.ico")) logs.push("HTTP " + d.params.response.status + " " + d.params.response.url);
  if (d.method === "Page.javascriptDialogOpening") { dialogs.push(d.params.message); send("Page.handleJavaScriptDialog", { accept: true }); }
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) logs.push("EVAL " + expr.slice(0, 80) + " :: " + (r.result.exceptionDetails.exception?.description || "").slice(0, 300)); return r.result?.result?.value; };
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${out}/${name}.png`, Buffer.from(r.result.data, "base64")); };
const until = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(150); } logs.push("TIMEOUT " + expr); return false; };
const upload = async () => {
  const doc = await send("DOM.getDocument");
  const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#csv-upload" });
  await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [csv] });
};
const summary = () => ev(`document.querySelector("#review-summary").textContent`);
const check = (name, ok, detail = "") => console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
const charton = () => requests.some((u) => u.includes("serval_charton_web_bg.wasm"));

await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable"); await send("DOM.enable");
await send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: `${out}/dl` });
await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: base + "/#review" }); await sleep(1500);
await ev(`(async () => { await new Promise((r) => { const q = indexedDB.deleteDatabase("caracal-review"); q.onsuccess = q.onerror = q.onblocked = () => r(); }); localStorage.clear(); localStorage.setItem("serval_charton.lang", "en"); localStorage.setItem("caracal.review.view", "table") })()`);
await send("Page.reload"); await sleep(2000);

check("#review opens Review", await ev(`!document.querySelector("#section-review").classList.contains("hidden") && document.querySelector("#mode-review").classList.contains("is-active")`));
check("empty state shown", (await ev(`document.querySelector("#review-empty").textContent`))?.includes("Open a tags.csv"));
await shot("01-empty");

await upload();
await until(`document.querySelector("#review-summary").textContent.length > 0`);
const s0 = await summary();
check("table loads", s0.startsWith("126 of 126 files"), s0);
check("charton not fetched in Review", !charton());
const rows = await ev(`document.querySelectorAll("#review-list tbody tr").length`);
check("first page rendered", rows === 100, `${rows} rows`);
const facets = await ev(`[...document.querySelectorAll("#review-filters legend")].map(l => l.textContent).join(", ")`);
console.log("      facets:", facets);
await shot("02-loaded");

// Import suggestions without touching records, then replace an existing chip.
async function importTags(name, content) {
  await ev(`(() => {
    const input = document.querySelector("#review-tags-file");
    const data = new DataTransfer();
    data.items.add(new File([${JSON.stringify(content)}], ${JSON.stringify(name)}));
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
}
const options = () => ev(`[...document.querySelectorAll("#rv-values-species option")].map(o => o.value)`);
await importTags("tags.txt", "Species\r\n\t无动物\r\n\t不确定物种\r\n\t无动物\r\n");
await until(`document.querySelector('#rv-values-species option[value="无动物"]')`);
const tags = await options();
check("digiKam tags merge without editing", tags.includes("不确定物种") && !tags.includes("Species") && tags.filter(v => v === "无动物").length === 1 && (await summary()) === s0);
await importTags("tags.csv", "tag,tagCN,mazeNameCN\nDemo,Demo 示例,展示名\n");
await until(`!document.querySelector("#review-tags-fields").classList.contains("hidden")`);
await ev(`document.querySelector("#review-tags-column").value = "tagCN"; document.querySelector("#review-tags-apply").click()`);
check("maze taglist uses the chosen writable column", (await options()).includes("Demo 示例") && !(await options()).includes("展示名") && (await summary()) === s0);
const originalChip = await ev(`document.querySelector('[data-action="rename"]').dataset.value`);
await ev(`document.querySelector('[data-action="rename"]').click()`);
await ev(`(() => { const input = document.activeElement; input.value = "无动物"; input.closest(".rv-add-box").querySelector('[data-action="save-tag"]').click(); })()`);
check("replace chip from imported vocabulary", await ev(`!!document.querySelector('[data-action="rename"][data-value="无动物"]')`) && (await summary()).includes("1 changed") && dialogs.length === 0);
await ev(`document.querySelector("#review-undo").click()`);
check("replace takes one undo", (await summary()) === s0 && (await ev(`document.querySelector('[data-action="rename"]').dataset.value`)) === originalChip);

await ev(`document.querySelector('[data-action="media-type"][value="photos"]').click(); document.querySelector('[data-action="select"]').click(); document.querySelector('[data-action="media-type"][value="videos"]').click()`);
const videoCount = await ev(`document.querySelectorAll("#review-list tbody tr").length`);
check("videos filter clears hidden photo selection", videoCount > 0 && (await summary()).startsWith(videoCount + " of 126") && await ev(`[...document.querySelectorAll("#review-list tbody tr")].every(row => /\\.mp4$/i.test(row.querySelector(".rv-name").textContent.trim()) && !row.querySelector('[data-action="select"]').checked)`));
// Supply the visible filenames through the folder-upload entry point. The copy
// preview only needs names; it reads file bytes when the user starts copying.
await ev(`(() => {
  const input = document.querySelector("#review-folder-input");
  const data = new DataTransfer();
  for (const name of document.querySelectorAll("#review-list tbody tr .rv-name")) {
    data.items.add(new File([], name.textContent.trim()));
  }
  input.files = data.files;
  input.dispatchEvent(new Event("change"));
})()`);
await ev(`document.querySelector("#review-copy-open").click()`);
check("copy scope contains shown videos", await ev(`document.querySelector("#review-copy-panel").innerText.includes("Copy all ${videoCount} shown files")`));
await ev(`document.querySelector("#review-export-open").click()`);
check("export includes shown scope and drops hidden selection", await ev(`document.querySelector("#review-export-panel").innerText.includes("Shown files (${videoCount})") && !document.querySelector('#review-export-panel [value="selected"]')`));
await ev(`document.querySelector("#review-export-open").click(); document.querySelector('[data-action="clear-filters"]').click()`);
check("clear restores all media types", (await summary()) === s0 && await ev(`document.querySelector('[data-action="media-type"][value="all"]').checked`));

// Filter to one species via its facet checkbox.
await ev(`[...document.querySelectorAll("#review-filters .rv-check")].find(l => l.textContent.includes("Red fox")).querySelector("input").click()`);
await sleep(300);
const s1 = await summary();
check("species facet filters", /^\d+ of 126 files/.test(s1) && !s1.startsWith("126 of"), s1);
await shot("03-filtered");
await ev(`document.querySelector("[data-action=clear-filters]").click()`); await sleep(300);

// Rate the first row 2.
const firstName = await ev(`document.querySelector("#review-list tbody tr .rv-name").textContent`);
await ev(`document.querySelector("#review-list tbody tr [data-action=rate][data-value='2']").click()`); await sleep(300);
check("rating edits a file", (await summary()).includes("1 changed"), await summary());
check("edited tag shown", await ev(`document.querySelector("#review-list tbody tr").textContent.includes("edited")`));

// Add a species already in the table to the second row (no confirmation).
const secondName = await ev(`document.querySelectorAll("#review-list tbody tr .rv-name")[1].textContent`);
await ev(`document.querySelectorAll("#review-list tbody tr")[1].querySelectorAll("[data-action=add]")[0].click()`); await sleep(200);
await ev(`(() => { const i = document.querySelector(".rv-add-input"); i.value = "Red fox"; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`); await sleep(300);
check("species added", (await summary()).includes("2 changed"), await summary());
check("no confirmation for a known value", dialogs.length === 0, dialogs.join(" | "));

// Removing a file's only species is refused with an explanation.
await ev(`document.querySelectorAll("#review-list tbody tr")[2].querySelector("[data-action=remove][data-field=species]").click()`); await sleep(300);
const err = await ev(`getComputedStyle(document.querySelector("#error")).display !== "none" ? document.querySelector("#error").textContent : ""`);
check("last species refused", err.includes("last species"), err);
check("refusal changed nothing", (await summary()).includes("2 changed"));

// Undo the species add, then redo it with the keyboard-free path.
await ev(`document.querySelector("#review-undo").click()`); await sleep(300);
check("undo", (await summary()).includes("1 changed"), await summary());
await ev(`document.querySelectorAll("#review-list tbody tr")[1].querySelectorAll("[data-action=add]")[0].click()`); await sleep(200);
await ev(`(() => { const i = document.querySelector(".rv-add-input"); i.value = "Red fox"; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`); await sleep(300);

// A keyboard rating on the focused row.
await ev(`document.querySelectorAll("#review-list tbody tr")[3].querySelector(".rv-time").click()`); await sleep(150);
await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "5", bubbles: true }))`); await sleep(300);
check("keyboard rating", (await summary()).includes("3 changed"), await summary());
await ev(`document.querySelector("#review-undo").click()`); await sleep(300);
await shot("04-edited");

// Export the changed files and hand them to serval.
await ev(`document.querySelector("#review-export-open").click()`); await sleep(200);
check("export: one button, the changed files chosen first", await ev(`document.querySelector('#review-export-panel input[value="changed"]')?.checked === true && document.querySelectorAll('#review-export-panel input[name="rv-export"]').length >= 3`), await ev(`document.querySelector("#review-export-panel").innerText.split("\\n").filter(Boolean).slice(0, 5).join(" | ")`));
await ev(`document.querySelector('[data-action="export-download"]').click()`);
await sleep(1500);
const files = readdirSync(`${out}/dl`);
check("export downloaded", files.length === 1, files.join(", "));
if (files.length === 1 && serval) {
  let stderr = "";
  try {
    execFileSync(serval, ["xmp", "write", `${out}/dl/${files[0]}`, "--dry-run", "--progress", "json"], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) { stderr = String(e.stderr || e); }
  const result = execFileSync(serval, ["xmp", "write", `${out}/dl/${files[0]}`, "--dry-run", "--progress", "json"], { stdio: ["ignore", "ignore", "pipe"] }).toString?.() ?? "";
  void stderr; void result;
}
writeFileSync(`${out}/names.txt`, `${firstName}\n${secondName}\n`);

// Reload: the edits come back for the same table.
await send("Page.reload"); await sleep(2000);
await upload();
await until(`document.querySelector("#review-summary").textContent.length > 0`);
const note = await ev(`document.querySelector("#review-note").textContent`);
check("edits restored after reload", note.includes("Restored 2 edits") && (await summary()).includes("2 changed"), note);
await shot("05-restored");

// Chinese.
await ev(`(() => { const s = document.querySelector("#lang-select"); s.value = "zh"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`); await sleep(500);
check("Chinese", (await summary()).startsWith("共 126 个文件"), await summary());
await shot("06-zh");
await ev(`(() => { const s = document.querySelector("#lang-select"); s.value = "en"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`); await sleep(300);

// Time analysis builds the charts on first entry.
check("charton still not fetched", !charton());
await ev(`document.querySelector("#mode-time").click()`);
await until(`document.querySelectorAll("#overview-frame svg").length > 0`, 60000);
check("Time builds on first entry", charton() && await ev(`document.querySelectorAll("#overview-frame svg").length > 0`));
check("hash cleared", await ev(`location.hash === ""`));
check("the header shows Time as the current mode", await ev(`document.querySelector(".site-header #mode-time").classList.contains("is-active") && !document.querySelector("#mode-review").classList.contains("is-active")`));
await shot("07-time");
await ev(`document.querySelector("#mode-review").click()`); await sleep(800);
check("back to Review keeps edits", (await summary()).includes("2 changed"), await summary());
await shot("08-review-again");

writeFileSync(`${out}/logs.txt`, logs.join("\n") + "\n");
console.log(logs.length ? logs.join("\n") : "no console errors / exceptions / HTTP errors");
await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`); ws.close(); process.exit(0);
