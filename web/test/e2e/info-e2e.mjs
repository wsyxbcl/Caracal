// Deployments and taxonomy on the Species page: import a trap_info and a
// taglist, mark a species as not an animal, export, and what the map says.
//   node info-e2e.mjs <caracal url> [shotDir]
import WebSocket from "ws";
import { writeFileSync, mkdirSync } from "node:fs";
const [page, shots] = process.argv.slice(2);
if (shots) mkdirSync(shots, { recursive: true });
const here = (f) => new URL(f, import.meta.url).pathname;
const TRAP_INFO = process.env.CARACAL_TEST_TRAP_INFO ?? (() => { throw new Error("set CARACAL_TEST_TRAP_INFO (see web/test/README.md)"); })();
const TAGLIST = process.env.CARACAL_TEST_TAGLIST_OLD ?? (() => { throw new Error("set CARACAL_TEST_TAGLIST_OLD (see web/test/README.md)"); })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } if (d.method === "Runtime.exceptionThrown") errs.push(d.params.exceptionDetails.exception?.description?.split("\n")[0]); if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errs.push(d.params.args.map((a) => a.value ?? a.description).join(" ")); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || JSON.stringify(r.result.exceptionDetails)); return r.result?.result?.value; };
await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
const W = Number(process.env.W || 1440);
await send("Emulation.setDeviceMetricsOverride", { width: W, height: 1000, deviceScaleFactor: 1, mobile: W < 600 });
let failed = 0;
const check = (name, ok, info = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${info ? "  — " + info : ""}`); };
const shot = async (name, sel) => {
    if (!shots) return; await sleep(400);
    let clip;
    if (sel) { const r = await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [b.x, b.y + scrollY, b.width, b.height]; })()`); clip = { x: r[0], y: r[1], width: r[2], height: r[3], scale: 1 }; }
    const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, ...(clip ? { clip } : {}) });
    writeFileSync(`${shots}/${name}.png`, Buffer.from(r.result.data, "base64"));
};
const setFile = async (sel, file) => {
    const doc = await send("DOM.getDocument");
    const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: sel });
    await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [file] });
};
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent.trim()`);
const shown = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0; })()`);
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const importAs = async (button, file) => { await click(button); await setFile("#info-file", file); await sleep(1500); };
const tableNames = () => ev(`[...document.querySelectorAll("#species-table-wrap tbody tr")].map((r) => r.cells[0].textContent.trim())`);

await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(800);
await ev(`localStorage.setItem("serval_charton.lang", "en")`);
await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(2500);
await setFile("#csv-upload", here("as-tags.csv")); await sleep(5000);
await click("#mode-species"); await sleep(1500);

// ---- the table alone ---------------------------------------------------------
check("the card is first on the Species page", await ev(`document.querySelector("#section-species > .panel") === document.querySelector("#species-info")`));
// 59 deployments have a species; one has GPS in its files.
check("deployments, from the path", (await text("#info-dep-status")) === "59 deployments · 1 with coordinates · 0 with camera working days", await text("#info-dep-status"));
check("species, none with taxonomy", (await text("#info-tax-status")) === "48 species · 0 with taxonomy", await text("#info-tax-status"));
check("deployment chips, from the path too", (await ev(`document.querySelectorAll("#species-deployments .chip").length`)) === 59, String(await ev(`document.querySelectorAll("#species-deployments .chip").length`)));
check("no taxon filters yet", !(await shown("#species-taxon")));
check("no event_id: no map, a note why", !(await shown("#species-map")) && (await text("#species-map-note")).includes("event_id"), await text("#species-map-note"));
check("nothing to clear", !(await shown("#info-dep-clear")) && !(await shown("#info-tax-clear")));
await shot("1-table-alone");

// ---- trap_info ----------------------------------------------------------------
await importAs("#info-dep-import", TRAP_INFO);
check("trap_info: what matched and what didn't", (await text("#info-result"))?.startsWith("“AS_202411-202503_trap_info.xlsx”, by its “deploymentName” column: 55 of 75 rows matched 55 deployments in this table. Not in this table: A217, A223, AS01, AS08, AS12-2 and 15 more."), await text("#info-result"));
check("  status counts them", (await text("#info-dep-status")) === "59 deployments · 48 with coordinates · 55 with camera working days", await text("#info-dep-status"));
const depStatus = await text("#info-dep-status");
check("  clear is offered", await shown("#info-dep-clear"));

// ---- taglist --------------------------------------------------------------------
await importAs("#info-tax-import", TAGLIST);
check("taglist: every species found", (await text("#info-result")) === "“maze_taglist_20260702.csv”, by its “tagCN” column: found 48 of this table's 48 species.", await text("#info-result"));
check("  status", /^48 species · \d+ with taxonomy · [1-9]\d* left out$/.test(await text("#info-tax-status")), await text("#info-tax-status"));
check("  taxon filters appear", await shown("#species-taxon"));
check("  non-animals hidden from the table", !(await tableNames()).includes("Blank 无动物"), (await tableNames()).slice(0, 4).join(" | "));
check("  scientific names in the table", await ev(`[...document.querySelectorAll("#species-table-wrap tbody tr")].some((r) => r.textContent.includes("Panthera uncia"))`));
await shot("2-imported");

// ---- the map with a species ------------------------------------------------------
await ev(`[...document.querySelectorAll("#species-table-wrap tbody tr")].find((r) => r.cells[0].textContent.includes("Snow leopard")).click()`); await sleep(1200);
await shot("3-map", "#species-map-section");

// ---- leave a species out, from the species table ----------------------------------------
await ev(`document.querySelector('#species-table-wrap tr[data-species="Domestic yak 家牦牛"] .species-exclude').click()`); await sleep(1200);
check("the yak left out", (await text("#info-tax-status")).includes("4 left out"), await text("#info-tax-status"));

// ---- export ---------------------------------------------------------------------------------
await ev(`(() => { window.__blobs = []; const make = URL.createObjectURL; URL.createObjectURL = (b) => { window.__blobs.push(b); return make(b); }; HTMLAnchorElement.prototype.click = function () {}; })()`);
await click("#info-dep-export"); await sleep(300);
const xlsx = await ev(`(async () => { const { readSheet } = await import("./js/sheet.js"); const rows = await readSheet(window.__blobs.at(-1)); return { header: rows[1].slice(0, 6), a288: rows.find((r) => r[0].startsWith("a288")), n: rows.length }; })()`);
check("trap_info export: a row per deployment", xlsx.n === 61, String(xlsx.n));
check("  imported values", xlsx.a288 && xlsx.a288[2] === "32.67492565" && xlsx.a288[5] === "74", JSON.stringify(xlsx.a288?.slice(0, 8)));
await click("#mode-time"); await sleep(1500);
await click("#export-inventory-xlsx"); await sleep(300);
const timeXlsx = await ev(`(async () => { const { readSheet } = await import("./js/sheet.js"); const rows = await readSheet(window.__blobs.at(-1)); return rows.find((r) => r[0].startsWith("a288")); })()`);
check("Time's trap_info export: the same values", timeXlsx && timeXlsx[2] === "32.67492565" && timeXlsx[5] === "74", JSON.stringify(timeXlsx?.slice(0, 8)));
await click("#mode-species"); await sleep(1500);
await click("#info-tax-export"); await sleep(300);
// text() drops a BOM; the bytes keep it, for Excel.
const taglistBom = await ev(`window.__blobs.at(-1).arrayBuffer().then((b) => [...new Uint8Array(b).slice(0, 3)].join())`);
const taglist = await ev(`window.__blobs.at(-1).text()`);
check("taglist export: a BOM for Excel", taglistBom === "239,187,191", taglistBom);
check("taglist export: header, and the yak left out", taglist.startsWith("species,mazeScientificName,classCN,orderCN,familyCN,genusCN,rank,protectLevelNationalKey,protectLevelIUCN,protectLevelRCB,exclude\n") && taglist.includes("Domestic yak 家牦牛,Bos grunniens,哺乳纲,偶蹄目,牛科,牛属,species,,,,1\n"), taglist.split("\n").find((l) => l.startsWith("Domestic yak")));
await ev(`(async () => { const { readSheet } = await import("./js/sheet.js"); })()`);

// ---- errors ---------------------------------------------------------------------------------------
await importAs("#info-tax-import", TRAP_INFO);
check("a trap_info as a taglist: said so", (await text("#info-result"))?.startsWith("“AS_202411-202503_trap_info.xlsx” has no header row with a species column"), await text("#info-result"));
check("  in the error colour", await ev(`document.querySelector("#info-result").classList.contains("is-error")`));

// ---- Chinese ---------------------------------------------------------------------------------------
await ev(`(() => { const s = document.querySelector("#lang-select"); s.value = "zh"; s.dispatchEvent(new Event("change")); })()`); await sleep(800);
check("中文: title", (await text("#info-title")) === "位点与物种信息");
check("  status", (await text("#info-dep-status"))?.startsWith("59 个位点 · "), await text("#info-dep-status"));
check("  the error, re-said", (await text("#info-result"))?.startsWith("“AS_202411-202503_trap_info.xlsx”中没有找到表头"), await text("#info-result"));
check("  map note", (await text("#species-map-note")).includes("event_id"), await text("#species-map-note"));
await shot("5-zh", "#species-info");

// ---- Reload keeps it; the table opened anew starts afresh ------------------------------------------------
await click("#info-dep-clear"); await sleep(500);
check("clear: no coordinates added", (await text("#info-dep-status"))?.includes("· 0 个有坐标") || (await text("#info-dep-status"))?.includes("· 0 个有相机工作日"), await text("#info-dep-status"));
// An uploaded table has no handle: Reload asks for the file again (the
// chooser itself is stubbed; headless it would block the page).
await ev(`document.getElementById("csv-upload").click = () => {}`);
await click("#header-reload"); await sleep(300);
await setFile("#csv-upload", here("as-tags.csv")); await sleep(5000);
await click("#mode-species"); await sleep(1200);
check("Reload keeps the taxonomy", /有分类/.test(await text("#info-tax-status")) && !(await text("#info-tax-status")).includes("· 0 个有分类"), await text("#info-tax-status"));
check("  and its filters", await shown("#species-taxon"));
await setFile("#csv-upload", here("as-tags.csv")); await sleep(5000);
check("opened anew, it starts without", (await text("#info-tax-status")).includes("· 0 个有分类") && !(await shown("#species-taxon")), await text("#info-tax-status"));

check("no console errors / exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} failed` : "all passed");
ws.close(); await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`);
process.exit(failed ? 1 : 0);
