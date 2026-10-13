// Entry point: loads the wasm, reads the CSV, and wires the page together.

import init, { WasmExplorer } from "../pkg/serval_charton_web.js";
import { closeFullscreen, fullscreenShell } from "./chart-frame.js";
import {
    clearError,
    refreshErrorText,
    showError,
    showErrorKey,
} from "./errors.js";
import {
    bucketLabel,
    currentLang,
    LANGUAGE_STORAGE_KEY,
    setLang,
    t,
} from "./i18n.js";
import { currentMode, registerMode, setMode, showMode } from "./modes.js";
import {
    applySpeciesText,
    enterSpecies,
    enterTime,
    initSpeciesMode,
    inSpeciesMode,
    navLinks,
    renderSpecies,
    spEl,
    syncHeaderNav,
    TIME_SECTIONS,
    timeChartsRenderable,
    updateOpenTimeButton,
} from "./species.js";
import { state } from "./state.js";
import {
    bucketSelect,
    detailCopy,
    detailFrame,
    detailPlaceholder,
    exportInventoryButton,
    hourFrame,
    hourPlaceholder,
    inventoryPlaceholder,
    LAZY_TIME_THRESHOLD,
    overviewFrame,
    overviewPlaceholder,
    pathLevelLabel,
    pathLevelSelect,
    populateControls,
    populatePathLevelChooser,
    populatePathLevelControl,
    populateTimeScope,
    renderAll,
    renderInventory,
    showTimePlaceholders,
    timeScopeHint,
    timeScopeSection,
    updateDetailText,
} from "./time.js";
import { escHtml, renderInlineMarkdown } from "./util.js";

let chartonLoading = null;
// The table the page has open: its bytes (the review model reads them as they
// are), text (for the charts), and where it came from. `analysisTable` is the
// table the charting model was last built from.
let currentTable = null;
let analysisTable = null;
let reviewModule = null;
const reviewTab = document.getElementById("mode-review");
const langSelect = document.getElementById("lang-select");
const heroTitle = document.getElementById("hero-title");
const introLede = document.getElementById("intro-lede");
const introOffline = document.getElementById("intro-offline");
const introTech = document.getElementById("intro-tech");
const metricLabelRows =
    document.getElementById("metric-label-rows");
const metricLabelDeployments = document.getElementById(
    "metric-label-deployments",
);
const metricLabelRange =
    document.getElementById("metric-label-range");
const uploadTitle = document.getElementById("upload-title"); // the scoped explorer (built on demand)
const uploadCopy = document.getElementById("upload-copy");
const reloadNote = document.getElementById("reload-note");
const linkNote = document.getElementById("link-note");
let incoming = readLink(); // what a link asked for, until a table opens
const csvUploadInput = document.getElementById("csv-upload");
const filedrop = document.getElementById("filedrop");
const filedropText = document.getElementById("filedrop-text");
const filedropHint = document.getElementById("filedrop-hint");
const uploadNote = document.getElementById("upload-note");
const currentSource = document.getElementById("current-source");
const currentSourceLabel = document.getElementById(
    "current-source-label",
);
const currentSourceName = document.getElementById(
    "current-source-name",
);
const reloadSourceButton = document.getElementById("reload-source");
const reloadTitle = document.getElementById("reload-title");
const headerUpload = document.getElementById("header-upload");
const headerReload = document.getElementById("header-reload");
const controlsTitle = document.getElementById("controls-title");
const controlsCopy = document.getElementById("controls-copy");
const bucketSelectLabel = document.getElementById(
    "bucket-select-label",
);
const deploymentSelectLabel = document.getElementById(
    "deployment-select-label",
);
const overviewTitle = document.getElementById("overview-title");
const overviewCopy = document.getElementById("overview-copy");
const detailTitle = document.getElementById("detail-title");
const hourTitle = document.getElementById("hour-title");
const hourCopy = document.getElementById("hour-copy");
const inventoryTitle = document.getElementById("inventory-title");
const inventoryCopy = document.getElementById("inventory-copy");
const supportsFilePicker =
    typeof window.showOpenFilePicker === "function";
let lastSource = null;
let lastCsvText = null;
let lastSourceLabel = "";
// -1 means "auto-detect the deployment path level"; >=1 forces a level.
let lastPathIndex = -1;
// The CSV context of the most recent load attempt, so a failed
// path-derivation can be retried at a different level.
let lastAttempt = null;
// Set while offering manual path-level selection after a failed
// auto-derivation (no explorer loaded yet); cleared on any success.
let pendingPathSelection = null;

// Show a localized hint for the deployment-from-path failure, otherwise
// the raw error message.
function reportLoadError(error) {
    const message =
        error && error.message ? error.message : String(error);
    if (message.includes("deploy-path-error")) {
        offerPathLevelSelection();
    } else {
        showError(message);
    }
}

// Auto-derivation picked a path level that doesn't name a deployment for
// every row. Rather than dead-ending, offer the level chooser so the user
// can pick one that works; fall back to the "add a deployment column"
// hint only when the path column can't yield any levels at all.
function offerPathLevelSelection() {
    let probe = null;
    try {
        probe = JSON.parse(
            WasmExplorer.probe_path_levels(
                lastAttempt?.csvText ?? "",
            ),
        );
    } catch (probeError) {
        probe = null;
    }
    if (!probe || !(probe.path_levels || []).length) {
        showErrorKey("deploy_from_path_failed");
        return;
    }
    pendingPathSelection = lastAttempt ? { ...lastAttempt } : null;
    populatePathLevelChooser(probe);
    showErrorKey("deploy_path_level_invalid");
}

function updateSourceControls() {
    reloadSourceButton.disabled = !lastSource;
    headerReload.disabled = !lastSource;
    uploadCopy.innerHTML = renderInlineMarkdown(
        t("static", "upload_copy"),
    );
    if (supportsFilePicker) {
        reloadNote.classList.add("hidden");
    } else {
        reloadNote.textContent = t("static", "reload_unsupported");
        reloadNote.classList.remove("hidden");
    }
    linkNote.classList.toggle("hidden", !incoming.table);
    if (incoming.table) linkNote.textContent = linkNoteText();
    if (lastSourceLabel) {
        currentSourceLabel.textContent = t(
            "static",
            "current_source_label",
        );
        currentSourceName.textContent = lastSourceLabel;
        currentSource.classList.remove("hidden");
    } else {
        currentSource.classList.add("hidden");
    }
}

function setMetric(id, value) {
    document.getElementById(id).textContent = value;
}

function formatRange(start, end) {
    return t("dynamic", "range", { start, end });
}

function applyStaticText() {
    document.documentElement.lang = currentLang;
    document.title = t("static", "page_title");
    langSelect.value = currentLang;
    reviewTab.textContent = t("review", "mode");
    langSelect.setAttribute(
        "aria-label",
        t("static", "lang_label"),
    );
    heroTitle.textContent = t("static", "hero_title");
    introLede.textContent = t("static", "intro_lede");
    introOffline.textContent = t("static", "intro_offline");
    introTech.textContent = t("static", "intro_tech");
    navLinks.upload.textContent = t("static", "nav_upload");
    navLinks.controls.textContent = t("static", "nav_controls");
    navLinks.overview.textContent = t("static", "nav_overview");
    navLinks.detail.textContent = t("static", "nav_detail");
    navLinks.inventory.textContent = t("static", "nav_inventory");
    navLinks.species.textContent = t("static", "nav_species");
    navLinks.activity.textContent = t("static", "nav_activity");
    navLinks.map.textContent = t("static", "nav_map");
    document.getElementById("time-project-label").textContent = t("static", "time_project");
    document.getElementById("time-collection-label").textContent = t("static", "time_collection");
    timeScopeHint.textContent = t("static", "time_scope_hint");
    metricLabelRows.textContent = t("static", "metric_rows");
    metricLabelDeployments.textContent = t(
        "static",
        "metric_deployments",
    );
    metricLabelRange.textContent = t("static", "metric_range");
    uploadTitle.textContent = t("static", "upload_title");
    filedropText.textContent = t("static", "filedrop_text");
    filedropHint.textContent = t("static", "filedrop_hint");
    uploadNote.textContent = t("static", "upload_note");
    reloadTitle.textContent = t("static", "reload_source");
    headerUpload.textContent = t("static", "header_upload");
    headerReload.textContent = t("static", "header_reload");
    controlsTitle.textContent = t("static", "controls_title");
    controlsCopy.textContent = t("static", "controls_copy");
    controlsCopy.hidden = !controlsCopy.textContent.trim();
    bucketSelectLabel.textContent = t("static", "bucket_label");
    deploymentSelectLabel.textContent = t(
        "static",
        "deployment_label",
    );
    pathLevelLabel.textContent = t("static", "path_level_label");
    overviewTitle.textContent = t("static", "overview_title");
    overviewCopy.textContent = t("static", "overview_copy");
    if (overviewPlaceholder) {
        overviewPlaceholder.textContent = t(
            "static",
            "overview_placeholder",
        );
    }
    detailTitle.textContent = t("static", "detail_title");
    detailCopy.textContent = t("static", "detail_copy_base");
    if (detailPlaceholder) {
        detailPlaceholder.textContent = t(
            "static",
            "detail_placeholder",
        );
    }
    hourTitle.textContent = t("static", "hour_title");
    hourCopy.textContent = t("static", "hour_copy");
    if (hourPlaceholder) {
        hourPlaceholder.textContent = t(
            "static",
            "hour_placeholder",
        );
    }
    inventoryTitle.textContent = t("static", "inventory_title");
    inventoryCopy.textContent = t("static", "inventory_copy");
    inventoryCopy.hidden = !inventoryCopy.textContent.trim();
    exportInventoryButton.textContent = t(
        "static",
        "inventory_export",
    );
    if (inventoryPlaceholder) {
        inventoryPlaceholder.textContent = t(
            "static",
            "inventory_placeholder",
        );
    }

    for (const option of bucketSelect.options) {
        option.textContent = bucketLabel(option.value);
    }
    applySpeciesText();
}

function applyLanguage() {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, currentLang);
    applyStaticText();
    updateSourceControls();
    refreshErrorText();
    if (state.metadata) {
        setMetric(
            "metric-range",
            formatRange(state.metadata.range_start, state.metadata.range_end),
        );
    }
    updateDetailText();
    if (state.metadata) {
        renderInventory();
        populatePathLevelControl();
    }
    // Re-render the species panel so its chart text + table headers pick up
    // the new language (only when it's the active view).
    if (
        state.explorer &&
        !document
            .getElementById("section-species")
            .classList.contains("hidden")
    ) {
        updateOpenTimeButton();
        renderSpecies();
    }
    reviewModule?.applyText();
}

async function loadExplorer(
    csvText,
    sourceLabel,
    source = null,
    pathIndex = -1,
) {
    await ensureCharton();

    clearError();
    lastAttempt = { csvText, sourceLabel, source };

    // Paint a "parsing" state before the (main-thread-blocking) build.
    showParsingState();
    await yieldToPaint();

    // Only the light species view is parsed here now; the heavy
    // time-analysis model is built lazily (on first render / scope).
    const nextExplorer = new WasmExplorer(csvText, pathIndex);
    const light = JSON.parse(nextExplorer.light_metadata_json());
    analysisTable = currentTable;

    state.explorer = nextExplorer;
    state.metadata = light;
    state.fullExplorer = nextExplorer;
    state.fullMetadata = light;
    pendingPathSelection = null;
    lastCsvText = csvText;
    lastSourceLabel = sourceLabel;
    lastPathIndex = pathIndex;
    if (source) {
        lastSource = source;
        updateSourceControls();
    }

    setMetric("metric-rows", light.rows_display);
    setMetric("metric-deployments", light.deployments_display);
    setMetric(
        "metric-range",
        formatRange(light.range_start, light.range_end),
    );

    // Big multi-collection datasets: don't draw a whole-dataset overview
    // (1000+ deployments = an unusably large, slow SVG). Require a scope.
    state.timeExplorer = null;
    state.timeLazy =
        light.has_collection &&
        light.deployments > LAZY_TIME_THRESHOLD;
    populateTimeScope();
    if (state.timeLazy) {
        showTimePlaceholders();
    } else {
        // Small dataset: build the full time model now and render.
        timeScopeSection.classList.add("hidden");
        state.metadata = JSON.parse(nextExplorer.metadata_json());
        state.fullMetadata = state.metadata;
        setMetric("metric-rows", state.metadata.rows_display);
        setMetric("metric-deployments", state.metadata.deployments_display);
        setMetric(
            "metric-range",
            formatRange(state.metadata.range_start, state.metadata.range_end),
        );
        populateControls();
        await renderAll();
    }
    initSpeciesMode();
}

// Double-rAF so the browser actually paints before we block the thread.
const yieldToPaint = () =>
    new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );

function showParsingState() {
    const msg = `<div class="placeholder">${escHtml(t("static", "parsing"))}</div>`;
    overviewFrame.innerHTML = msg;
    detailFrame.innerHTML = msg;
    hourFrame.innerHTML = msg;
    if (spEl.frame) spEl.frame.innerHTML = msg;
    setMetric("metric-rows", "…");
    setMetric("metric-deployments", "…");
    setMetric("metric-range", "…");
}

async function openLocalCsvFromDisk() {
    if (!supportsFilePicker) {
        csvUploadInput.click();
        return;
    }

    const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [
            {
                description:
                    currentLang === "zh" ? "CSV 文件" : "CSV files",
                accept: {
                    "text/csv": [".csv"],
                    "text/plain": [".csv"],
                },
            },
        ],
    });

    if (!handle) {
        return;
    }

    const file = await handle.getFile();
    await loadTable(file, {
        kind: "file-handle",
        label: file.name,
        handle,
    });
}

async function reloadCurrentSource() {
    if (!lastSource) {
        showErrorKey("reload_without_source");
        return;
    }

    clearError();

    if (lastSource.kind === "bridge") {
        await openFromBridge(lastSource.base, lastSource.path, lastPathIndex);
        return;
    }

    if (lastSource.kind === "file-handle") {
        const file = await lastSource.handle.getFile();
        await loadTable(
            file,
            {
                kind: "file-handle",
                label: file.name,
                handle: lastSource.handle,
            },
            lastPathIndex,
        );
        return;
    }

    csvUploadInput.click();
}

// Read a picked or dropped file and open it in the current mode. The charts
// are built now unless Review is open; Review never needs them.
async function loadTable(file, source, pathIndex = -1) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let csvText;
    try {
        csvText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        showErrorKey("not_utf8");
        return;
    }
    currentTable = { bytes, name: file.name, text: csvText, source, pathIndex };
    spEl.switch.classList.remove("hidden");
    const wanted = incoming.mode;
    incoming = { mode: null, table: null, source: null };
    updateSourceControls();
    if (currentMode() === "review") {
        // Whether the table has species is known once the charts are built;
        // until then let the tab try (it falls back to Time if not).
        spEl.speciesTab.disabled = false;
        lastSource = source;
        lastSourceLabel = file.name;
        updateSourceControls();
        await enterReview();
        return;
    }
    await loadExplorer(csvText, file.name, source, pathIndex);
    // A table without species keeps the Species tab disabled: stay in Time.
    if (wanted === "species" && !spEl.speciesTab.disabled) await setMode("species");
}

async function loadFromFile(file) {
    if (!file) {
        return;
    }
    try {
        await loadTable(file, {
            kind: "upload",
            label: file.name,
        });
    } catch (error) {
        reportLoadError(error);
    }
}

csvUploadInput.addEventListener("change", async (event) => {
    await loadFromFile(event.target.files?.[0]);
    event.target.value = "";
});

// Pick a CSV: uses the native file picker (with a reusable handle where
// supported) so an uploaded source can be reloaded from disk.
async function chooseCsv() {
    try {
        await openLocalCsvFromDisk();
    } catch (error) {
        if (error && error.name === "AbortError") {
            return; // user cancelled the picker
        }
        // showOpenFilePicker sometimes rejects with a security /
        // "user activation required" error (e.g. when the gesture is
        // considered stale). Fall back to the plain file input, which
        // is far more permissive about activation.
        const activationIssue =
            error &&
            (error.name === "SecurityError" ||
                error.name === "NotAllowedError" ||
                /user activation/i.test(error.message || ""));
        if (activationIssue) {
            csvUploadInput.click();
            return;
        }
        reportLoadError(error);
    }
}

async function reloadSource() {
    try {
        await reloadCurrentSource();
    } catch (error) {
        reportLoadError(error);
    }
}

filedrop.addEventListener("click", chooseCsv);
filedrop.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        chooseCsv();
    }
});
for (const type of ["dragenter", "dragover"]) {
    filedrop.addEventListener(type, (event) => {
        event.preventDefault();
        filedrop.classList.add("dragover");
    });
}
for (const type of ["dragleave", "dragend"]) {
    filedrop.addEventListener(type, () =>
        filedrop.classList.remove("dragover"),
    );
}
filedrop.addEventListener("drop", async (event) => {
    event.preventDefault();
    filedrop.classList.remove("dragover");
    await loadFromFile(event.dataTransfer?.files?.[0]);
});

// A file dropped outside the zone would otherwise navigate the browser
// away from the app; swallow those drops.
window.addEventListener("dragover", (event) =>
    event.preventDefault(),
);
window.addEventListener("drop", (event) => event.preventDefault());

reloadSourceButton.addEventListener("click", reloadSource);
headerUpload.addEventListener("click", chooseCsv);
headerReload.addEventListener("click", reloadSource);

pathLevelSelect.addEventListener("change", async () => {
    const context = pendingPathSelection
        ? pendingPathSelection
        : lastCsvText
          ? {
                csvText: lastCsvText,
                sourceLabel: lastSourceLabel,
                source: null,
            }
          : null;
    if (!context) {
        return;
    }
    const index = Number(pathLevelSelect.value);
    try {
        // Re-parse the same CSV, deriving deployments from the chosen level.
        await loadExplorer(
            context.csvText,
            context.sourceLabel,
            context.source ?? null,
            index,
        );
    } catch (error) {
        const message =
            error && error.message ? error.message : String(error);
        if (message.includes("deploy-path-error")) {
            // Keep the chooser and the user's selection; flag this level.
            showErrorKey("deploy_path_level_invalid");
        } else {
            reportLoadError(error);
        }
    }
});

document
    .getElementById("theme-toggle")
    .addEventListener("click", async () => {
        const next =
            document.documentElement.getAttribute("data-theme") ===
            "dark"
                ? "light"
                : "dark";
        document.documentElement.setAttribute("data-theme", next);
        try {
            localStorage.setItem("caracal.theme", next);
        } catch (error) {
            /* storage may be unavailable; the toggle still works for the session */
        }
        // Charts are baked SVGs, so re-render them in the new theme —
        // but only what's actually on screen (re-rendering the full
        // time charts is expensive on big datasets).
        if (state.explorer) {
            if (fullscreenShell.classList.contains("is-open")) {
                closeFullscreen();
            }
            try {
                if (inSpeciesMode()) {
                    renderSpecies();
                } else if (timeChartsRenderable()) {
                    await renderAll();
                }
            } catch (error) {
                showError(
                    error && error.message
                        ? error.message
                        : String(error),
                );
            }
        }
    });

langSelect.addEventListener("change", async () => {
    const nextLang = langSelect.value === "zh" ? "zh" : "en";
    if (nextLang === currentLang) {
        return;
    }

    try {
        setLang(nextLang);
        applyLanguage(); // re-renders the species panel when it's active
        if (fullscreenShell.classList.contains("is-open")) {
            closeFullscreen();
        }
        if (state.explorer && !inSpeciesMode() && timeChartsRenderable()) {
            await renderAll();
        }
    } catch (error) {
        showError(
            error && error.message ? error.message : String(error),
        );
    }
});

// Time and Species share the charting model. It is built when a table opens
// in either of them, or on first entry if the table was opened in Review.
async function enterAnalysis(id) {
    reviewModule?.leave();
    setHash(linkHash(id));
    if (currentTable && analysisTable !== currentTable) {
        showMode("time");
        try {
            await loadExplorer(
                currentTable.text,
                currentTable.name,
                currentTable.source,
                currentTable.pathIndex,
            );
        } catch (error) {
            reportLoadError(error);
            return;
        }
        if (id === "time") syncHeaderNav(false);
        else await setMode(id);
        return;
    }
    if (!currentTable) return;
    return id === "time" ? enterTime() : enterSpecies();
}

async function enterReview() {
    setHash(linkHash("review"));
    for (const link of Object.values(navLinks)) {
        link.hidden = link !== navLinks.upload;
    }
    try {
        reviewModule ??= await import("./review.js");
        await reviewModule.open(currentTable);
    } catch (error) {
        showError(error && error.message ? error.message : String(error));
    }
}

// A link from Waxbill: `#review`, or `#<time|species|review>&table=<path>`,
// and with Waxbill's bridge on, `&source=http://127.0.0.1:<port>/<token>/`
// (Waxbill's caracal-bridge.md). A page cannot open a local file from its
// path, so without a source the path only says which file to open; with one,
// the table and its media are read from Waxbill. The fragment never reaches
// the server.
function readLink() {
    const [mode, ...params] = location.hash.replace(/^#/, "").split("&");
    const values = {};
    for (const param of params) {
        const at = param.indexOf("=");
        if (at < 0) continue;
        const key = param.slice(0, at);
        if (key !== "table" && key !== "source") continue;
        try {
            values[key] = decodeURIComponent(param.slice(at + 1));
        } catch {
            values[key] = param.slice(at + 1);
        }
    }
    return {
        mode: ["time", "species", "review"].includes(mode) ? mode : null,
        table: values.table || null,
        source: bridgeBase(values.source),
        bridge: null, // "reading" or "failed" while a source is tried
    };
}

// Only Waxbill on this computer is read from: a link cannot point the page at
// another server.
function bridgeBase(text) {
    try {
        const url = new URL(text);
        const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
        if (url.protocol !== "http:" || !local || url.search || url.hash) return null;
        return url.href.endsWith("/") ? url.href : `${url.href}/`;
    } catch {
        return null;
    }
}

// The file name and the folder of a full path (either separator); an older
// Waxbill sends the name alone.
function splitTablePath(path) {
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    return { name: path.slice(cut + 1), folder: cut > 0 ? path.slice(0, cut) : "" };
}

function linkNoteText() {
    const { name, folder } = splitTablePath(incoming.table);
    if (incoming.bridge === "reading") return t("static", "link_bridge_reading", { name });
    const open = t("static", folder ? "link_table" : "link_table_name", { name, folder });
    return incoming.bridge === "failed" ? `${t("static", "link_bridge_failed")} ${open}` : open;
}

// The table Waxbill serves: `info` first, so the browser's one question about
// reaching this computer comes with the note above on screen.
async function openFromBridge(base, hint, pathIndex = -1) {
    const ask = async (what) => {
        const response = await fetch(base + what, { cache: "no-store" });
        if (!response.ok) throw new Error(`${what}: ${response.status}`);
        return response;
    };
    let file;
    try {
        const info = await (await ask("info")).json();
        if (info.bridge !== 1) throw new Error("not a Waxbill bridge");
        const path = info.table || hint || "";
        const bytes = await (await ask("table")).arrayBuffer();
        file = new File([bytes], splitTablePath(path).name || "table.csv", { type: "text/csv" });
        hint = path;
    } catch {
        // Waxbill has closed, or the browser was not allowed to reach it.
        if (incoming.source === base) {
            incoming.bridge = "failed";
            updateSourceControls();
        } else {
            showErrorKey("bridge_lost");
        }
        return;
    }
    await loadTable(file, { kind: "bridge", label: file.name, base, path: hint }, pathIndex);
}

// The link's table and source stay in the address while their table is open
// (or still being tried), so reloading the page reads it from Waxbill again.
function linkHash(mode) {
    const from = currentTable?.source?.kind === "bridge"
        ? { table: currentTable.source.path, source: currentTable.source.base }
        : incoming;
    if (!from.source) return mode === "review" ? "#review" : "";
    const table = from.table ? `&table=${encodeURIComponent(from.table)}` : "";
    return `#${mode}${table}&source=${encodeURIComponent(from.source)}`;
}

// `#review` opens the page in Review, so a link (Waxbill's) can land there.
function setHash(hash) {
    if (location.hash !== hash) {
        history.replaceState(null, "", `${location.pathname}${location.search}${hash}`);
    }
}

function ensureCharton() {
    chartonLoading ??= init().then(updateSourceControls);
    return chartonLoading;
}

registerMode("time", {
    tab: spEl.timeTab,
    sections: TIME_SECTIONS,
    enter: () => enterAnalysis("time"),
});
registerMode("species", {
    tab: spEl.speciesTab,
    sections: ["section-species"],
    enter: () => enterAnalysis("species"),
});
registerMode("review", {
    tab: reviewTab,
    sections: ["section-review"],
    enter: enterReview,
});

try {
    applyLanguage();
    if (incoming.source) incoming.bridge = "reading";
    if (incoming.mode === "review") {
        spEl.switch.classList.remove("hidden");
        updateSourceControls();
        await setMode("review");
    } else {
        await ensureCharton();
    }
    if (incoming.source) await openFromBridge(incoming.source, incoming.table);
} catch (error) {
    showError(
        error && error.message ? error.message : String(error),
    );
}
