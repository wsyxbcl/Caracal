// node sheet-test.mjs: what readSheet gives for real files, and that it unpacks only what it reads.
import { readFileSync } from "node:fs";
const here = (f) => new URL(f, import.meta.url).pathname;
let inflations = 0;
const Real = globalThis.DecompressionStream;
globalThis.DecompressionStream = class extends Real { constructor(f) { super(f); inflations++; } };
const { readSheet } = await import("../../js/sheet.js");
const { buildTrapInfoWorkbookBytes } = await import("../../trap_info_export.js");
let failed = 0;
const check = (name, ok, info = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${info ? "  — " + info : ""}`); };
const read = (path, type = "") => readSheet(new Blob([readFileSync(path)], { type }));

let rows = await read(process.env.CARACAL_TEST_TRAP_INFO);
check("AS: Chinese header row, then English", rows[0][0] === "相机位点名称" && rows[1][0] === "deploymentName" && rows[1][5] === "cameraWorkingDays", rows.slice(0, 2).map((r) => r.slice(0, 6).join("|")).join(" / "));
const a288 = rows.find((r) => r[0] === "A288");
check("AS: A288: coordinates, days, dates", a288 && a288[2] === "32.67492565" && a288[5] === "74" && a288[6] === "2025-01-20" && a288[7] === "2025-04-04", JSON.stringify(a288?.slice(0, 8)));
check("AS: every deployment row", rows.length - 2 === 75, String(rows.length - 2));
const was = inflations;
await read(process.env.CARACAL_TEST_TRAP_INFO);
check("AS: five entries inflated, of 17 in the zip", inflations - was === 5, String(inflations - was));
rows = await read(process.env.CARACAL_TEST_TRAP_INFO_2);
const r2116 = rows.find((r) => r[0] === "2116");
check("昂赛: a date cell reads as a date", r2116 && r2116[6] === "2026-08-20" && r2116[7] === "2027-01-02", JSON.stringify(r2116?.slice(0, 8)));

// A 15 MB second sheet is never unpacked.
let before = inflations; let t0 = performance.now();
const big = await read(here("big-extra-sheet.xlsx"));
check("extra sheet: the first sheet's rows", big.length === 77 && big.find((r) => r[0] === "A288")?.[5] === "74", String(big.length));
check("extra sheet: not inflated", inflations - before === 5, `${inflations - before} inflations, ${Math.round(performance.now() - t0)} ms`);

// Our own trap_info export reads back.
const bytes = buildTrapInfoWorkbookBytes([{ deployment: "D1", first_seen: "2024-01-01 10:00:00", last_seen: "2024-02-01 09:00:00", latitude: 30.5, longitude: 90.25, camera_days: 31 }]);
rows = await readSheet(new Blob([bytes]));
const d1 = rows.find((r) => r[0] === "D1");
check("own export: header and D1", rows.some((r) => r.includes("deploymentName")) && d1 && d1.includes("30.5") && d1.includes("90.25") && d1.includes("31"), JSON.stringify(d1));

// CSV: BOM, quotes, a line break inside a cell; not UTF-8 is refused.
rows = await read(here("quoted.csv"), "text/csv");
check("CSV: BOM dropped, quoted cell kept whole", rows[0][0] === "deployment" && rows[1][1] === 'a, "quoted"\nline', JSON.stringify(rows));
let code = null;
try { await read(here("gbk.csv"), "text/csv"); } catch (e) { code = e.code; }
check("CSV: GBK is refused as not UTF-8", code === "not_utf8", String(code));
console.log(failed ? `${failed} FAILED` : "all passed");
