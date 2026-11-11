// Caracal reading a table and its media from Waxbill's bridge, end to end:
//   node bridge-e2e.mjs <caracal url> <bridge base for bridge-table.csv>
// The bridge is Waxbill's own bridge.rs (bridge-harness). Requests to it pass
// through CDP's Fetch domain so the test can hold one, fail them all (Waxbill
// closed) or answer `missing` (a later Waxbill).
import WebSocket from "ws";
const [page, base] = process.argv.slice(2);
const TABLE = new URL("bridge-table.csv", import.meta.url).pathname; // the path Waxbill serves
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const logs = [];
let bridgeMode = "pass"; let held = null; const seen = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => {
  const d = JSON.parse(m);
  if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + (d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text).slice(0, 300));
  if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") logs.push("error " + d.params.args.map((a) => a.value ?? a.description).join(" ").slice(0, 300));
  if (d.method === "Fetch.requestPaused") {
    const { requestId, request } = d.params;
    seen.push(request.url);
    const origin = request.headers.Origin || request.headers.origin;
    if (bridgeMode === "fail") return send("Fetch.failRequest", { requestId, errorReason: "ConnectionRefused" });
    if (bridgeMode === "hold-info" && request.url.endsWith("/info")) { held = requestId; return; }
    if (bridgeMode === "no-missing" && request.url.endsWith("/missing")) {
      return send("Fetch.fulfillRequest", { requestId, responseCode: 404, responseHeaders: [
        { name: "Access-Control-Allow-Origin", value: origin || "*" }], body: "" });
    }
    send("Fetch.continueRequest", { requestId });
  }
});
const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) logs.push("EVAL " + expr.slice(0, 60) + " :: " + (r.result.exceptionDetails.exception?.description || "").slice(0, 200)); return r.result?.result?.value; };
const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(150); } return false; };
let fails = 0; const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "ok  " : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Fetch.enable", { patterns: [{ urlPattern: "http://127.0.0.1:8799/*" }] });

const link = (mode, src = base, table = TABLE) => `#${mode}${table ? "&table=" + encodeURIComponent(table) : ""}${src ? "&source=" + encodeURIComponent(src) : ""}`;
let visits = 0;
async function visit(hash, { lang = "en", wait = true } = {}) {
  await send("Page.navigate", { url: `${page}?b=${++visits}` }); await sleep(600);
  await ev(`localStorage.setItem("serval_charton.lang", ${JSON.stringify(lang)}); localStorage.setItem("caracal.review.view", "grid"); indexedDB.deleteDatabase("caracal-review")`);
  await send("Page.navigate", { url: `${page}?b=${++visits}${hash}` });
  if (wait) await sleep(2500);
}
const note = () => ev(`(() => { const n = document.querySelector("#link-note"); return n.classList.contains("hidden") ? null : n.textContent; })()`);
const mode = () => ev(`[...document.querySelectorAll("#mode-switch .is-active")].map((b) => b.id.replace("mode-", ""))[0] ?? null`);
const status = () => ev(`document.querySelector("#review-media-status").textContent`);
const goodThumbs = `[...document.querySelectorAll("#review-grid .rv-thumb img")].filter(i => i.complete && i.naturalWidth > 0).length`;
const openRow = async (name) => {
  await ev(`document.querySelector('[data-view="table"]').click()`); await sleep(200);
  const pos = await ev(`[...document.querySelectorAll("#review-list tbody tr")].findIndex(r => r.textContent.includes(${JSON.stringify(name)}))`);
  await ev(`document.querySelectorAll("#review-list tbody tr")[${pos}].querySelector(".rv-time").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
  return pos;
};
const closeViewer = async () => { await ev(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`); await sleep(200); await ev(`document.querySelector('[data-view="grid"]').click()`); await sleep(200); };

// ---- a Review link: the note, then the table and media from Waxbill -----------
bridgeMode = "hold-info";
await visit(link("review"), { wait: false });
await until(`document.querySelector("#link-note") && !document.querySelector("#link-note").classList.contains("hidden")`, 8000);
await sleep(300);
check("while asking Waxbill: the note says so first", (await note())?.startsWith("Reading “bridge-table.csv” from Waxbill on this computer"), String(await note()));
bridgeMode = "pass"; if (held) await send("Fetch.continueRequest", { requestId: held });
await until(`document.querySelector("#review-media-status")?.textContent.includes("Waxbill")`, 10000);
check("the table opens in Review", (await mode()) === "review", String(await mode()));
check("  the note is gone", (await note()) === null, String(await note()));
check("  the source shows the table's name", await ev(`document.querySelector("#current-source-name").textContent`) === "bridge-table.csv");
await until(`document.querySelector("#review-media-status").textContent.includes("found")`, 10000);
check("  media from Waxbill, with Waxbill's count", (await status()) === "Media from Waxbill on this computer: 126 of 127 files found, 1 not found (e.g. DQ6061/Gone 9999.JPG)Keep Waxbill open while viewing or copying media, or link the media folder to work without it.", await status());
check("  the address keeps the source (a reload reads it again)", await ev(`location.hash`) === link("review"), await ev(`location.hash`));
await until(`${goodThumbs} >= 10`, 20000);
check("  thumbnails decode", (await ev(goodThumbs)) >= 10, `${await ev(goodThumbs)} shown`);
check("  thumbnails were fetched by the workers, not the page", seen.some((u) => u.includes("/media?path=")) && (await ev(`performance.getEntriesByType("resource").filter(e => e.name.includes("/media?path=")).length`)) === 0, `page fetched ${await ev(`performance.getEntriesByType("resource").filter(e => e.name.includes("/media?path=")).length`)}`);

await openRow("Ere 0010.JPG");
await until(`document.querySelector("#review-viewer-media img")?.naturalWidth > 0`, 8000);
check("a photo opens in the viewer", await ev(`document.querySelector("#review-viewer-media img")?.naturalWidth`) > 1000, String(await ev(`document.querySelector("#review-viewer-media img")?.naturalWidth`)));
await closeViewer();

await openRow("Gone 9999.JPG");
await until(`document.querySelector("#review-viewer-media .rv-viewer-note")`, 8000);
check("a file Waxbill lacks says so", (await ev(`document.querySelector("#review-viewer-media").textContent`))?.startsWith("Waxbill did not find this file"), await ev(`document.querySelector("#review-viewer-media").textContent`));
await closeViewer();

seen.length = 0;
await openRow("Ere 0006.MP4");
await until(`document.querySelector("#review-viewer-media video")?.readyState >= 1`, 10000);
const seek = await ev(`new Promise((ok) => { const v = document.querySelector("#review-viewer-media video"); const t0 = performance.now(); v.onseeked = () => ok("at " + v.currentTime.toFixed(1) + " of " + v.duration.toFixed(1) + " s in " + Math.round(performance.now() - t0) + " ms, src " + v.src.slice(0, 30)); v.currentTime = v.duration * 0.8; setTimeout(() => ok("no seek"), 8000); })`);
check("a video streams from Waxbill and seeks", /^at \S+ of \S+ s in \d+ ms, src http:\/\/127\.0\.0\.1:8799/.test(seek), seek);
await closeViewer();

// The video's tile: its first frame, read in ranges.
const findTile = (name) => ev(`(async () => { const g = document.querySelector("#review-grid"); g.scrollTop = 0; for (let k = 0; k < 60; k++) { const t = [...g.querySelectorAll(".rv-tile")].find(t => t.textContent.includes(${JSON.stringify(name)}) || t.querySelector('img[alt=${JSON.stringify(name)}]')); if (t) return t.dataset.pos; g.scrollTop += 150; await new Promise(r => setTimeout(r, 60)); } return null; })()`);
seen.length = 0;
const vpos = await findTile("Ere 0006.MP4");
await until(`document.querySelector('#review-grid .rv-tile[data-pos="${vpos}"] img')?.naturalWidth > 0`, 15000);
check("a video tile shows its first frame", await ev(`document.querySelector('#review-grid .rv-tile[data-pos="${vpos}"] img')?.naturalWidth > 0`), `pos ${vpos}`);
const gpos = await findTile("Gone 9999.JPG");
await until(`document.querySelector('#review-grid .rv-tile[data-pos="${gpos}"] .rv-thumb')?.textContent.includes("not found")`, 8000);
check("the missing file's tile says not found", await ev(`document.querySelector('#review-grid .rv-tile[data-pos="${gpos}"] .rv-thumb')?.textContent.includes("not found")`));

// Reload: read from Waxbill again.
await send("Page.reload"); await sleep(3000);
await until(`document.querySelector("#review-media-status")?.textContent.includes("Waxbill")`, 10000);
check("reloading reads the table from Waxbill again", (await status())?.startsWith("Media from Waxbill") && (await mode()) === "review", await status());

// ---- an earlier Waxbill, without `missing` ------------------------------------
bridgeMode = "no-missing";
await visit(link("review"));
await until(`document.querySelector("#review-media-status")?.textContent.includes("Waxbill")`, 10000);
await sleep(500);
check("without `missing`: the total alone", (await status()) === "Media from Waxbill on this computer: 127 filesKeep Waxbill open while viewing or copying media, or link the media folder to work without it.", await status());
bridgeMode = "pass";

// ---- the browser lets only the page reach this computer ---------------------
await send("Page.addScriptToEvaluateOnNewDocument", { source: `{
  const Real = Worker;
  window.Worker = class extends Real {
    constructor(url, options) {
      const code = 'import ' + JSON.stringify(String(url)) + '; const f = self.fetch; self.fetch = (u, i) => String(u).includes(":8799/") ? Promise.reject(new TypeError("blocked")) : f(u, i);';
      super(URL.createObjectURL(new Blob([code], { type: "text/javascript" })), options);
    }
  };
}` }).then((r) => (globalThis.blockScript = r.result.identifier));
await visit(link("review"));
await until(`${goodThumbs} >= 10`, 20000);
check("workers blocked: the page fetches for them", (await ev(goodThumbs)) >= 10, `${await ev(goodThumbs)} shown`);
check("  through the page", (await ev(`performance.getEntriesByType("resource").filter(e => e.name.includes("/media?path=")).length`)) >= 10, `page fetched ${await ev(`performance.getEntriesByType("resource").filter(e => e.name.includes("/media?path=")).length`)}`);
check("  and the status is still fine", (await status())?.startsWith("Media from Waxbill on this computer"), await status());
await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: globalThis.blockScript });

// ---- Waxbill closes while the page is open -----------------------------------------
await visit(link("review"));
await until(`${goodThumbs} >= 10`, 20000);
bridgeMode = "fail";
await ev(`document.querySelector("#review-grid").scrollTop = 1e6`); await sleep(2500);
check("Waxbill closed: the status says so", (await status())?.startsWith("Waxbill no longer answers"), await status());
check("  new tiles say Waxbill closed", await ev(`[...document.querySelectorAll("#review-grid .rv-thumb")].some(t => t.textContent.includes("Waxbill closed"))`));
await ev(`document.querySelector("#header-reload")?.click()`); await sleep(1500);
check("  reloading the table says Waxbill closed", (await ev(`document.querySelector("#error")?.textContent || document.querySelector(".error")?.textContent || ""`))?.includes("Could not read the table from Waxbill again"), await ev(`[...document.querySelectorAll("[id*=error], .error")].map(e => e.id + ":" + e.textContent).join(" | ").slice(0, 200)`));

// ---- Waxbill closes, and this browser remembers a media folder -----------------------
// The folder is in the origin-private file system, filled from the bridge, and
// remembered as the page remembers a picked one.
bridgeMode = "pass";
const remember = (prompt) => ev(`(async () => {
  const root = await navigator.storage.getDirectory();
  const data = await root.getDirectoryHandle("data", { create: true });
  const table = await (await fetch(${JSON.stringify(base)} + "table")).text();
  const media = [...new Set(table.split(String.fromCharCode(10)).slice(1).map((l) => l.split(",")[0].replace(/[.]xmp$/i, "")).filter(Boolean))];
  let n = 0;
  for (const path of media) {
    const rel = path.split("/data/")[1];
    const r = await fetch(${JSON.stringify(base)} + "media?path=" + encodeURIComponent(path));
    if (!r.ok) continue;
    let dir = data; const parts = rel.split("/"); const name = parts.pop();
    for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
    try { await dir.getFileHandle(name); n++; continue; } catch {}
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await r.body.pipeTo(w); n++;
  }
  await new Promise((ok, fail) => { const q = indexedDB.open("caracal-review", 1); q.onupgradeneeded = () => q.result.createObjectStore("kv"); q.onsuccess = () => { const tx = q.result.transaction("kv", "readwrite"); tx.objectStore("kv").put(data, "mediaFolder"); tx.oncomplete = () => { q.result.close(); ok(); }; tx.onerror = fail; }; q.onerror = fail; });
  if (${prompt}) FileSystemHandle.prototype.queryPermission = async () => "prompt";
  return n;
})()`);
await visit(link("review"));
await until(`${goodThumbs} >= 10`, 20000);
const filled = await remember(false);
bridgeMode = "fail";
await ev(`document.querySelector("#review-grid").scrollTop = 1e6`);
await until(`document.querySelector("#review-media-status").textContent.startsWith("Media from “data")`, 20000);
check("Waxbill closed, remembered folder still readable: it takes over", (await status())?.startsWith("Media from “data"), `${filled} files in the folder; ${await status()}`);
await until(`${goodThumbs} >= 10 && ![...document.querySelectorAll("#review-grid .rv-thumb")].some(t => t.textContent.includes("Waxbill closed"))`, 20000);
check("  thumbnails come back from the folder", (await ev(goodThumbs)) >= 10 && !(await ev(`[...document.querySelectorAll("#review-grid .rv-thumb")].some(t => t.textContent.includes("Waxbill closed"))`)), `${await ev(goodThumbs)} shown`);

bridgeMode = "pass";
await visit(link("review"));
await until(`${goodThumbs} >= 10`, 20000);
await remember(true);
bridgeMode = "fail";
await ev(`document.querySelector("#review-grid").scrollTop = 1e6`);
await until(`!document.querySelector("#review-media-recall").classList.contains("hidden")`, 10000);
const offer = await ev(`(() => { const b = document.querySelector("#review-media-recall"); return b.classList.contains("hidden") ? null : b.textContent; })()`);
check("Waxbill closed, the folder needs asking: one click offered", offer === "Use “data” again" && (await status())?.startsWith("Waxbill no longer answers"), `${offer} | ${await status()}`);
await ev(`document.querySelector("#review-media-recall").click()`);
await until(`document.querySelector("#review-media-status").textContent.startsWith("Media from “data")`, 20000);
check("  the click links it", (await status())?.startsWith("Media from “data"), await status());
await ev(`navigator.storage.getDirectory().then((r) => r.removeEntry("data", { recursive: true }).catch(() => {}))`);

// ---- Waxbill not running when the link opens ---------------------------------------
bridgeMode = "fail";
await visit(link("review"));
const folder = TABLE.slice(0, TABLE.lastIndexOf("/"));
check("not reachable: why, and which file to open", (await note()) === `Could not read the table from Waxbill: Waxbill may have closed, or the browser was not allowed to reach this computer. Open “bridge-table.csv”, from ${folder}.`, String(await note()));
check("  nothing loaded", await ev(`document.querySelector("#current-source").classList.contains("hidden")`));
await visit(link("review"), { lang: "zh" });
check("  in Chinese", (await note())?.startsWith("无法从 Waxbill 读取表格") && (await note())?.endsWith(`请打开“bridge-table.csv”，位于 ${folder}。`), String(await note()));
bridgeMode = "pass";

// ---- links that do not use the bridge ------------------------------------------------
seen.length = 0;
await visit(link("review", "https://example.com/abc/"));
check("a source that is not this computer is ignored", !seen.length && (await note()) === `Open “bridge-table.csv”, from ${folder}.`, String(await note()));
await visit(link("review", null, "C:\\Users\\me\\data\\tags_地青.csv"));
check("a Windows path: name and folder", (await note()) === "Open “tags_地青.csv”, from C:\\Users\\me\\data.", String(await note()));
await visit(link("review", null, "tags_地青.csv"));
check("a name alone (older Waxbill)", (await note()) === "Open “tags_地青.csv”.", String(await note()));

// ---- Species and Time links with a source ----------------------------------------------
await visit(link("species"));
await until(`document.querySelector("#mode-species.is-active")`, 10000);
check("a Species link opens the table in Species", (await mode()) === "species", String(await mode()));
check("  the address keeps the source", (await ev(`location.hash`)) === link("species"), await ev(`location.hash`));
await visit(link("time"));
await until(`document.querySelector("#current-source-name")?.textContent === "bridge-table.csv"`, 10000);
check("a Time link opens the table in Time", (await mode()) === "time" && await ev(`document.querySelector("#current-source-name").textContent`) === "bridge-table.csv", String(await mode()));

const errors = logs.filter((l) => !/favicon|8799/.test(l));
check("no console errors / exceptions", !errors.length, errors.slice(0, 5).join(" || "));
console.log(fails ? `${fails} failed` : "all passed");
await send("Page.close").catch(() => {}); ws.close(); process.exit(0);
