#!/usr/bin/env node
// Every check of the Caracal page, from one command:
//
//   node web/test/run.mjs                 everything
//   node web/test/run.mjs opener media    only these (names as --list prints them)
//   node web/test/run.mjs --list          what there is, and what each needs
//   node web/test/run.mjs --no-native     skip cargo test
//   node web/test/run.mjs --base URL      against a page served elsewhere
//
// The run owns what it needs: it serves `web/` on a port of its own, starts a
// headless Chromium, builds and starts the stand-in for Waxbill's local
// source, and stops all three when it ends. What it cannot own is the data:
// most suites read tables and media that are not in the repository. Their
// paths come from `local.json` (see `local.example.json`); a suite whose paths
// are missing is reported as skipped, never as passed.
//
// Each suite prints `ok` or `FAIL` lines. A suite passes when it prints no
// FAIL, ends without an error, and prints as many `ok` lines as `expect`
// says: the count from its last run before it was brought into the repository
// (README.md), so a check that silently stops running is noticed.

import { spawn, spawnSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, "..");
const REPO = resolve(WEB, "..");
const E2E = join(HERE, "e2e");
const UNIT = join(HERE, "unit");
const OUT = join(HERE, "out");
// The suites reach the browser here, and the stand-in listens where Waxbill does.
const CDP_PORT = 9223;
const BRIDGE_PORT = 8799;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const only = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--base");

const config = existsSync(join(HERE, "local.json")) ? JSON.parse(readFileSync(join(HERE, "local.json"), "utf8")) : {};
const have = (key) => Boolean(config[key]) && existsSync(config[key]);
const e2e = (file) => join(E2E, file);

// name, file, what it needs, its arguments, and how many `ok` lines it printed
// when last run (null: never recorded; copy-folder's is from 2026-11-11). `needs` names keys of local.json,
// plus "bridge" (the stand-in, which needs `waxbillSrc`, `table` and `media`)
// and "net" (map tiles from the internet).
// The page's address, with and without its last slash: each suite gets the
// form it was always run with (some append "/?…" themselves).
const P = () => state.page;
const Q = () => state.page.replace(/\/$/, "");
const B = () => state.bridge;
const SUITES = [
    ["quality", "quality-e2e.mjs", [], () => [P()], 14],
    ["opener", "opener-e2e.mjs", ["bridge-table.csv"], () => [P()], 32],
    ["fail", "fail-e2e.mjs", ["bridge-table.csv"], () => [P()], 19],
    ["link", "link-e2e.mjs", [], () => [Q(), e2e("taxon.csv")], 14],
    ["link-prompt", "link-prompt-e2e.mjs", ["bridge", "as-tags.csv"], () => [P(), B()], 5],
    ["species-chip", "species-chip-e2e.mjs", [], () => [Q(), e2e("taxon.csv"), "taxon"], 5],
    ["species-reopen", "species-reopen-e2e.mjs", ["as-tags.csv"], () => [P()], 4],
    ["summary", "summary-e2e.mjs", ["as-tags.csv", "taglist"], () => [P()], 28],
    ["activity", "activity-e2e.mjs", ["as-tags.csv", "events.csv", "taglist"], () => [P()], 18],
    ["info", "info-e2e.mjs", ["as-tags.csv", "taglistOld", "trapInfo"], () => [P()], 32],
    ["added", "added-e2e.mjs", [], () => [P()], 15],
    ["card", "card-e2e.mjs", ["as-tags.csv", "events.csv"], () => [P()], 8],
    ["empty", "empty-e2e.mjs", ["events.csv"], () => [P()], 8],
    // On the live site 天地图 answers, so the three checks of falling back from it do not run.
    ["map", "map-e2e.mjs", ["events.csv", "net"], () => [P()], () => (P().startsWith("https://caracal.hinature.cn") ? 15 : 18)],
    ["facet", "facet-e2e.mjs", ["events.csv"], () => [P(), e2e("events.csv")], 8],
    ["subset", "subset-e2e.mjs", ["media"], () => [Q(), e2e("subset.csv")], 2],
    ["level", "level-e2e.mjs", ["table", "media"], () => [Q(), config.table], 5],
    ["review", "review-e2e.mjs", ["table", "media"], () => [Q(), config.table, join(OUT, "review")], 31],
    ["media", "media-e2e.mjs", ["table", "media"], () => [Q(), config.table, join(OUT, "media")], 40],
    // These two read the folder `media` leaves in the browser's private storage: keep them after it.
    ["recall", "recall-e2e.mjs", ["table", "media"], () => [Q(), config.table], 24],
    ["copy-folder", "copy-folder-e2e.mjs", ["table", "media"], () => [Q(), config.table], 4],
    ["media-fail", "media-fail-e2e.mjs", ["bridge-table.csv"], () => [P()], 10],
    ["bridge", "bridge-e2e.mjs", ["bridge"], () => [P(), B()], 35],
    ["copy", "copy-e2e.mjs", ["bridge"], () => [P(), B()], 24],
    ["highlight", "highlight-e2e.mjs", ["bridge"], () => [P(), B()], 11],
    ["mfilter", "mfilter-e2e.mjs", ["bridge"], () => [P(), B()], 13],
    ["nav", "nav-e2e.mjs", ["bridge"], () => [P(), B()], 17],
    ["writeback-ui", "writeback-e2e.mjs", [], () => [P()], 24],
    ["save", "save-e2e.mjs", ["bridge"], () => [P(), B(), join(OUT, "save")], 11],
    ["select", "select-e2e.mjs", ["bridge"], () => [P(), B()], 10],
    ["viewer-perf", "viewer-perf.mjs", [], () => [P()], 1],
    ["viewer-side", "viewer-side-e2e.mjs", ["bridge"], () => [P(), B()], 9],
].map(([name, file, needs, argv, expect]) => ({ name, file, needs, argv, expect, cwd: E2E }));

// Checks that need no browser: the page's modules, run by node. Their counts
// were not recorded before; these are from 2026-11-11.
const UNITS = [
    ["static", "static-check.mjs", [], () => [WEB], null],
    ["sheet", "sheet-test.mjs", ["big-extra-sheet.xlsx", "trapInfo2"], () => [], 10],
    ["side-tables", "side-tables-test.mjs", ["trapInfo", "trapInfo2", "taglist"], () => [], 11],
    ["side", "side-test.mjs", ["asTags", "trapInfo", "taglistOld"], () => [], 11],
].map(([name, file, needs, argv, expect]) => ({ name, file, needs, argv, expect, cwd: UNIT }));
UNITS.push({ name: "writeback", file: "writeback.mjs", needs: [], argv: () => [], expect: 3, cwd: HERE });
UNITS.push({ name: "folder-alignment", file: "folder-alignment.mjs", needs: [], argv: () => [], expect: 15, cwd: HERE });

const state = { page: option("--base"), bridge: null, children: [], bridgeFailure: "" };
const wants = (name) => !only.length || only.includes(name);

// Each generated file names its source paths in local.json.
const fixtures = {
    "as-tags.csv": ["asTags"],
    "events.csv": ["asEvents"],
    "bridge-table.csv": ["table", "media"],
    "big-extra-sheet.xlsx": ["trapInfo"],
};
function inputs(suite) {
    const needs = suite.needs.flatMap((key) => key === "bridge" ? ["waxbillSrc", "bridge-table.csv"] : [key]);
    return [...new Set(needs.flatMap((key) => fixtures[key] ?? [key]))];
}
const suites = [...UNITS, ...SUITES];
const names = new Set(["native", ...suites.map((s) => s.name)]);
const unknown = only.filter((name) => !names.has(name));
if (unknown.length) {
    console.error(`Unknown suite: ${unknown.join(", ")}. Use --list to see suite names.`);
    process.exit(2);
}
if (flag("--list")) {
    console.log("native             cargo test (root and review crates)");
    for (const s of suites) console.log(`${s.name.padEnd(18)} ${s.file.padEnd(26)} ${inputs(s).join(", ") || "nothing outside the repository"}`);
    process.exit(0);
}

const stop = () => {
    for (const child of state.children.splice(0)) child.kill("SIGTERM");
    state.server?.close();
    // The browser may still be writing its profile as it goes: try, not insist.
    try {
        if (state.profile) rmSync(state.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
        /* a temporary folder left behind */
    }
};
process.on("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const up = async (url, tries = 60) => {
    for (let i = 0; i < tries; i++) {
        try {
            if ((await fetch(url)).ok) return true;
        } catch {
            /* not yet */
        }
        await sleep(250);
    }
    return false;
};

// ---- the page ---------------------------------------------------------------
// `web/` as it is, and the media folder under /testmedia/, which is where the
// media suites fetch the files they then hand to the page as a picked folder.
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".csv": "text/csv; charset=utf-8", ".mp4": "video/mp4", ".avi": "video/x-msvideo", ".mov": "video/quicktime" };
function serve() {
    const server = createServer((request, response) => {
        // By hand: a suite may ask for "//?link=1", which is not a URL to `new URL`.
        let path;
        try {
            path = decodeURIComponent(request.url.split(/[?#]/)[0]).replace(/\/+/g, "/");
        } catch {
            response.writeHead(400).end("bad path");
            return;
        }
        if (path.endsWith("/")) path += "index.html";
        const media = path.startsWith("/testmedia/") && config.media;
        const root = media ? config.media : WEB;
        const file = normalize(join(root, media ? path.slice("/testmedia".length) : path));
        if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
            response.writeHead(404).end("not found");
            return;
        }
        response.writeHead(200, { "Content-Type": TYPES[extname(file).toLowerCase()] || "application/octet-stream", "Content-Length": statSync(file).size, "Cache-Control": "no-store" });
        createReadStream(file).pipe(response);
    });
    return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

// ---- the browser ------------------------------------------------------------
async function browser() {
    if (await up(`http://127.0.0.1:${CDP_PORT}/json/version`, 1)) return "one already listening";
    const binary = [process.env.CHROME, "chromium", "chromium-browser", "google-chrome", "google-chrome-stable"].find((b) => b && spawnSync("which", [b]).status === 0);
    if (!binary) throw new Error("no Chromium found: set CHROME to its path");
    const profile = join(tmpdir(), `caracal-test-chrome-${process.pid}`);
    const child = spawn(binary, ["--headless=new", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, "--window-size=1400,1000", "about:blank"], { stdio: "ignore" });
    state.children.push(child);
    state.profile = profile;
    if (!(await up(`http://127.0.0.1:${CDP_PORT}/json/version`))) throw new Error(`${binary} did not open port ${CDP_PORT}`);
    return binary;
}

// ---- Waxbill's local source -------------------------------------------------
// Waxbill's own bridge.rs, built into a small program that shares one table.
async function bridge() {
    const source = resolve(config.waxbillSrc, "src", "bridge.rs");
    if (await up(`http://127.0.0.1:${BRIDGE_PORT}/`, 1).catch(() => false)) throw new Error(`port ${BRIDGE_PORT} is taken (is Waxbill running?)`);
    const link = join(HERE, "bridge-harness", "src", "bridge.rs");
    rmSync(link, { force: true });
    symlinkSync(source, link);
    const build = spawnSync("cargo", ["build", "--release", "--quiet"], { cwd: join(HERE, "bridge-harness"), encoding: "utf8" });
    if (build.status !== 0) throw new Error("the stand-in did not build:\n" + (build.error?.message ?? build.stderr.trim().split("\n").slice(-12).join("\n")));
    const child = spawn(join(HERE, "bridge-harness", "target", "release", "bridge-harness"), [e2e("bridge-table.csv")], { stdio: ["ignore", "pipe", "inherit"] });
    state.children.push(child);
    const line = await new Promise((done, reject) => {
        const timer = setTimeout(() => done(""), 10000);
        const finish = (value) => { clearTimeout(timer); done(value); };
        let text = "";
        child.stdout.on("data", (chunk) => {
            text += chunk;
            if (text.includes("\n")) finish(text.split("\n")[0]);
        });
        child.once("exit", () => finish(""));
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
    });
    const url = line.split("\t")[1];
    if (!url) throw new Error("the stand-in printed no address");
    if (!url.includes(`:${BRIDGE_PORT}/`)) throw new Error(`the stand-in listens at ${url}, and the suites expect port ${BRIDGE_PORT}`);
    state.bridge = url;
}

// ---- running ----------------------------------------------------------------
const results = [];
const report = (name, verdict, detail = "") => {
    results.push({ name, verdict });
    console.log(`${verdict.padEnd(5)} ${name.padEnd(18)} ${detail}`);
};

function missing(suite) {
    return inputs(suite).filter((key) => {
        if (key === "net") return false;
        if (key === "waxbillSrc") return !have(key) || !existsSync(join(config[key], "src", "bridge.rs"));
        return !have(key);
    });
}

function run(suite) {
    return new Promise((done) => {
        const child = spawn(process.execPath, [suite.file, ...suite.argv()], { cwd: suite.cwd, env: process.env });
        let out = "";
        child.stdout.on("data", (c) => (out += c));
        child.stderr.on("data", (c) => (out += c));
        const timer = setTimeout(() => child.kill("SIGKILL"), 400000);
        child.on("exit", (code, signal) => {
            clearTimeout(timer);
            done({ out, code, signal });
        });
    });
}

async function check(suite) {
    const lacking = missing(suite);
    if (lacking.length) return report(suite.name, "skip", "needs " + lacking.join(", "));
    if (suite.needs.includes("bridge") && state.bridgeFailure) return report(suite.name, "FAIL", state.bridgeFailure);
    const started = Date.now();
    const { out, code, signal } = await run(suite);
    const lines = out.split("\n");
    for (const line of lines) if (line.startsWith("timing ms ")) console.log("      " + line);
    const ok = lines.filter((l) => l.startsWith("ok")).length;
    const fails = lines.filter((l) => l.startsWith("FAIL"));
    const seconds = `${Math.round((Date.now() - started) / 1000)} s`;
    const expect = typeof suite.expect === "function" ? suite.expect() : suite.expect;
    const count = expect === null ? `${ok} ok` : `${ok} of ${expect} ok`;
    if (signal) return report(suite.name, "FAIL", `${count}, stopped after ${seconds} (${signal})`);
    if (fails.length || code !== 0 || (expect !== null && ok !== expect)) {
        report(suite.name, "FAIL", `${count}, ${fails.length} failed, exit ${code}, ${seconds}`);
        const shown = fails.length ? fails : lines.filter((l) => l.trim()).slice(-6);
        for (const line of shown.slice(0, 12)) console.log("        " + line.slice(0, 300));
        mkdirSync(OUT, { recursive: true });
        const log = join(OUT, `${suite.name}.log`);
        (await import("node:fs")).writeFileSync(log, out);
        console.log("        full output: " + log);
        return;
    }
    report(suite.name, "ok", `${count}, ${seconds}`);
}

function native(name, cwd) {
    const r = spawnSync("cargo", ["test", "--release", "--locked"], { cwd, encoding: "utf8" });
    const text = r.stdout + r.stderr;
    const passed = [...text.matchAll(/(\d+) passed/g)].reduce((n, m) => n + Number(m[1]), 0);
    report(name, r.status === 0 ? "ok" : "FAIL", `${passed} passed`);
    if (r.status !== 0) console.log(text.split("\n").filter((l) => /^(error|test .* FAILED|failures:)/.test(l)).slice(0, 12).join("\n"));
}

// ---- the run ----------------------------------------------------------------
// What the suites read from the environment (their own names for local.json's paths).
const ENV = { CARACAL_TEST_MEDIA: "media", CARACAL_TEST_TAGLIST: "taglist", CARACAL_TEST_TAGLIST_OLD: "taglistOld", CARACAL_TEST_TRAP_INFO: "trapInfo", CARACAL_TEST_TRAP_INFO_2: "trapInfo2", CARACAL_TEST_AS_TAGS: "asTags" };
for (const [name, key] of Object.entries(ENV)) if (have(key)) process.env[name] = config[key];

const ready = suites.filter((s) => wants(s.name) && !missing(s).length);
const neededFixtures = new Set(ready.flatMap((suite) => suite.needs)
    .map((key) => key === "bridge" ? "bridge-table.csv" : key)
    .filter((key) => Object.hasOwn(fixtures, key)));
if (neededFixtures.size) {
    const made = spawnSync("python3", ["-I", join(HERE, "fixtures.py"), join(HERE, "local.json"), ...neededFixtures], { encoding: "utf8" });
    if (made.status !== 0) {
        console.error("fixtures.py failed:\n" + (made.error?.message ?? made.stderr));
        process.exit(2);
    }
}

if (!flag("--no-native") && wants("native")) {
    native("native", REPO);
    native("native-review", join(REPO, "review"));
}
for (const unit of UNITS) if (wants(unit.name)) await check(unit);

const picked = SUITES.filter((s) => wants(s.name));
if (picked.some((s) => ready.includes(s) && s.needs.includes("bridge"))) {
    try {
        await bridge();
        console.log(`Waxbill stand-in at ${state.bridge}`);
    } catch (error) {
        state.bridgeFailure = error.message;
    }
}
if (picked.some((s) => ready.includes(s) && !(s.needs.includes("bridge") && state.bridgeFailure))) {
    try {
        await import("ws");
    } catch {
        console.error("The suites drive the browser through the `ws` package: run `npm install` in web/test first.");
        process.exit(2);
    }
    for (const pkg of ["pkg/serval_charton_web_bg.wasm", "pkg-review/caracal_review_bg.wasm"]) {
        if (!state.page && !existsSync(join(WEB, pkg))) {
            console.error(`web/${pkg} is not built: see "Build" in README.md.`);
            process.exit(2);
        }
    }
    if (!state.page) {
        state.server = await serve();
        state.page = `http://127.0.0.1:${state.server.address().port}/`;
    }
    console.log(`\npage ${state.page}, browser: ${await browser()}`);
}
for (const suite of picked) await check(suite);

const tally = (verdict) => results.filter((r) => r.verdict === verdict).length;
console.log(`\n${tally("ok")} passed, ${tally("FAIL")} failed, ${tally("skip")} skipped`);
stop();
process.exit(tally("FAIL") ? 1 : 0);
