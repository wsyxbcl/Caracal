import { readSheet, parseCsv } from "../../js/sheet.js";
import { matchDeployments, matchTaxonomy } from "../../js/side-tables.js";
import { readFileSync } from "node:fs";
const read = async (path) => { const b = readFileSync(path); return readSheet({ arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }); };
let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };

// The AS tags table's deployments (folder names) against its trap_info.
const tags = parseCsv(readFileSync(process.env.CARACAL_TEST_AS_TAGS, "utf8").replace(/^﻿/, ""));
const deps = [...new Set(tags.slice(1).map((r) => r[0].replaceAll("\\", "/").split("/").at(-2)))];
const ti = matchDeployments(await read(process.env.CARACAL_TEST_TRAP_INFO), deps);
check("trap_info: header row is the English one", ti.key === "deploymentName", ti.key);
check("trap_info: most deployments matched", ti.entries.size >= deps.length * 0.8, `${ti.entries.size} of ${deps.length} deployments, ${ti.matched} of ${ti.rows} rows; unmatched ${ti.unmatched.slice(0, 5)}`);
const a288 = ti.entries.get(deps.find((d) => d.startsWith("a288")));
check("A288 → a288_…: coordinates and days", a288 && a288.latitude === 32.67492565 && a288.camera_days === 74, JSON.stringify(a288));
const species = [...new Set(tags.slice(1).map((r) => r[6]).filter(Boolean))];
const tx = matchTaxonomy(await read(process.env.CARACAL_TEST_TAGLIST_OLD), species);
check("taglist: keyed on tagCN", tx.key === "tagCN", tx.key);
check("taglist: every species found", tx.matched === species.length, `${tx.matched} of ${species.length}; missing ${species.filter((s) => !tx.entries.has(s))}`);
const sheep = tx.entries.get("Blue sheep 岩羊");
check("岩羊: classCN not class", sheep.classCN === "哺乳纲" && sheep.scientificName === "Pseudois nayaur", JSON.stringify(sheep));
check("Blank: rank null", tx.entries.get("Blank 无动物").rank === "null");

// Camtrap DP deployments.csv: deploymentID, days from start/end.
const dp = parseCsv(`deploymentID,locationID,locationName,latitude,longitude,deploymentStart,deploymentEnd
a223_as202411-202503,L1,A223,32.65,95.78,2024-11-01T10:00:00+08:00,2025-01-01T10:00:00+08:00
zz_other,L9,Z,1,1,2024-11-01,2024-11-02
`);
const m = matchDeployments(dp, deps);
check("Camtrap DP: deploymentID, days from start/end", m.key === "deploymentID" && m.entries.get("a223_as202411-202503").camera_days === 61, JSON.stringify([m.key, m.entries.get("a223_as202411-202503")]));
check("Camtrap DP: the other row is reported", m.unmatched.join() === "zz_other");
check("no header: said so", matchDeployments(parseCsv("a,b\n1,2\n"), deps).error === "no_header");
check("nothing matches: said so", matchDeployments(parseCsv("deploymentName,latitude\nnope,1\n"), deps).error === "no_match");
console.log(fails ? `${fails} failed` : "all passed");
