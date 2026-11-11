// node side-tables-test.mjs: which column an imported sheet is matched by.
import { readFileSync } from "node:fs";
const { matchDeployments, matchTaxonomy } = await import("../../js/side-tables.js");
const { readSheet } = await import("../../js/sheet.js");
let failed = 0;
const check = (name, ok, info = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${info ? "  — " + info : ""}`); };
const csv = (text) => text.trim().split("\n").map((l) => l.split(","));

// The review's case: deployments named 1 and 2, latitudes 2 and 1.
let r = matchDeployments(csv("latitude,deployment,longitude,camera_days\n2,1,100,10\n1,2,110,20"), ["1", "2"]);
check("keyed by the deployment column, not latitude", r.key === "deployment", r.key);
check("deployment 1 gets its own row", r.entries.get("1")?.longitude === 100 && r.entries.get("2")?.longitude === 110, JSON.stringify([...r.entries]));
// No column says it names deployments: an error, not a guess.
r = matchDeployments(csv("site,latitude,longitude\nD1,30,90"), ["D1"]);
check("no deployment column: asked for one", r.error === "no_key", JSON.stringify(r));
// A named column that names none of the table's deployments.
r = matchDeployments(csv("deploymentID,latitude\nX9,30"), ["D1"]);
check("named but matching nothing: no match", r.error === "no_match", JSON.stringify(r));
// Camtrap DP: deploymentID and locationName; the one that names the table's deployments wins.
r = matchDeployments(csv("deploymentID,locationName,latitude,longitude\ndep-1,D1,30,90\ndep-2,D2,31,91"), ["D1", "D2"]);
check("Camtrap DP: locationName when it names them", r.key === "locationName" && r.entries.get("D2")?.latitude === 31, r.key);
// A tie goes to the earlier name in the list.
r = matchDeployments(csv("locationName,deploymentName,latitude\nD1,D1,30"), ["D1"]);
check("tie: deploymentName before locationName", r.key === "deploymentName", r.key);
// Real trap_info sheets: a Chinese header row, then the English one.
for (const f of [process.env.CARACAL_TEST_TRAP_INFO, process.env.CARACAL_TEST_TRAP_INFO_2]) {
  const rows = await readSheet(new Blob([readFileSync(f)]));
  const names = rows.slice(2).map((row) => String(row[0]).trim()).filter(Boolean);
  r = matchDeployments(rows, names);
  check(`${f.split("/").pop()}: by deploymentName`, r.key === "deploymentName" && r.matched === names.length, `${r.key} ${r.matched}/${names.length}`);
}
// The maze taglist: tagCN names "Alpine accentor 领岩鹨"; tag only "Alpine accentor".
const taglist = await readSheet(new Blob([readFileSync(process.env.CARACAL_TEST_TAGLIST)], { type: "text/csv" }));
r = matchTaxonomy(taglist, ["Alpine accentor 领岩鹨", "Red fox 赤狐"]);
check("taglist: by tagCN", r.key === "tagCN" && r.matched === 2, `${r.key} ${r.matched}`);
r = matchTaxonomy(taglist, ["Alpine accentor", "Red fox"]);
check("taglist: by tag when the table uses it", r.key === "tag" && r.matched === 2, `${r.key} ${r.matched}`);
r = matchTaxonomy(csv("name,classCN,rank\nFox,哺乳纲,species"), ["Fox"]);
check("no species column: asked for one", r.error === "no_key", JSON.stringify(r));
console.log(failed ? `${failed} FAILED` : "all passed");
