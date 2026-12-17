// Entry point: loads the wasm, reads the CSV, and wires the page together.

import init, { WasmExplorer } from "../pkg/serval_charton_web.js";
import { applyAddedInfo, keepAddedInfoFor } from "./species-info.js";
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
import { initSectionNav, renderSectionNav } from "./section-nav.js";
import {
    applySpeciesText,
    enterSpecies,
    enterTime,
    initSpeciesMode,
    inSpeciesMode,
    renderSpecies,
    spEl,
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
const uploadTitle = document.getElementById("upload-title"); // the scoped explorer (built on demand)
const uploadCopy = document.getElementById("upload-copy");
const reloadNote = document.getElementById("reload-note");
const linkNote = document.getElementById("link-note");
let incoming = readLink(); // what a link asked for, until a table opens
const csvUploadInput = document.getElementById("csv-upload");
const filedrop = document.getElementById("filedrop");
const filedropText = document.getElementById("filedrop-text");
const filedropHint = document.getElementById("filedrop-hint");
const currentSource = document.getElementById("current-source");
const currentSourceName = document.getElementById(
    "current-source-name",
);
const sourceFacts = document.getElementById("source-facts");
const dropOverlay = document.getElementById("drop-overlay");
const dropOverlayText = document.getElementById("drop-overlay-text");
const headerUpload = document.getElementById("header-upload");
const headerReload = document.getElementById("header-reload");
// A phone's header has no room for these; the table's line carries them.
const barUpload = document.getElementById("bar-upload");
const barReload = document.getElementById("bar-reload");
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

// Why a table did not open. A table whose deployments another path level
// may name waits for the user to pick one; for any other failure the error
// names the table (`error.table`, set by loadTable), and the table open
// before it stays open.
function reportLoadError(error) {
    const message =
        error && error.message ? error.message : String(error);
    const lead = error?.table
        ? { key: "open_failed", params: { name: error.table } }
        : null;
    if (waitsForPathLevel(error)) {
        offerPathLevelSelection();
    } else if (message.includes("deploy-path-error")) {
        showErrorKey("deploy_from_path_failed", {}, lead);
    } else {
        showError(message, lead);
    }
}

// The path levels of the table last tried, when it has no deployment column;
// null when its paths have none to offer.
function pathLevelProbe() {
    if (!lastAttempt) return null;
    if (lastAttempt.probe === undefined) {
        try {
            const probe = JSON.parse(WasmExplorer.probe_path_levels(lastAttempt.csvText));
            lastAttempt.probe = probe.path_levels?.length ? probe : null;
        } catch {
            lastAttempt.probe = null;
        }
    }
    return lastAttempt.probe;
}

function waitsForPathLevel(error) {
    const message = error && error.message ? error.message : String(error);
    return message.includes("deploy-path-error") && Boolean(pathLevelProbe());
}

// Auto-derivation picked a path level that doesn't name a deployment for
// every row. Rather than dead-ending, offer the level chooser so the user
// can pick one that works. Until then the cards say what to do, and Species
// (which would show the previous table) is off.
function offerPathLevelSelection() {
    pendingPathSelection = { ...lastAttempt };
    // Reload reads this table now, not the one open before it.
    if (lastAttempt.source) lastSource = lastAttempt.source;
    lastSourceLabel = lastAttempt.sourceLabel;
    updateSourceControls();
    showMode("time"); // the chooser is in Time's overview card
    showTimePlaceholders("path_level_prompt");
    populatePathLevelChooser(pathLevelProbe());
    spEl.speciesTab.disabled = true;
    showErrorKey("deploy_path_level_invalid");
}

// After a table failed to open, the one open before it is back: named on the
// line, its counts and charts drawn again (the parse cleared them).
async function reopen(previous) {
    currentTable = previous;
    updateSourceControls();
    if (!previous || previous !== analysisTable || !state.explorer) return;
    showFacts(currentTable.facts);
    try {
        if (inSpeciesMode()) {
            renderSpecies();
        } else if (timeChartsRenderable()) {
            populateControls();
            await renderAll();
        } else {
            showTimePlaceholders(state.timePlaceholder || state.timeUnavailable || "time_scope_prompt");
        }
    } catch {
        /* the error about the failed table is the one to show */
    }
}

const quality = document.getElementById("table-quality");
let lastCounts;
let issuesLanguage;
function showQuality() {
    const counts = currentTable?.issueCounts;
    if (counts === lastCounts && issuesLanguage === currentLang) return;
    if (counts !== lastCounts) quality.open = false;
    lastCounts = counts;
    issuesLanguage = currentLang;
    quality.hidden = !counts || !(counts.failed + counts.missing + counts.malformed);
    quality.querySelector("ul").replaceChildren();
    quality.querySelector("p").hidden = true;
    if (quality.hidden) return;
    quality.querySelector("summary").textContent = t("static", "quality_summary", counts);
    if (quality.open) showIssuePaths();
}
function showIssuePaths() {
    const list = quality.querySelector("ul");
    if (!quality.open || !lastCounts || list.childElementCount) return;
    const preview = JSON.parse(currentTable.issuePreview());
    const items = document.createDocumentFragment();
    for (const [row, path, kind, reason] of preview) {
        const item = document.createElement("li");
        item.textContent = [t("static", "quality_row", { row }), path, t("static", "quality_" + kind), reason].filter(Boolean).join(" · ");
        items.append(item);
    }
    list.append(items);
    const remaining = lastCounts.failed + lastCounts.missing + lastCounts.malformed - preview.length;
    const note = quality.querySelector("p");
    note.hidden = remaining === 0;
    note.textContent = remaining ? t("static", "quality_remaining", { n: remaining }) : "";
}
quality.addEventListener("toggle", showIssuePaths);

function updateSourceControls() {
    showQuality();
    // Until a table is open the page is the opener alone; after, a line under
    // the header names the table.
    document.body.classList.toggle("has-table", Boolean(currentTable));
    headerReload.disabled = !lastSource;
    barReload.disabled = !lastSource;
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
    linkNote.classList.toggle("is-loading", ["reading", "table", "parsing"].includes(incoming.bridge));
    if (incoming.table) linkNote.textContent = linkNoteText();
    const name = currentTable?.name || lastSourceLabel;
    currentSourceName.textContent = name;
    currentSource.classList.toggle("hidden", !name);
}

function setMetric(id, value) {
    document.getElementById(id).textContent = value;
}

function formatRange(start, end) {
    return t("dynamic", "range", { start, end });
}

// "129 rows · 2 deployments · 2023-02-08 to 2023-04-30" for the table's line.
function showFacts(meta) {
    sourceFacts.classList.remove("hidden");
    const count = (one, many, n, display) =>
        t("static", n === 1 ? one : many, { n: display });
    setMetric("metric-rows", count("fact_row", "fact_rows", meta.rows, meta.rows_display));
    setMetric(
        "metric-deployments",
        count("fact_deployment", "fact_deployments", meta.deployments, meta.deployments_display),
    );
    setMetric("metric-range", formatRange(meta.range_start, meta.range_end));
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
    document.getElementById("time-project-label").textContent = t("static", "time_project");
    document.getElementById("time-collection-label").textContent = t("static", "time_collection");
    timeScopeHint.textContent = t("static", "time_scope_hint");
    uploadTitle.textContent = t("static", "upload_title");
    filedrop.setAttribute("aria-label", t("static", "upload_title"));
    filedropText.textContent = t("static", "filedrop_text");
    filedropHint.textContent = t("static", "filedrop_hint");
    dropOverlayText.textContent = t("static", "drop_overlay");
    headerUpload.textContent = t("static", "header_upload");
    headerReload.textContent = t("static", "header_reload");
    headerReload.title = t("static", "upload_note");
    barUpload.textContent = headerUpload.textContent;
    barReload.textContent = headerReload.textContent;
    barReload.title = headerReload.title;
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
    if (currentTable?.facts && !sourceFacts.classList.contains("hidden")) {
        showFacts(currentTable.facts);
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
    if (state.timePlaceholder && !inSpeciesMode()) showTimePlaceholders(state.timePlaceholder);
    reviewModule?.applyText();
    renderSectionNav();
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

    // The light species view always; the time model now for a small table,
    // later per scope for a big one. Both are built before anything on the
    // page changes, so a table that fails leaves the open one as it was.
    const nextExplorer = new WasmExplorer(csvText, pathIndex);
    // What was added to the open table, if this is it (a reload, another
    // path level); another table starts with nothing added.
    applyAddedInfo(nextExplorer, currentTable?.key);
    const light = JSON.parse(nextExplorer.light_metadata_json());
    // A usable table can still have no time chart. Keep its other views available.
    const unavailable = !light.has_time_columns ? "time_columns_missing"
        : !light.range_start ? "time_no_valid" : null;
    const canOpenWithoutTime = light.has_path && light.rows;
    const timeUnavailable = canOpenWithoutTime ? unavailable : null;
    const lazy = !timeUnavailable && light.has_collection && light.deployments > LAZY_TIME_THRESHOLD;
    const full = lazy || timeUnavailable ? null : JSON.parse(nextExplorer.metadata_json());
    analysisTable = currentTable;
    currentTable.issueCounts = light.issue_counts;
    currentTable.issuePreview = () => nextExplorer.issue_preview_json();
    currentTable.facts = light;
    state.timeUnavailable = timeUnavailable;
    showQuality();
    keepAddedInfoFor(currentTable?.key);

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

    showFacts(light);

    // Big multi-collection datasets: don't draw a whole-dataset overview
    // (1000+ deployments = an unusably large, slow SVG). Require a scope.
    state.timeExplorer = null;
    state.timeLazy = lazy;
    populateTimeScope();
    if (timeUnavailable || state.timeLazy) {
        showTimePlaceholders(timeUnavailable || "time_scope_prompt");
    } else {
        // Small dataset: build the full time model now and render.
        timeScopeSection.classList.add("hidden");
        state.metadata = full;
        state.fullMetadata = full;
        populateControls();
        await renderAll();
    }
    initSpeciesMode();
    // A table opened while Species is on screen is drawn there too (a table
    // without species has switched to Time above).
    if (inSpeciesMode()) enterSpecies();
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
    // The facts belong to the table being read; they return once it is.
    sourceFacts.classList.add("hidden");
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
        await openFromBridge(lastSource.base, lastSource.path, lastPathIndex, { reload: true });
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
            { reload: true },
        );
        return;
    }

    // No handle to read again: the reader picks the file once more, and the
    // same name counts as the same table, keeping what was added to it.
    reloading = lastSourceLabel;
    csvUploadInput.click();
}

let reloading = null; // the table Reload asked the file input for

// Read a picked or dropped file and open it in the current mode. The charts
// are built now unless Review is open; Review never needs them. `reload`:
// the open table read again, which keeps what was added to it.
async function loadTable(file, source, pathIndex = -1, { reload = false } = {}) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let csvText;
    try {
        csvText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        showErrorKey("not_utf8", {}, { key: "open_failed", params: { name: file.name } });
        return;
    }
    const previous = currentTable;
    const key = reload && previous ? previous.key : Symbol(file.name);
    currentTable = { key, bytes, name: file.name, text: csvText, source, pathIndex };
    spEl.switch.classList.remove("hidden");
    const wanted = incoming.mode;
    incoming = { mode: null, table: null, source: null };
    updateSourceControls();
    if (currentMode() === "review") {
        const before = {
            source: lastSource,
            label: lastSourceLabel,
            speciesOff: spEl.speciesTab.disabled,
            factsHidden: sourceFacts.classList.contains("hidden"),
        };
        // Whether the table has species is known once the charts are built;
        // until then let the tab try (it falls back to Time if not).
        spEl.speciesTab.disabled = false;
        sourceFacts.classList.add("hidden"); // counted when the charts are built
        lastSource = source;
        lastSourceLabel = file.name;
        updateSourceControls();
        try {
            await openReview();
            if (currentTable?.key === key) keepAddedInfoFor(key);
        } catch (error) {
            // As in the analysis views: the table open before stays open.
            lastSource = before.source;
            lastSourceLabel = before.label;
            spEl.speciesTab.disabled = before.speciesOff;
            sourceFacts.classList.toggle("hidden", before.factsHidden);
            await reopen(previous);
            throw Object.assign(error instanceof Error ? error : new Error(String(error)), { table: file.name });
        }
        return;
    }
    try {
        await loadExplorer(csvText, file.name, source, pathIndex);
    } catch (error) {
        if (!waitsForPathLevel(error)) await reopen(previous);
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { table: file.name });
    }
    // A table without species keeps the Species tab disabled: stay in Time.
    if (wanted === "species" && !spEl.speciesTab.disabled) await setMode("species");
}

async function loadFromFile(file) {
    const reload = Boolean(file) && file.name === reloading;
    reloading = null;
    if (!file) {
        return;
    }
    try {
        await loadTable(
            file,
            {
                kind: "upload",
                label: file.name,
            },
            reload ? lastPathIndex : -1,
            { reload },
        );
    } catch (error) {
        reportLoadError(error);
    }
}

csvUploadInput.addEventListener("change", async (event) => {
    await loadFromFile(event.target.files?.[0]);
    event.target.value = "";
});
csvUploadInput.addEventListener("cancel", () => {
    reloading = null;
});

// Pick a CSV: uses the native file picker (with a reusable handle where
// supported) so an uploaded source can be reloaded from disk.
async function chooseCsv() {
    reloading = null;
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
// A file dropped anywhere on the page opens it. Drags that start on the page
// (an image, a selection) are not files to open. The counter keeps the
// overlay up while the pointer crosses child elements.
let dragDepth = 0;
let dragFromPage = false;
const draggingFile = (event) =>
    !dragFromPage && [...(event.dataTransfer?.types || [])].includes("Files");
window.addEventListener("dragstart", () => {
    dragFromPage = true;
});
window.addEventListener("dragend", () => {
    dragFromPage = false;
});
window.addEventListener("dragenter", (event) => {
    if (!draggingFile(event)) return;
    dragDepth += 1;
    dropOverlay.hidden = false;
});
window.addEventListener("dragleave", (event) => {
    if (!draggingFile(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropOverlay.hidden = true;
});
// Without this a dropped file would navigate the browser away from the app.
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", async (event) => {
    event.preventDefault();
    const open = draggingFile(event);
    dragDepth = 0;
    dropOverlay.hidden = true;
    if (open) await loadFromFile(event.dataTransfer.files[0]);
});

headerUpload.addEventListener("click", chooseCsv);
headerReload.addEventListener("click", reloadSource);
barUpload.addEventListener("click", chooseCsv);
barReload.addEventListener("click", reloadSource);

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
                    renderSpecies({ fitMap: false });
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
        if (id !== "time") await setMode(id);
        return;
    }
    if (!currentTable) return;
    return id === "time" ? enterTime() : enterSpecies();
}

async function openReview() {
    setHash(linkHash("review"));
    reviewModule ??= await import("./review.js");
    await reviewModule.open(currentTable);
    showQuality();
}

async function enterReview() {
    try {
        await openReview();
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
    if (incoming.bridge === "parsing") return t("static", "link_bridge_parsing", { name });
    if (incoming.bridge === "table") return t("static", "link_bridge_table", { name });
    if (incoming.bridge === "reading") return t("static", "link_bridge_reading", { name });
    const open = t("static", folder ? "link_table" : "link_table_name", { name, folder });
    return incoming.bridge === "failed" ? `${t("static", "link_bridge_failed")} ${open}` : open;
}

// The table Waxbill serves: `info` first, so the browser's one question about
// reaching this computer comes with the note above on screen.
async function openFromBridge(base, hint, pathIndex = -1, options = {}) {
    const ask = async (what) => {
        const response = await fetch(base + what, { cache: "no-store" });
        if (!response.ok) throw new Error(`${what}: ${response.status}`);
        return response;
    };
    let file;
    let writeView, batchWriteback;
    try {
        const info = await (await ask("info")).json();
        if (info.bridge !== 1) throw new Error("not a Waxbill bridge");
        batchWriteback = info.capabilities?.batchWriteback === true;
        const path = info.table || hint || "";
        if (incoming.source === base) {
            incoming.bridge = "table";
            incoming.table ||= path;
            updateSourceControls();
        }
        const response = await ask("table");
        writeView = response.headers.get("X-Caracal-View");
        const bytes = await response.arrayBuffer();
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
    if (incoming.source === base) {
        incoming.bridge = "parsing";
        updateSourceControls();
        // Yield before decoding large tables, including in background tabs.
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    await loadTable(file, { kind: "bridge", label: file.name, base, path: hint, writeView, batchWriteback }, pathIndex, options);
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
    leave: () => reviewModule?.leave(),
});
initSectionNav();

try {
    applyLanguage();
    if (incoming.source) {
        incoming.bridge = "reading";
        updateSourceControls();
    }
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
