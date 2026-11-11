// node static-check.mjs <web dir>: named imports exist, i18n keys exist (en and zh), getElementById ids exist.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
const web = process.argv[2];
let bad = 0;
const fail = (m) => { bad++; console.log("FAIL", m); };
const files = [...readdirSync(join(web, "js")).filter((f) => f.endsWith(".js")).map((f) => join(web, "js", f)), join(web, "trap_info_export.js")];
const exportsOf = (file) => {
  const src = readFileSync(file, "utf8");
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) for (const n of m[1].split(",")) { const s = n.trim().split(/\s+as\s+/).pop(); if (s) names.add(s); }
  if (/export\s+default/.test(src)) names.add("default");
  return names;
};
for (const file of files) {
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(/import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*"([^"]+)"/g)) {
    const target = resolve(dirname(file), m[3]);
    if (m[3].includes("/pkg")) continue;
    if (!existsSync(target)) { fail(`${file}: missing module ${m[3]}`); continue; }
    const ex = exportsOf(target);
    for (const n of (m[2] || "").split(",").map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) if (!ex.has(n)) fail(`${file}: ${n} not exported by ${m[3]}`);
  }
}
// i18n
const i18nSrc = readFileSync(join(web, "js/i18n.js"), "utf8");
const start = i18nSrc.indexOf("const I18N = {") + "const I18N = ".length;
const end = i18nSrc.indexOf("\n};", start) + 2;
const I = new Function(`return (${i18nSrc.slice(start, end)});`)();
for (const file of files) {
  const src = readFileSync(file, "utf8");
  for (const m of src.matchAll(/\bt\(\s*"([\w]+)"\s*,\s*"([\w]+)"(?!\s*\+)/g)) for (const lang of ["en", "zh"]) if (I[lang]?.[m[1]]?.[m[2]] == null) fail(`${file}: ${lang}.${m[1]}.${m[2]} missing`);
  for (const m of src.matchAll(/\bt\(\s*"([\w]+)"\s*,\s*`([\w]+)_\$\{/g)) for (const lang of ["en", "zh"]) if (!Object.keys(I[lang]?.[m[1]] || {}).some((k) => k.startsWith(m[2] + "_"))) fail(`${file}: ${lang}.${m[1]}.${m[2]}_* missing`);
}
// ids
const html = readFileSync(join(web, "index.html"), "utf8");
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
for (const file of files) {
  const src = readFileSync(file, "utf8");
  const made = new Set([...src.matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]));
  for (const m of src.matchAll(/getElementById\(\s*"([\w-]+)"\s*\)/g)) if (!ids.has(m[1]) && !made.has(m[1])) fail(`${file}: #${m[1]} not in index.html`);
}
console.log(bad ? `${bad} problems` : "static ok");
