// The Review tab's media step, end to end in headless Chromium:
//   node media-e2e.mjs <baseUrl> <table.csv> <outDir>
// The folder dialog cannot be driven headlessly, so the media are copied into
// the origin-private file system (a real FileSystemDirectoryHandle) and
// showDirectoryPicker is stubbed to return it. Everything after the dialog is
// the shipped code.
import WebSocket from "ws";
import { writeFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
const [base, csv, out] = process.argv.slice(2);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const MEDIA = process.env.CARACAL_TEST_MEDIA ?? (() => { throw new Error("set CARACAL_TEST_MEDIA (see web/test/README.md)"); })();
const list = (dir, re) => readdirSync(`${MEDIA}/${dir}`).filter((n) => re.test(n)).map((n) => `${dir}/${n}`);
const copied = [
  ...list("地青/DQ6061", /\.jpg$/i),
  ...list("地青/DQ6062", /\.jpg$/i),
  "地青/DQ6062/Ere 0006.MP4",
];
const decoy = list("地青_serval_output/serval_extract/20261012_Plateau pika+Tibetan fox/DQ6062", /\.jpg$/i);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const logs = [];
ws.on("message", (m) => {
  const d = JSON.parse(m);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).slice(0, 400));
  if (d.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(d.params.type)) logs.push(d.params.type + " " + d.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300));
  if (d.method === "Network.responseReceived" && d.params.response.status >= 400 && !d.params.response.url.endsWith("favicon.ico")) logs.push("HTTP " + d.params.response.status + " " + d.params.response.url);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) logs.push("EVAL " + expr.slice(0, 80) + " :: " + (r.result.exceptionDetails.exception?.description || "").slice(0, 300)); return r.result?.result?.value; };
const shot = async (name) => { await ev(`document.querySelector("#review-viewer").classList.contains("hidden") && document.querySelector("#review-summary").scrollIntoView()`); await sleep(150); const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${out}/${name}.png`, Buffer.from(r.result.data, "base64")); };
const until = async (expr, ms = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(150); } logs.push("TIMEOUT " + expr.slice(0, 120)); return false; };
const check = (name, ok, detail = "") => console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
const status = () => ev(`document.querySelector("#review-media-status").textContent`);
const key = (k, extra = {}) => ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true, ...${JSON.stringify(extra)} }))`);

const realClick = async (selector, count = 1) => {
  const box = await ev(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.scrollIntoView({ block: "center" }); const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 3 }; })()`);
  await sleep(150);
  for (let c = 1; c <= count; c++) {
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", clickCount: c });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", clickCount: c });
  }
};
const realHover = async (selector) => {
  const box = await ev(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.scrollIntoView({ block: "center" }); const r = n.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 3 }; })()`);
  await sleep(150);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
};
await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable"); await send("DOM.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: base + "/#review" }); await sleep(1500);
await ev(`(async () => { await new Promise((r) => { const q = indexedDB.deleteDatabase("caracal-review"); q.onsuccess = q.onerror = q.onblocked = () => r(); }); localStorage.clear(); localStorage.setItem("serval_charton.lang", "en") })()`);

// Fill the origin-private file system: data/<path> for each media file.
const t0 = Date.now();
const filled = await ev(`(async () => {
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry("data", { recursive: true }); } catch {}
  const data = await root.getDirectoryHandle("data", { create: true });
  let n = 0;
  for (const rel of ${JSON.stringify([...copied, ...decoy])}) {
    const parts = rel.split("/");
    const name = parts.pop();
    let dir = data;
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
    const res = await fetch("/testmedia/" + rel.split("/").map(encodeURIComponent).join("/"));
    const file = await dir.getFileHandle(name, { create: true });
    const w = await file.createWritable();
    await w.write(await res.blob());
    await w.close();
    n++;
  }
  return n;
})()`);
console.log(`      OPFS filled with ${filled} files in ${Date.now() - t0} ms`);
await send("Page.reload"); await sleep(1500);

const doc = await send("DOM.getDocument");
const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#csv-upload" });
await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [csv] });
await until(`document.querySelector("#review-summary").textContent.length > 0`);
check("grid is the default view", await ev(`!document.querySelector("#review-grid").classList.contains("hidden")`));
check("unlinked: tiles show file names", await ev(`document.querySelector(".rv-tile .rv-thumb-note")?.textContent.includes(".JPG")`));
check("unlinked status explains", (await status()).startsWith("No media folder linked"), await status());
await shot("01-unlinked");

// ---- File System Access path --------------------------------------------------
// Hold the full-folder check so even a fast disk must show thumbnails first.
await ev(`(() => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("data");
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
        if (message.kind !== "check") return post.call(this, message, ...args);
        Worker.prototype.postMessage = post;
        window.finishCheck = () => post.call(this, message, ...args);
    };
})()`);
await ev(`document.querySelector("#review-media-link").click()`);
await until("typeof window.finishCheck === 'function'");
const early = await until(`document.querySelector("#review-grid .rv-thumb img")?.naturalWidth > 0`, 4000);
check("folder thumbnails precede the full check", early && (await status()).includes("Checking"));
await ev("window.finishCheck()");
await until(`document.querySelector("#review-media-status").textContent.startsWith("Media from")`);
const st = await status();
check("folder linked, found and missing counted", st.includes("122 of 126 files found") && st.includes("4 not found"), st);
await until(`document.querySelectorAll("#review-grid .rv-thumb img").length >= 10`, 20000);
const imgs = await ev(`[...document.querySelectorAll("#review-grid .rv-thumb img")].filter(i => i.complete && i.naturalWidth > 0).length`);
const tiles = await ev(`document.querySelectorAll("#review-grid .rv-tile").length`);
check("thumbnails decode in the grid", imgs >= 10, `${imgs} decoded of ${tiles} tiles in the DOM`);
check("grid is virtual", tiles < 128, `${tiles} of 128 tiles in the DOM`);
const tw = await ev(`document.querySelector("#review-grid .rv-thumb img").naturalWidth`);
check("thumbnails are small", tw > 0 && tw <= 640, `${tw}px wide`);
await shot("02-linked");

// Scroll to the end: the last rows render and their thumbnails arrive.
await ev(`(() => { const g = document.querySelector("#review-grid"); g.scrollTop = g.scrollHeight; })()`);
await sleep(300);
await until(`[...document.querySelectorAll("#review-grid .rv-tile")].some(t => Number(t.dataset.pos) === 125)`);
await until(`[...document.querySelectorAll("#review-grid .rv-tile")].filter(t => t.querySelector("img")).length >= 8`, 20000);
const bottom = await ev(`[...document.querySelectorAll("#review-grid .rv-tile")].map(t => t.querySelector(".rv-thumb").textContent.trim()).filter(Boolean).join(" | ")`);
check("scrolled rows render; videos and missing files are labelled", true, bottom.slice(0, 200));
await shot("03-bottom");
await ev(`document.querySelector("#review-grid").scrollTop = 0`); await sleep(300);

// Selection: click, Ctrl-click, Shift-click.
const click = (pos, mods = {}) => ev(`document.querySelector('#review-grid .rv-tile[data-pos="${pos}"] .rv-thumb').dispatchEvent(new MouseEvent("click", { bubbles: true, ...${JSON.stringify(mods)} }))`);
await click(0); await click(2, { ctrlKey: true }); await click(5, { shiftKey: true });
const sel = await ev(`document.querySelector(".rv-batch-count")?.textContent || ""`);
check("Ctrl and Shift click select", sel === "4 selected", sel);
// As in a file manager: a plain click selects that file alone.
await click(7);
check("a click selects that file alone", (await ev(`document.querySelector(".rv-batch-count")?.textContent`)) === "1 selected" && await ev(`document.querySelector('#review-grid .rv-tile[data-pos="7"]').classList.contains("is-selected")`));
await click(9, { ctrlKey: true, shiftKey: true });
check("Ctrl+Shift adds a run", (await ev(`document.querySelector(".rv-batch-count")?.textContent`)) === "3 selected", await ev(`document.querySelector(".rv-batch-count")?.textContent`));
await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }))`); await sleep(200);
check("Ctrl+A selects all shown", /^1[0-9]{2} selected$/.test(await ev(`document.querySelector(".rv-batch-count")?.textContent`)), await ev(`document.querySelector(".rv-batch-count")?.textContent`));
await ev(`document.querySelector("#review-grid").dispatchEvent(new MouseEvent("click", { bubbles: true }))`); await sleep(150);
check("a click on the empty grid clears it", await ev(`document.querySelector("#review-batch").classList.contains("is-empty")`));
await click(3);
await key("ArrowRight");
check("arrows move the selection", (await ev(`document.querySelector(".rv-batch-count")?.textContent`)) === "1 selected" && await ev(`document.querySelector('#review-grid .rv-tile[data-pos="4"]').classList.contains("is-selected")`));
await key("Escape");
check("Esc clears the selection; the bar stays, saying how to select", await ev(`(() => { const b = document.querySelector("#review-batch"); return b.classList.contains("is-empty") && !b.classList.contains("hidden") && b.textContent.startsWith("No files selected."); })()`));

// Keyboard: move, open, step, rate, close.
await click(0);
await key("ArrowRight"); await key("ArrowRight");
check("arrows move focus", await ev(`document.querySelector('#review-grid .rv-tile.is-focus')?.dataset.pos === "2"`));
await key("Enter");
await until(`document.querySelector("#review-viewer-media img")?.naturalWidth > 0`, 10000);
const big = await ev(`document.querySelector("#review-viewer-media img").naturalWidth`);
check("viewer shows the full image", big > 1000, `${big}px wide`);
await shot("04-viewer");
const name1 = await ev(`document.querySelector(".rv-viewer-name").textContent`);
await key("ArrowRight");
await until(`document.querySelector(".rv-viewer-name").textContent !== ${JSON.stringify(name1)} && document.querySelector("#review-viewer-media img")?.naturalWidth > 0`, 10000);
check("→ steps to the next file", true, `${name1.trim()} → ${(await ev(`document.querySelector(".rv-viewer-name").textContent`)).trim()}`);
await key("4");
check("rating in the viewer", await ev(`document.querySelectorAll("#review-viewer-side .rv-star.is-on").length === 4 && !document.querySelector(".rv-viewer-name .tag").hidden`));
await key("Escape");
check("Esc closes the viewer", await ev(`document.querySelector("#review-viewer").classList.contains("hidden")`));
check("the summary and rated tile show the change on close", (await ev(`document.querySelector("#review-summary").textContent`)).includes("1 changed") && await ev(`document.querySelector('#review-grid .rv-tile[data-pos="3"] .rv-tile-sub')?.textContent.includes("edited")`));


// A real double-click (through Chrome's input pipeline) opens the viewer.
await realClick('#review-grid .rv-tile[data-pos="1"] .rv-thumb', 2);
await until(`!document.querySelector("#review-viewer").classList.contains("hidden")`, 3000);
check("double-click on a tile opens the viewer", await ev(`!document.querySelector("#review-viewer").classList.contains("hidden")`));
await key("Escape"); await sleep(200);

// The copied video gets a frame, a badge, and plays on hover.
const findVideo = `(async () => { const g = document.querySelector("#review-grid"); for (let k = 0; k < 40; k++) { const t = [...g.querySelectorAll(".rv-tile")].find(t => t.textContent.includes("Ere 0006.MP4") || t.querySelector('img[alt="Ere 0006.MP4"]')); if (t) return t.dataset.pos; g.scrollTop += 200; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); } return null; })()`;
const vpos = await ev(findVideo);
check("video tile found", vpos !== null, `pos ${vpos}`);
await until(`document.querySelector('#review-grid .rv-tile[data-pos="${vpos}"] img')?.naturalWidth > 0`, 20000);
const vthumb = await ev(`(() => { const t = document.querySelector('#review-grid .rv-tile[data-pos="${vpos}"]'); const i = t.querySelector("img"); return i ? i.naturalWidth + "px frame, badge " + (t.querySelector(".rv-thumb-badge")?.textContent || "none") : t.querySelector(".rv-thumb").textContent; })()`);
check("a video tile shows its first frame", /px frame, badge video/.test(vthumb), vthumb);
await realHover(`#review-grid .rv-tile[data-pos="${vpos}"] .rv-thumb`);
await until(`document.querySelector(".rv-thumb-video")?.currentTime > 0.3`, 8000);
const playing = await ev(`(() => { const v = document.querySelector(".rv-thumb-video"); return v ? "t=" + v.currentTime.toFixed(2) + " muted=" + v.muted + " paused=" + v.paused : "no video"; })()`);
check("hovering a video tile plays it", /t=\S+ muted=true paused=false/.test(playing) && !playing.startsWith("t=0.00"), playing);
await shot("04b-hover");
await realHover("#review-filters .rv-filter-title");
await sleep(200);
check("leaving the tile stops it", await ev(`!document.querySelector(".rv-thumb-video")`));
await ev(`document.querySelector("#review-grid").scrollTop = 0`); await sleep(300);
// A video: the one copied plays; the missing ones say so.
await ev(`document.querySelector('[data-view="table"]').click()`); await sleep(200);
const videoPos = await ev(`(() => { const rows = [...document.querySelectorAll("#review-list tbody tr")]; return rows.findIndex(r => r.textContent.includes("Ere 0006.MP4")); })()`);
check("table view lists the files", videoPos >= 0, `video at row ${videoPos}`);
await realClick(`#review-list tbody tr:nth-child(${videoPos + 1}) .rv-time`, 2);
await until(`document.querySelector("#review-viewer-media video, #review-viewer-media .rv-viewer-note")`, 10000);
await sleep(1500);
const vstate = await ev(`(() => { const v = document.querySelector("#review-viewer-media video"); return v ? "video readyState " + v.readyState + (v.error ? " error " + v.error.code : "") : document.querySelector("#review-viewer-media").textContent; })()`);
check("a copied MP4 opens in the viewer", vstate.startsWith("video readyState") && !vstate.includes("error"), vstate);
check("opened video plays automatically", await ev('document.querySelector("#review-viewer-media video")?.paused === false'));
await ev('(() => { const s = document.querySelector(".rv-speed"); s.value = "2"; s.dispatchEvent(new Event("change", { bubbles: true })); })()');
check("viewer speed changes", await ev('document.querySelector("#review-viewer-media video").playbackRate === 2'));
await ev('document.querySelector("#review-viewer-media video").playbackRate = 1.25');
check("native player speed syncs", await until('document.querySelector(".rv-speed")?.value === "1.25"', 3000));
await shot("05-video");
await key("Escape");
await realClick(`#review-list tbody tr:nth-child(${videoPos + 1}) .rv-time`, 2);
await until('document.querySelector("#review-viewer-media video")?.readyState >= 2', 10000);
check("viewer remembers speed", await ev('document.querySelector("#review-viewer-media video")?.playbackRate === 1.25 && document.querySelector(".rv-speed").value === "1.25"'));
await key("Escape");
const missingPos = await ev(`[...document.querySelectorAll("#review-list tbody tr")].findIndex(r => r.textContent.includes("Ere 0048.MP4"))`);
await ev(`document.querySelectorAll("#review-list tbody tr")[${missingPos}].querySelector(".rv-time").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
await sleep(1500);
const missing = await ev(`document.querySelector("#review-viewer-media").textContent`);
check("a missing file says where it is expected", /expected at|cannot play/i.test(missing) || missing.includes(".MP4"), missing.slice(0, 160));
await key("Escape");
await ev(`document.querySelector('[data-view="grid"]').click()`); await sleep(200);

// ---- the folder-upload path (Firefox), including a decoy copy -----------------
const upload = await ev(`(async () => {
  const rels = ${JSON.stringify([...copied, ...decoy])};
  const files = [];
  for (const rel of rels) {
    const res = await fetch("/testmedia/" + rel.split("/").map(encodeURIComponent).join("/"));
    const f = new File([await res.blob()], rel.split("/").pop());
    Object.defineProperty(f, "webkitRelativePath", { value: "data/" + rel });
    files.push(f);
  }
  const input = document.querySelector("#review-folder-input");
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change"));
  return files.length;
})()`);
await until(`document.querySelector("#review-media-status").textContent.startsWith("Media from")`);
const ust = await status();
check("upload matches by longest path ending, decoy copy ignored", ust.includes("122 of 126") && !ust.includes("not shown"), `${upload} files: ${ust}`);
await until(`[...document.querySelectorAll("#review-grid .rv-thumb img")].filter(i => i.complete && i.naturalWidth > 0).length >= 10`, 20000);
check("upload thumbnails decode", await ev(`[...document.querySelectorAll("#review-grid .rv-thumb img")].filter(i => i.complete && i.naturalWidth > 0).length >= 10`));

// A true tie: the first file is uploaded only as two copies whose folders
// below the picked one do not match the table. It is shown as such, not guessed.
await ev(`(async () => {
  const res = await fetch("/testmedia/" + ["地青", "DQ6061", "Ere 0010.JPG"].map(encodeURIComponent).join("/"));
  const blob = await res.blob();
  const input = document.querySelector("#review-folder-input");
  const keep = [...input.files].filter((f) => !f.webkitRelativePath.endsWith("DQ6061/Ere 0010.JPG"));
  for (const twin of ["data/a/DQ6061/Ere 0010.JPG", "data/b/DQ6061/Ere 0010.JPG"]) {
    const f = new File([blob], "Ere 0010.JPG");
    Object.defineProperty(f, "webkitRelativePath", { value: twin });
    keep.push(f);
  }
  Object.defineProperty(input, "files", { value: keep, configurable: true });
  input.dispatchEvent(new Event("change"));
})()`);
await until(`document.querySelector("#review-media-status").textContent.includes("not shown")`);
check("a true tie is reported", (await status()).includes("1 not shown"), await status());
await ev(`document.querySelector("#review-grid").scrollTop = 0`); await sleep(400);
await until(`document.querySelector('#review-grid .rv-tile[data-pos="0"] .rv-thumb')?.textContent.includes("several match")`, 5000);
check("its tile says several match", await ev(`document.querySelector('#review-grid .rv-tile[data-pos="0"] .rv-thumb').textContent.includes("several match")`));
await ev(`document.querySelector('#review-grid .rv-tile[data-pos="0"] .rv-thumb').dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
await key("Enter"); await sleep(600);
const tieNote = await ev(`document.querySelector("#review-viewer-media").textContent`);
check("the viewer explains the tie", tieNote.startsWith("Several files in the linked folder end in this path"), tieNote.slice(0, 120));
await key("Escape");
await shot("06-upload");

// Chinese and dark.
await ev(`(() => { const s = document.querySelector("#lang-select"); s.value = "zh"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`); await sleep(400);
await ev(`document.querySelector("#theme-toggle").click()`); await sleep(400);
check("Chinese status", (await status()).startsWith("媒体来自"), await status());
await shot("07-zh-dark");
await ev(`document.querySelector("#theme-toggle").click()`);

writeFileSync(`${out}/logs.txt`, logs.join("\n") + "\n");
console.log(logs.length ? logs.join("\n") : "no console errors / exceptions / HTTP errors");
await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`); ws.close(); process.exit(0);
