// A benchmark of the Review tab, for comparing machines (a laptop, a desktop
// without a GPU). Shown only with ?bench in the address. It drives the real
// panel the way a person would — filter clicks, scrolling the grid, stepping
// through the viewer — and reports what each cost on this machine, with the
// facts that explain the numbers (cores, memory, how the browser renders).
// Developer-facing, so English only.

import * as media from "./media.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const painted = async () => {
    await frame();
    await frame();
};

let info = null; // () => what review.js knows about the table and media

export function mount(section, getInfo) {
    info = getInfo;
    const box = document.createElement("div");
    box.className = "rv-bench";
    box.innerHTML = `
        <div class="rv-bench-bar">
            <button type="button" id="rv-bench-run">Run benchmark</button>
            <button type="button" class="secondary" id="rv-bench-manual">Measure my scrolling (10 s)</button>
            <button type="button" class="secondary" id="rv-bench-copy" disabled>Copy results</button>
            <span id="rv-bench-status">Open a table (and link its media folder) first. Takes about a minute; leave the window alone while it runs.</span>
        </div>
        <pre class="rv-bench-out hidden" id="rv-bench-out"></pre>`;
    section.querySelector(".rv-bar").after(box);
    const status = box.querySelector("#rv-bench-status");
    const out = box.querySelector("#rv-bench-out");
    const copy = box.querySelector("#rv-bench-copy");
    box.querySelector("#rv-bench-run").addEventListener("click", async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
            const result = await run((text) => (status.textContent = text));
            out.textContent = `${summary(result)}\n\n${JSON.stringify(result, null, 1)}`;
            out.classList.remove("hidden");
            copy.disabled = false;
            status.textContent = "Done. Copy the results and send them over.";
        } catch (error) {
            status.textContent = `Stopped: ${error.message}`;
        } finally {
            button.disabled = false;
        }
    });
    // The automatic run scrolls from script; a mouse wheel scrolls the way
    // people do, which software rendering can treat differently. This records
    // the frames while the person scrolls the grid by hand.
    box.querySelector("#rv-bench-manual").addEventListener("click", async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        const grid = document.querySelector("#review-grid");
        let scrolled = 0;
        const count = () => scrolled++;
        grid.addEventListener("scroll", count, { passive: true });
        status.textContent = "Scroll the grid with the mouse wheel now, up and down, for 10 seconds…";
        const times = [];
        const t0 = performance.now();
        await new Promise((resolve) => {
            const step = (now) => {
                times.push(now);
                if (now - t0 < 10000) requestAnimationFrame(step);
                else resolve();
            };
            requestAnimationFrame(step);
        });
        grid.removeEventListener("scroll", count);
        const stats = frameStats(times);
        const line = `Scrolling by hand: ${stats.frames} frames, median ${stats.medianMs} ms, p95 ${stats.p95Ms} ms, max ${stats.maxMs} ms, ${stats.over50ms} over 50 ms (${scrolled} scroll events)`;
        out.textContent = `${line}\n${out.textContent}`;
        out.classList.remove("hidden");
        copy.disabled = false;
        status.textContent = scrolled ? "Done. Copy the results and send them over." : "No scrolling was seen; scroll inside the grid while it measures.";
        button.disabled = false;
    });
    copy.addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(out.textContent);
            copy.textContent = "Copied";
        } catch {
            status.textContent = "Copying is blocked here: select the text below and copy it by hand.";
        }
    });
}

// ---- the run ------------------------------------------------------------------------

async function run(say) {
    const table = info();
    if (!table.files) throw new Error("no table is open");
    const grid = document.querySelector("#review-grid");
    const click = (selector) => document.querySelector(selector)?.click();

    const result = { when: new Date().toISOString(), machine: machine(), table };
    const longTasks = [];
    const observer = "PerformanceObserver" in window ? new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((e) => e.duration))) : null;
    try {
        observer?.observe({ type: "longtask" });
    } catch {
        /* not supported here */
    }

    click('[data-view="grid"]');
    click('[data-action="clear-filters"]');
    grid.scrollTop = 0;
    await painted();

    say("Filter clicks…");
    // The work a click does, and the time until it is on screen (which rounds
    // up to whole frames), on the first filter that offers a choice.
    result.filterMs = [];
    result.filterToScreenMs = [];
    result.filterFacet = ["species", "deployments", "folders", "ratings"].find(
        (facet) => document.querySelectorAll(`#review-filters input[data-facet="${facet}"]`).length > 1,
    );
    for (let k = 0; k < 5 && result.filterFacet; k++) {
        for (const pass of [0, 1]) {
            const box = document.querySelectorAll(`#review-filters input[data-facet="${result.filterFacet}"]`)[k];
            if (!box) break;
            const t = performance.now();
            box.click();
            const work = performance.now() - t;
            await painted();
            if (pass === 0) {
                result.filterMs.push(Math.round(work));
                result.filterToScreenMs.push(Math.round(performance.now() - t));
            }
        }
    }

    media.resetThumbTimings();
    if (table.mediaFound) {
        say("Filling screens of thumbnails…");
        result.screenFillMs = [];
        // From cold each time: the cache is emptied, so every picture on screen
        // is read and decoded (the operating system may still cache the file).
        // Far apart and away from where the grid already is, so every jump
        // draws new rows.
        for (const at of [0.6, 0.3, 0]) {
            media.clearThumbs();
            grid.scrollTop = Math.round((grid.scrollHeight - grid.clientHeight) * at);
            grid.dispatchEvent(new Event("scroll"));
            result.screenFillMs.push(await screenFill(grid));
        }
    }

    say("Scrolling while thumbnails load…");
    grid.scrollTop = Math.round((grid.scrollHeight - grid.clientHeight) * 0.8);
    await painted();
    const start = grid.scrollTop;
    result.scrollLoading = await scroll(grid, start, start - grid.clientHeight * 6, 3000);
    say("Scrolling back over the same rows…");
    await sleep(table.mediaFound ? 2500 : 300); // let the thumbnails behind arrive
    result.scrollCached = await scroll(grid, grid.scrollTop, start, 3000);

    say("Stepping through the viewer…");
    grid.scrollTop = 0;
    await painted();
    result.viewerMs = await viewer();

    result.thumbnails = { ...thumbSummary(media.thumbTimings()), ...media.decodersInFlight() };
    observer?.disconnect();
    result.longTasks = { count: longTasks.length, totalMs: Math.round(longTasks.reduce((a, b) => a + b, 0)), maxMs: Math.round(Math.max(0, ...longTasks)) };
    return result;
}

// Until every tile on screen has its picture (or says why not).
async function screenFill(grid) {
    const t = performance.now();
    while (performance.now() - t < 30000) {
        await frame();
        const view = grid.getBoundingClientRect();
        const onScreen = [...grid.querySelectorAll(".rv-tile")].filter((tile) => {
            const r = tile.getBoundingClientRect();
            return r.bottom > view.top && r.top < view.bottom;
        });
        if (onScreen.length && !onScreen.some((tile) => tile.querySelector(".is-pending"))) {
            return Math.round(performance.now() - t);
        }
    }
    return null; // not filled within 30 s
}

// Scroll from `from` to `to` at a constant speed, recording every frame.
function scroll(grid, from, to, ms) {
    return new Promise((resolve) => {
        const times = [];
        const t0 = performance.now();
        const step = (now) => {
            times.push(now);
            const k = Math.min(1, (now - t0) / ms);
            grid.scrollTop = Math.round(from + (to - from) * k);
            if (k < 1) requestAnimationFrame(step);
            else resolve(frameStats(times));
        };
        requestAnimationFrame(step);
    });
}

function frameStats(times) {
    const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
    const at = (q) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(q * gaps.length))] * 10) / 10;
    return { frames: gaps.length, medianMs: at(0.5), p95Ms: at(0.95), maxMs: at(1), over50ms: gaps.filter((g) => g > 50).length };
}

// Open the viewer on the first tile, then step five times: each until the new
// file is on screen.
async function viewer() {
    const name = () => document.querySelector(".rv-viewer-name")?.firstChild?.textContent?.trimEnd();
    // The viewer marks the file it is showing; ready once that is the file
    // named in the side panel and its picture or video can be drawn.
    const ready = () => {
        const box = document.querySelector("#review-viewer-media");
        if (!box || box.dataset.name !== name()) return false;
        const img = box.querySelector("img");
        const video = box.querySelector("video");
        return (img && img.complete && img.naturalWidth > 0) || (video && video.readyState >= 2) || !!box.querySelector(".rv-viewer-note");
    };
    const until = async (test) => {
        const t = performance.now();
        while (!test()) {
            if (performance.now() - t > 20000) return null;
            await frame();
        }
        return Math.round(performance.now() - t);
    };
    const key = (k) => document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    document.querySelector('#review-grid .rv-tile[data-pos="0"] .rv-thumb')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const times = { open: null, next: [] };
    key("Enter");
    times.open = await until(ready);
    for (let k = 0; k < 5; k++) {
        const before = name();
        key("ArrowRight");
        times.next.push(await until(() => name() !== before && ready()));
        await sleep(300); // as a person would pause, so read-ahead has a moment
    }
    key("Escape");
    return times;
}

// ---- facts and summaries ----------------------------------------------------------

function machine() {
    let renderer = "unknown";
    try {
        const gl = document.createElement("canvas").getContext("webgl");
        const debug = gl?.getExtension("WEBGL_debug_renderer_info");
        renderer = gl ? gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER) : "no WebGL";
    } catch {
        renderer = "no WebGL";
    }
    return {
        userAgent: navigator.userAgent,
        cores: navigator.hardwareConcurrency ?? null,
        memoryGB: navigator.deviceMemory ?? null,
        pixelRatio: window.devicePixelRatio,
        window: `${innerWidth}x${innerHeight}`,
        renderer,
        softwareRendering: /swiftshader|basic render|llvmpipe|software/i.test(renderer),
        secureContext: window.isSecureContext,
        folderHandles: "showDirectoryPicker" in window,
        webCodecs: "VideoDecoder" in window,
    };
}

function thumbSummary(timings) {
    const summarise = (list) => {
        if (!list.length) return null;
        const sorted = (key) => list.map((t) => t[key]).sort((a, b) => a - b);
        const q = (values, p) => Math.round(values[Math.min(values.length - 1, Math.floor(p * values.length))]);
        const decode = sorted("decodeMs");
        const find = sorted("findMs");
        return {
            count: list.length,
            findMedianMs: q(find, 0.5),
            decodeMedianMs: q(decode, 0.5),
            decodeP95Ms: q(decode, 0.95),
            medianMB: Math.round(sorted("bytes")[list.length >> 1] / 1e5) / 10,
        };
    };
    return { images: summarise(timings.filter((t) => !t.video)), videos: summarise(timings.filter((t) => t.video)) };
}

function summary(r) {
    const m = r.machine;
    const t = r.table;
    const med = (xs) => {
        const v = xs.filter((x) => x !== null).sort((a, b) => a - b);
        return v.length ? v[v.length >> 1] : "n/a";
    };
    const lines = [
        `Caracal Review benchmark, ${r.when}`,
        `Machine: ${m.cores} cores, ${m.memoryGB ?? "?"} GB, pixel ratio ${m.pixelRatio}, window ${m.window}`,
        `Rendering: ${m.renderer}${m.softwareRendering ? " (software)" : ""}; secure context ${m.secureContext}, folder handles ${m.folderHandles}, WebCodecs ${m.webCodecs}`,
        `Browser: ${m.userAgent}`,
        `Table: ${t.files.toLocaleString()} files (${t.rows.toLocaleString()} rows), read in ${t.buildMs} ms`,
        `Media: ${t.media}${t.linkMs ? `; linked in ${((t.linkMs.align + t.linkMs.check) / 1000).toFixed(1)} s (finding the root ${t.linkMs.align} ms, checking every file ${t.linkMs.check} ms)` : ""}`,
        r.filterMs.length
            ? `Filter click (${r.filterFacet}): work median ${med(r.filterMs)} ms, max ${Math.max(...r.filterMs)} ms; on screen median ${med(r.filterToScreenMs)} ms`
            : "Filter click: no filter offers a choice in this table",
    ];
    if (r.screenFillMs) lines.push(`A screen of thumbnails: ${r.screenFillMs.map((x) => (x === null ? "over 30 s" : `${(x / 1000).toFixed(2)} s`)).join(", ")}`);
    const th = r.thumbnails;
    lines.push(`Decoders: ${th.workers} workers × ${th.perWorker} in flight`);
    if (th.images) lines.push(`Thumbnail (worker): find ${th.images.findMedianMs} ms, read+decode median ${th.images.decodeMedianMs} ms, p95 ${th.images.decodeP95Ms} ms (${th.images.count} images, ~${th.images.medianMB} MB each)`);
    if (th.videos) lines.push(`Video frame (worker): read+decode median ${th.videos.decodeMedianMs} ms, p95 ${th.videos.decodeP95Ms} ms (${th.videos.count} videos)`);
    const s = (x) => `${x.frames} frames, median ${x.medianMs} ms, p95 ${x.p95Ms} ms, max ${x.maxMs} ms, ${x.over50ms} over 50 ms`;
    lines.push(`Scrolling while thumbnails load: ${s(r.scrollLoading)}`);
    lines.push(`Scrolling back (cached): ${s(r.scrollCached)}`);
    lines.push(`Viewer: open ${r.viewerMs.open ?? "timeout"} ms; next ${r.viewerMs.next.map((x) => x ?? "timeout").join(", ")} ms`);
    lines.push(`Long tasks: ${r.longTasks.count}, ${r.longTasks.totalMs} ms in all, longest ${r.longTasks.maxMs} ms`);
    return lines.join("\n");
}
