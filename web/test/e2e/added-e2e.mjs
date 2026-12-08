// Species: the new taglist (protection levels), the richness and protection
// Added deployment info and exclusions belong to the table they were added to.
// Added deployment info and exclusions belong to the table they were added to.
import WebSocket from "ws";
import { writeFileSync, mkdirSync } from "node:fs";
const [page, shots] = process.argv.slice(2);
if (shots) mkdirSync(shots, { recursive: true });
const here = (f) => new URL(f, import.meta.url).pathname;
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
// Hold only the file read. The real CSV parser, matching and commit run when released.
async function pendingImport(kind, filename) {
    await ev(`(async () => {
        const { importFile } = await import("./js/species-info.js");
        window.heldImports ??= {};
        const held = window.heldImports[${JSON.stringify(filename)}] = {};
        held.done = importFile(${JSON.stringify(kind)}, {
            name: ${JSON.stringify(filename)},
            arrayBuffer: () => new Promise((resolve, reject) => {
                held.finish = (csv) => csv === null ? reject(new Error("read failed")) : resolve(new TextEncoder().encode(csv).buffer);
            }),
        });
    })()`);
    return (csv) => ev(`(async () => {
        const held = window.heldImports[${JSON.stringify(filename)}];
        held.finish(${JSON.stringify(csv)});
        await held.done;
    })()`);
}
const tableNames = () => ev(`[...document.querySelectorAll("#species-table-wrap tbody tr")].map((r) => r.cells[0].textContent.trim())`);

await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(1500);
await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", "en")`);
await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(2500);
const { readFileSync } = await import("node:fs");
// Table A from OPFS through a stubbed picker, so Reload reads it again.
const openA = async () => {
  await ev(`(async () => { const root = await navigator.storage.getDirectory(); const h = await root.getFileHandle("tblA.csv", { create: true }); const w = await h.createWritable(); await w.write(${JSON.stringify(readFileSync(here("tblA.csv"), "utf8"))}); await w.close(); window.showOpenFilePicker = async () => [h]; })()`);
  await click("#header-upload"); await sleep(3000);
};
const info = (d) => ev(`import("./js/species-info.js").then((m) => m.deploymentInfo(${JSON.stringify(d)}))`);
const left = () => ev(`import("./js/species-info.js").then((m) => m.excludedSpecies().map((s) => s.species).join(","))`);
const rows = () => ev(`[...document.querySelectorAll("#species-table-wrap tbody tr")].map((r) => r.dataset.species).sort().join(",")`);
const name = () => ev(`document.getElementById("current-source-name")?.textContent`);
await openA();
await click("#mode-species"); await sleep(1500);
check("A is open", (await name()) === "tblA.csv", await name());
await importAs("#info-dep-import", here("depA.csv"));
await click('#species-table-wrap tr[data-species="Fox"] .species-exclude'); await sleep(1000);
check("A: D1 takes the imported place", (await info("D1")).latitude === 35, JSON.stringify(await info("D1")));
check("A: Fox left out", (await left()) === "Fox" && (await rows()) === "Hare", `${await left()} · ${await rows()}`);
await click("#header-reload"); await sleep(3000);
check("Reload keeps them", (await info("D1")).latitude === 35 && (await left()) === "Fox", `${JSON.stringify(await info("D1"))} · ${await left()}`);
const depCsv = readFileSync(here("depA.csv"), "utf8");
const fromA = await pendingImport("deployments", "from-A.csv");
const unreadableA = await pendingImport("species", "unreadable-A.csv");
await setFile("#csv-upload", here("tblB.csv")); await sleep(3000);
check("B is open", (await name()) === "tblB.csv", await name());
check("B: its own D1", (await info("D1")).latitude === 40 && (await info("D1")).camera_days === 50, JSON.stringify(await info("D1")));
check("B: nothing left out, Fox counts", (await left()) === "" && (await rows()) === "Fox,Hare" && !(await ev(`!document.getElementById("species-excluded").hidden`)), `${await left()} · ${await rows()}`);
check("B: the card says nothing was added", await ev(`document.getElementById("info-dep-clear").hidden && document.getElementById("info-tax-clear").hidden`));
await fromA(depCsv);
check("A's late coordinates and effort cannot overwrite B's D1", (await info("D1")).latitude === 40 && (await info("D1")).camera_days === 50);
await importAs("#info-dep-import", here("depA.csv"));
const bResult = await text("#info-result");
await unreadableA(null);
check("A's late read error preserves B's import message", bResult.includes("depA.csv") && (await text("#info-result")) === bResult);
const beforeClear = await pendingImport("deployments", "before-clear.csv");
await click("#info-dep-clear");
await beforeClear(depCsv);
check("clear cancels an unfinished deployment import", (await info("D1")).latitude === 40 && (await text("#info-result")) === "");
await openA();
check("A opened again starts afresh", (await info("D1")).latitude === 30 && (await left()) === "", `${JSON.stringify(await info("D1"))} · ${await left()}`);
// A table that fails to open leaves what was added to the open one.
await importAs("#info-dep-import", here("depA.csv"));
await setFile("#csv-upload", here("nonsense.csv")); await sleep(2500);
check("a failed open keeps A's added info", (await name()) === "tblA.csv" && (await info("D1")).latitude === 35, `${await name()} · ${JSON.stringify(await info("D1"))}`);
const beforeMediaOpen = await pendingImport("species", "before-media.csv");
await ev(`import("./js/modes.js").then(m => m.setMode("review"))`);
// The source name updates before parsing. Wait for the Media render itself.
await ev(`window.mediaRendered = new Promise(resolve => {
    const observer = new MutationObserver(() => { observer.disconnect(); resolve(); });
    observer.observe(document.querySelector("#review-summary"), {childList: true});
}); void 0`);
await setFile("#csv-upload", here("tblB.csv"));
await ev(`window.mediaRendered`);
const priorMessage = await text("#info-result");
await beforeMediaOpen(null);
check("opening B in Media invalidates A's pending import", (await name()) === "tblB.csv" && (await text("#info-result")) === priorMessage);
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
ws.close(); await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`);
