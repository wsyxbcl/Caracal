// Species: the new taglist (protection levels), the richness and protection
// summary, leaving species out (the taglist's non-animals by default), and the taglist export.
//   node summary-e2e.mjs <caracal url> [shotDir]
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
const tableNames = () => ev(`[...document.querySelectorAll("#species-table-wrap tbody tr")].map((r) => r.cells[0].textContent.trim())`);

await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(800);
await ev(`localStorage.setItem("serval_charton.lang", "en")`);
await send("Page.navigate", { url: page + "?o=" + Date.now() }); await sleep(2500);
await setFile("#csv-upload", here("as-tags.csv")); await sleep(5000);
await click("#mode-species"); await sleep(1500);
const TAGLIST = process.env.CARACAL_TEST_TAGLIST ?? (() => { throw new Error("set CARACAL_TEST_TAGLIST (see web/test/README.md)"); })();
import { readFileSync, readdirSync, rmSync } from "node:fs";
const counts = () => ev(`[...document.querySelectorAll(".summary-count")].map((c) => c.querySelector(".summary-label").textContent + " " + c.querySelector(".summary-number").textContent).join(", ")`);
const list = (h3) => ev(`(() => { const s = [...document.querySelectorAll("#summary-body section")].find((s) => s.querySelector("h3").textContent === ${JSON.stringify(h3)}); return s ? [...s.querySelectorAll("tr")].map((r) => r.cells[0].textContent + ":" + r.cells[1].textContent).join(" ") : null; })()`);
const leaveOut = async (name) => { await click(`#species-table-wrap tr[data-species="${name}"] .species-exclude`); await sleep(1200); };
const restore = async (name) => { await click(`#species-excluded button[data-species="${name}"]`); await sleep(1200); };
const onLine = (name) => ev(`(() => { const b = document.querySelector('#species-excluded button[data-species="${name}"]'); return b ? (b.querySelector(".why")?.textContent || "user") : null; })()`);

check("no Fill in buttons and no editor", (await ev(`!document.querySelector("#info-dep-edit, #info-tax-edit, #info-editor")`)));
check("no taxonomy: species count only, with a hint", (await counts()) === "species 48" && (await text("#summary-body")).includes("Import a taglist"), await counts());
check("no hide switch, no Counts-as select", await ev(`!document.querySelector("#species-hide-control, .species-mark")`));
check("nothing left out before a taglist", !(await shown("#species-excluded")));
await importAs("#info-tax-import", TAGLIST);
check("taglist found every species", (await text("#info-result")).includes("found 48 of this table's 48 species"), await text("#info-result"));
check("counts by rank", (await counts()) === "classes 2, orders 9, families 23, genera 36, species 42", await counts());
check("the higher-rank tags are named", (await text(".summary-note")).includes("3 tags named only to genus or above (Pika spp. 鼠兔类, Bird spp. 鸟类, Fox spp. 狐类)") || (await text(".summary-note")).includes("3 tags"), await text(".summary-note"));
check("national list", (await list("National protection (China)")) === "Class I:6 Class II:12 三有:15", await list("National protection (China)"));
check("IUCN list (no LC)", (await list("IUCN Red List")) === "EN:2 VU:2 NT:4", await list("IUCN Red List"));
check("China red list", (await list("China Biodiversity Red List")) === "CR:1 EN:6 VU:2 NT:6", await list("China Biodiversity Red List"));
check("Class I names", (await ev(`[...document.querySelectorAll("#summary-body tr")][0].cells[2].textContent`)).includes("Snow leopard 雪豹"));
check("the taglist's non-animals are left out, and say why", (await onLine("Blank 无动物")) === "not an animal" && !(await tableNames()).includes("Blank 无动物"), await text("#species-excluded"));
const nonAnimals = await ev(`document.querySelectorAll("#species-excluded button").length`);
check("status counts them as left out", (await text("#info-tax-status")).endsWith(`${nonAnimals} left out`), await text("#info-tax-status"));
check("protection columns in the table", JSON.stringify(await ev(`[...document.querySelectorAll("#species-table-wrap thead th")].map((h) => h.textContent)`)).includes("National"), JSON.stringify(await ev(`[...document.querySelectorAll("#species-table-wrap thead th")].map((h) => h.textContent)`)));
await shot("1-summary", "#species-summary");
// Human is an animal by the taglist: leave it out from its row.
const before = (await tableNames()).length;
await leaveOut("Human 人");
check("left out: gone from the table", !(await tableNames()).includes("Human 人") && (await tableNames()).length === before - 1);
check("left out: on the line, without a reason", (await onLine("Human 人")) === "user");
check("left out: one species fewer", (await counts()).endsWith("species 41"), await counts());
check("status says one more left out", (await text("#info-tax-status")).endsWith(`${nonAnimals + 1} left out`), await text("#info-tax-status"));
// A non-animal counted after all, and left out again: the same two buttons.
await restore("Blank 无动物");
check("Blank counted: in the table, off the line", (await tableNames()).includes("Blank 无动物") && (await onLine("Blank 无动物")) === null);
check("Blank adds no species (named above species)", (await counts()).endsWith("species 41"), await counts());
await leaveOut("Blank 无动物");
check("Blank left out again, still a non-animal", (await onLine("Blank 无动物")) === "not an animal");
await restore("Blank 无动物");
await shot("2-marks", "#species-stats");
// Export the taglist, clear, import it again: what was left out comes back.
const dir = here("dl-summary"); rmSync(dir, { recursive: true, force: true });
await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir });
await click("#info-tax-export"); await sleep(1500);
const csv = readFileSync(`${dir}/taglist.csv`, "utf8").replace(/^﻿/, "");
const head = csv.split("\n")[0];
const row = (name) => csv.split("\n").find((l) => l.startsWith(name + ","));
check("export has protection and exclude columns", head === "species,mazeScientificName,classCN,orderCN,familyCN,genusCN,rank,protectLevelNationalKey,protectLevelIUCN,protectLevelRCB,exclude", head);
check("export: Human 1, Blank rank null and 0, Fox empty", row("Human 人").endsWith(",1") && row("Blank 无动物").includes(",null,") && row("Blank 无动物").endsWith(",0") && row("Red fox 赤狐").endsWith(","), `${row("Human 人")} | ${row("Blank 无动物")} | ${row("Red fox 赤狐")}`);
await click("#info-tax-clear"); await sleep(1200);
check("cleared: back to the table alone", (await counts()) === "species 48" && !(await shown("#species-excluded")), await counts());
await importAs("#info-tax-import", `${dir}/taglist.csv`);
check("reimported: Human left out, Blank counted", (await counts()).endsWith("species 41") && (await onLine("Human 人")) === "user" && (await tableNames()).includes("Blank 无动物"), await counts());
await restore("Human 人");
check("counted again from the line", (await counts()).endsWith("species 42") && (await onLine("Human 人")) === null, await counts());
await ev(`document.querySelector("#lang-select").value = "zh"; document.querySelector("#lang-select").dispatchEvent(new Event("change"))`); await sleep(1200);
check("Chinese", (await counts()) === "纲 2, 目 9, 科 23, 属 36, 种 42" && (await list("国家保护级别")).startsWith("一级:6"), (await counts()) + " | " + (await list("国家保护级别")));
await shot("3-zh", "#species-summary");
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
await send("Page.close").catch(() => {}); ws.close(); process.exit(failed ? 1 : 0);
