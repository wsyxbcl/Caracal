import { renderFilters } from "./review-filters.js";
// Review: filter the files of a table, correct ratings, species and
// individuals, and export a table for `serval xmp write`. The model is the
// caracal-review wasm (review/ in the repo), loaded with this module, so the
// charting bundle is not needed here.

import initReview, { ReviewSession, vocabulary_json } from "../pkg-review/caracal_review.js";
import { clearError, showError } from "./errors.js";
import { currentLang, t } from "./i18n.js";
import * as media from "./media.js";
import { invalidateWriteback, renderWriteback } from "./review-writeback.js";
import { snapshot, pasteOptions } from "./review-clipboard.js";
import { Filmstrip, VirtualGrid } from "./review-grid.js";
import { escAttr, escHtml } from "./util.js";

const PAGE_SIZE = 100;
const WORD_SUGGESTIONS = 100;
const STORAGE_PREFIX = "caracal.review.v1:";
const VIEW_KEY = "caracal.review.view";
// Grid tiles: the narrowest a tile gets, the gap between them, and the height
// of the text under each 4:3 picture.
const TILE_MIN = 190;
const TILE_GAP = 12;
const TILE_META = 66;
// Thumbnail widths decoded, so tiles of slightly different sizes share a cache.
const THUMB_WIDTHS = [240, 360, 480, 640];

const el = {
    section: document.getElementById("section-review"),
    title: document.getElementById("review-title"),
    copy: document.getElementById("review-copy"),
    empty: document.getElementById("review-empty"),
    body: document.getElementById("review-body"),
    note: document.getElementById("review-note"),
    summary: document.getElementById("review-summary"),
    orderLabel: document.getElementById("review-order-label"),
    order: document.getElementById("review-order"),
    undo: document.getElementById("review-undo"),
    exportOpen: document.getElementById("review-export-open"),
    exportPanel: document.getElementById("review-export-panel"),
    filters: document.getElementById("review-filters"),
    tagsFile: document.getElementById("review-tags-file"),
    tagsOpen: document.getElementById("review-tags-open"),
    tagsFields: document.getElementById("review-tags-fields"),
    tagsColumn: document.getElementById("review-tags-column"),
    tagsApply: document.getElementById("review-tags-apply"),
    batch: document.getElementById("review-batch"),
    mediaLink: document.getElementById("review-media-link"),
    mediaRecall: document.getElementById("review-media-recall"),
    mediaStatus: document.getElementById("review-media-status"),
    mediaRow: document.querySelector("#review-body .rv-media"),
    bar: document.querySelector("#review-body .rv-bar"),
    copyOpen: document.getElementById("review-copy-open"),
    copyPanel: document.getElementById("review-copy-panel"),
    folderInput: document.getElementById("review-folder-input"),
    views: document.getElementById("review-views"),
    grid: document.getElementById("review-grid"),
    tableWrap: document.getElementById("review-table"),
    viewer: document.getElementById("review-viewer"),
    viewerMedia: document.getElementById("review-viewer-media"),
    viewerSide: document.getElementById("review-viewer-side"),
    list: document.getElementById("review-list"),
    pager: document.getElementById("review-pager"),
    keys: document.getElementById("review-keys"),
};

let wasm = null; // init promise
let session = null;
let table = null; // { bytes, name, size }
let level = null; // forced deployment path level, or null to detect
let filters = noFilters();
let importedTags = new Set();
let tagFields = [];
let tagRequest = 0;
let order = "time";
let shown = []; // record indices in display order, fixed until refresh()
let page = 0;
let selected = new Set();
let focus = null; // record index with keyboard focus
let note = null; // { kind, n }
let editor = null; // { index, field } of an open "add" box
let facetLists = {}; // facet -> values, in the order shown
let facetQuery = {}; // facet -> search text
let facetOpen = {}; // facet -> true when its long list shows every value
let wired = false;
let view = readView(); // "grid" | "table"
let grid = null; // VirtualGrid
let scrollReset = true; // the next grid draw starts at the top
let prepared = new Map(); // grid position -> record, for the rows drawn
let anchor = null; // record index a Shift range starts from (like `focus`)
let viewing = null; // position in `shown` open in the viewer, or null
let noteDraft = null;
let videoSpeed = 1;
let observationsOpen = false;
let storageFailed = false;
let viewerToken = 0; // a newer file in the viewer makes older loads stale
const viewerUrls = new Map(); // media path -> pending or resolved URL for the viewer and neighbours
let link = null; // the media source to reuse for the next table: { kind, handle | files, label }
let mediaReport = null; // what the status line says about the media
let pickerOpen = false;
let copying = null; // the copy panel: { phase: "idle" | "running" | "done", … }
let exporting = null; // the export panel while open: { choice }
let copyModule = null;
let linking = 0; // counts links started: a newer one makes an older one in flight stale
let recall = null; // a folder linked on an earlier visit, waiting for a click to allow it again
let buildMs = null; // how long the last table took to read, for the benchmark

function readView() {
    try {
        return localStorage.getItem(VIEW_KEY) === "table" ? "table" : "grid";
    } catch {
        return "grid";
    }
}

function noFilters() {
    return {
        text: "", has_note: null, keywords: [],
        sex: [], life_stage: [], behavior: [], min_count: null, max_count: null,
        species: [],
        individuals: [],
        ratings: [],
        video: null,
        deployments: [],
        folders: [],
        from: "",
        to: "",
        time_from: "",
        time_to: "",
        changed: false,
    };
}

// ---- opening a table ------------------------------------------------------

export async function open(nextTable) {
    wasm ??= initReview();
    await wasm;
    if (!wired) {
        wire();
        wired = true;
        if (new URLSearchParams(location.search).has("bench")) {
            const bench = await import("./review-bench.js");
            bench.mount(el.section, benchInfo);
        }
    }
    applyText();
    if (!nextTable) {
        showEmpty(t("review", "empty"));
        return;
    }
    if (nextTable !== table) {
        // Read the new table before letting go of the open one: a table that
        // does not open leaves the open one, and its edits, as they were.
        let next;
        const t0 = performance.now();
        try {
            next = new ReviewSession(nextTable.bytes);
        } catch (error) {
            throw new Error(message(error));
        }
        buildMs = Math.round(performance.now() - t0);
        table = nextTable;
        editStorageKey = storageKey();
        clipboard = null;
        clearTimeout(searchTimer);
        videoSpeed = 1;
        observationsOpen = false;
        viewerPanels.clear();
        viewerPanels.add("notes");
        facetQuery = {};
        facetOpen = {};
        storageFailed = false;
        tagRequest++;
        importedTags.clear();
        tagFields = [];
        el.tagsFields.classList.add("hidden");
        level = null;
        // A table Waxbill serves comes with its media; another table does not
        // keep them.
        if (table.source?.kind === "bridge") link = { kind: "remote", base: table.source.base, label: "Waxbill" };
        else if (link?.kind === "remote") link = null;
        if (!table.issueCounts) {
            table.issueCounts = JSON.parse(next.issue_counts_json());
            table.issuePreview = () => session.issue_preview_json();
        }
        build([], next);
    }
    render();
}

// Show the table's files afresh, from `next` or from a session read now at
// the current level. False, with the open session kept, if it cannot be read.
function build(edits, next = null) {
    if (!next) {
        const t0 = performance.now();
        try {
            next = new ReviewSession(table.bytes, level ?? undefined);
        } catch (error) {
            showError(message(error));
            return false;
        }
        buildMs = Math.round(performance.now() - t0);
    }
    if (viewing !== null) dismissViewer();
    copying?.controller?.abort();
    copying = null;
    exporting = null;
    renderCopy();
    renderExport();
    session?.free();
    session = next;
    filters = noFilters();
    selected = new Set();
    page = 0;
    focus = null;
    anchor = null;
    editor = null;
    note = null;
    clearError();
    const saved = edits.length ? JSON.stringify(edits) : readSaved();
    if (saved) {
        const dropped = session.replay_json(saved);
        const restored = session.edit_count();
        if (dropped || (restored && !edits.length)) {
            note = { kind: dropped ? "dropped" : "restored", n: dropped || restored,
                checkXmp: table.source?.writeView && JSON.parse(saved).some(edit => !["description", "attribute", "keywords"].includes(edit.op) && (edit.op !== "paste" || edit.snapshot.fields.some(f => ["rating", "individual", "species"].includes(f)))) };
        }
    }
    renderDatalists();
    refresh();
    relink();
    return true;
}

function showEmpty(text) {
    el.empty.textContent = text;
    el.empty.classList.remove("hidden");
    el.body.classList.add("hidden");
}

// Error messages from the model start with a code ("last-species: …").
function message(error) {
    const text = error && error.message ? error.message : String(error);
    const code = /^([a-z0-9-]+):/.exec(text)?.[1];
    const key = code && `err_${code.replace(/-/g, "_")}`;
    const translated = key ? t("review", key) : null;
    return translated && translated !== key ? translated : text;
}

// ---- saved edits ----------------------------------------------------------

// The same table read again (name, size, and a hash of its first and last
// 64 KiB) gets its edits back.
let editStorageKey;
function storageKey() {
    const bytes = table.bytes;
    let hash = 0x811c9dc5;
    const take = (from, to) => {
        for (let i = from; i < to; i++) {
            hash ^= bytes[i];
            hash = Math.imul(hash, 0x01000193) >>> 0;
        }
    };
    const span = 65536;
    take(0, Math.min(span, bytes.length));
    take(Math.max(span, bytes.length - span), bytes.length);
    return `${STORAGE_PREFIX}${table.name}:${bytes.length}:${hash.toString(16)}`;
}

function readSaved() {
    try {
        return localStorage.getItem(editStorageKey);
    } catch {
        return null;
    }
}

function save() {
    invalidateWriteback(table);
    try {
        if (session.edit_count()) {
            localStorage.setItem(editStorageKey, session.edits_json());
        } else {
            localStorage.removeItem(editStorageKey);
        }
        storageFailed = false;
    } catch {
        storageFailed = true;
    }
}

// ---- rendering --------------------------------------------------------------

export function applyText() {
    el.title.textContent = t("review", "title");
    el.copy.textContent = t("review", "copy");
    el.orderLabel.textContent = t("review", "order");
    for (const option of el.order.options) {
        option.textContent = t("review", `order_${option.value}`);
    }
    el.tagsOpen.textContent = t("review", "import_tags");
    el.tagsApply.textContent = t("review", "apply");
    document.getElementById("review-tags-column-label").textContent = t("review", "tag_column");
    el.undo.textContent = t("review", "undo");
    el.exportOpen.textContent = t("review", "export_open");
    el.keys.textContent = t("review", "keys");
    for (const button of el.views.querySelectorAll("[data-view]")) {
        button.textContent = t("review", `view_${button.dataset.view}`);
    }
    el.mediaLink.textContent = folderLabel();
    el.copyOpen.textContent = t("review", "copy_open");
    renderMediaStatus();
    renderRecall();
    renderCopy();
    renderExport();
    if (!table) el.empty.textContent = t("review", "empty");
    if (session) render();
}

// Run the filters again: the list order is fixed between refreshes so a file
// edited out of the filter stays in place (dimmed) instead of jumping away.
function refresh() {
    scrollReset = true;
    shown = Array.from(session.query(JSON.stringify(filters), order));
    // What is selected is what is shown: a batch edit never reaches a file
    // the filters now hide.
    const now = new Set(shown);
    selected = new Set([...selected].filter((i) => now.has(i)));
    if (!now.has(focus)) focus = null;
    if (!now.has(anchor)) anchor = null;
    page = Math.min(page, Math.max(0, Math.ceil(shown.length / PAGE_SIZE) - 1));
    render();
}

function render() {
    if (!session) return;
    el.empty.classList.add("hidden");
    el.body.classList.remove("hidden");
    const counts = JSON.parse(session.counts_json(JSON.stringify(filters)));
    renderSummary(counts);
    document.getElementById("rv-word-options").innerHTML = counts.keywords.slice(0, WORD_SUGGESTIONS)
        .map(([word]) => `<option value="${escAttr(word)}"></option>`).join("");
    renderFilters(el.filters, filters, counts, JSON.parse(session.deployment_source_json()),
        { facetLists, facetQuery, facetOpen }, fieldLabel, facetLabel);
    renderBatch();
    for (const button of el.views.querySelectorAll("[data-view]")) {
        button.setAttribute("aria-pressed", String(button.dataset.view === view));
    }
    el.grid.classList.toggle("hidden", view !== "grid");
    el.tableWrap.classList.toggle("hidden", view !== "table");
    if (view === "grid") {
        el.pager.classList.add("hidden");
        renderGrid();
    } else {
        renderList();
    }
    if (viewing !== null) renderViewer();
}

function renderSaveStatus() {
    el.undo.disabled = !session.edit_count();

    const warning = document.getElementById("review-storage-warning");
    warning.hidden = !storageFailed;
    warning.textContent = storageFailed ? t("review", "storage_failed") : "";
    const viewerWarning = el.viewerSide.querySelector(".rv-storage-warning");
    if (viewerWarning) {
        viewerWarning.hidden = warning.hidden;
        viewerWarning.textContent = warning.textContent;
    }
}

function renderSummary(counts) {
    const total = session.file_count();
    const changed = session.changed_count();
    const parts = [
        t("review", "summary", { shown: fmt(shown.length), total: fmt(total) }),
    ];
    if (changed) parts.push(t("review", "changed", { n: fmt(changed) }));
    el.summary.textContent = parts.join(" · ");
    const stale = shown.length - counts.total;
    if (stale > 0) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "link-button";
        button.dataset.action = "refresh";
        button.textContent = t("review", "refresh", { n: fmt(stale) });
        el.summary.append(" · ", button);
    }
    renderSaveStatus();
    el.note.innerHTML = "";
    el.note.classList.toggle("hidden", !note);
    if (note) {
        el.note.append(t("review", note.kind, { n: fmt(note.n) }));
        if (note.checkXmp) {
            el.note.append(" ", t("review", "writeback_unverified"));
        }
        if (note.kind === "restored") {
            const discard = document.createElement("button");
            discard.type = "button";
            discard.className = "link-button";
            discard.dataset.action = "discard";
            discard.textContent = t("review", "discard");
            el.note.append(" ", discard);
        }
    }
}

let searchTimer;
const fieldLabel = field => observationFields.includes(field) ? t("observation", field) :
    t("review", ({ individual: "col_individuals", changed: "changed_only", text: "description" })[field] || field);
function facetLabel(field, value) {
    return (field === "behavior" && knownBehaviors.has(value)) || observationChoices[field]?.includes(value)
        ? t("observation", value) : value;
}

let clipboard = null;
let film;
const filmTargets = new Set();
const pasteDialog = document.getElementById("rv-paste");

function annotationTargets() {
    if (viewing !== null) return filmTargets.size ? [...filmTargets] : [shown[viewing]];
    return selected.size ? [...selected] : focus == null ? [] : [focus];
}

const iconPaths = {
    prev: "M15 5l-7 7 7 7",
    next: "M9 5l7 7-7 7",
    close: "M6 6l12 12M18 6L6 18",
    copy: "M9 9h11v12H9z M15 6V3H4v12h2",
    paste: "M8 5H5v16h14V5h-3M9 3h6v4H9z M9 12h6M9 16h4",
    choose: "M6 9l6 6 6-6",
};

function viewerIcon(name) {
    return `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="${iconPaths[name]}"/></svg>`;
}

function annotationTools() {
    const set = viewing === null ? selected : filmTargets;
    let n = set.size || (viewing !== null || focus !== null ? 1 : 0);
    if (n > 1 && set.has(clipboard?.index)) n--;
    const button = (op, label, disabled = false) => {
        const icon = op === "choose" || (viewing !== null && op !== "clear");
        return `<button type="button" class="secondary" data-annotation="${op}" title="${escAttr(label)}"
            aria-label="${escAttr(label)}" ${disabled ? "disabled" : ""}>${icon ? viewerIcon(op) : ""}${op === "choose" ? "" : escHtml(label)}</button>`;
    };
    const multiple = viewing !== null && filmTargets.size;
    const pasteLabel = t("review", n > 1 || multiple ? "targets" : "paste_labels", { n: fmt(n) });
    return button("copy", t("review", "copy_labels"), viewing === null && (selected.size > 1 || n !== 1)) +
        (clipboard?.data.fields.length ? `<span class="rv-paste-actions">${button("paste", pasteLabel)}${button("choose", t("review", "choose_labels"))}</span>` : "") +
        (multiple ? button("clear", t("review", "clear_selection")) : "") +
        `<span class="rv-hint" role="status" title="${escAttr(clipboard?.status ?? "")}">${escHtml(clipboard?.status ?? "")}</span>`;
}

function refreshTools() {
    const tools = (viewing === null ? el.batch : el.viewerSide).querySelector("[data-tools]");
    if (tools) tools.innerHTML = annotationTools();
    else if (viewing === null && clipboard) {
        const status = el.batch.querySelector("[role=status]");
        if (status) status.textContent = status.title = clipboard.status;
    }
}

function annotate(op) {
    if (op === "clear") {
        filmTargets.clear();
        updateFilm();
        refreshTools();
        return;
    }
    let targets = annotationTargets();
    if (!targets.length || (viewing !== null && (!validCounts() || !saveNote()))) return;
    if (op === "copy") {
        if (viewing === null && targets.length !== 1) return;
        const record = viewing !== null ? viewerRecord() : JSON.parse(session.records_json(Uint32Array.of(targets[0])))[0];
        const data = snapshot(session, record, observationFields);
        let status = t("review", data.fields.length ? "copied_labels" : "empty_labels", { name: record.name });
        if (record.description_conflict) status += " · " + t("review", "skip_conflict");
        clipboard = { data, status, index: record.index };
        refreshTools();
        return;
    }
    if (!clipboard?.data.fields.length) return;
    if (targets.length > 1) targets = targets.filter(i => i !== clipboard.index);
    const data = clipboard.data;
    const apply = fields => {
        el.viewerSide.querySelector(".rv-edit-error")?.replaceChildren();
        el.batch.querySelector(".rv-batch-error")?.replaceChildren();
        const files = [];
        for (let i = 0; i < targets.length; i += 512) {
            files.push(...mediaOf(targets.slice(i, i + 512)));
        }
        const change = { op: "paste", files, snapshot: { ...data, fields } };
        let plan;
        try {
            plan = JSON.parse(session.paste_plan_json(JSON.stringify(change)));
        } catch (error) {
            editError(error);
            return;
        }
        if (plan.conflicts) {
            const lines = Object.entries(plan.fields).map(([field, n]) => fieldLabel(field) + "  " + fmt(n));
            const prompt = t("review", "overwrite_labels", { n: fmt(plan.conflicts), total: fmt(plan.changed) });
            if (!window.confirm([prompt, "", ...lines].join("\n"))) return;
        }
        if (!plan.changed || edit(change)) {
            clipboard.status = t("review", plan.changed ? "pasted_labels" : "batch_no_match", { n: fmt(plan.changed) });
            refreshTools();
        }
    };
    const defaults = data.fields.filter(f => f !== "rating");
    if (op === "choose" || !defaults.length) pasteOptions(pasteDialog, data.fields, fieldLabel, fmt(targets.length), apply);
    else apply(defaults);
}

function updateFilm() {
    film.update(shown.length, viewing, filmTargets);
}

function wireAnnotations() {
    const root = document.getElementById("rv-film");
    film = new Filmstrip(root, (start, end) =>
        JSON.parse(session.records_json(Uint32Array.from(shown.slice(start, end)))), thumbHtml,
        (paths, ready) => media.want(paths, thumbWidth(), ready));
    film.clear();
    el.section.addEventListener("click", event => {
        const action = event.target.closest("[data-annotation]");
        if (action) annotate(action.dataset.annotation);
    });
    root.onclick = event => {
        const button = event.target.closest("[data-frame]");
        if (!button) return;
        const pos = Number(button.dataset.frame);
        if (event.shiftKey) {
            if (!event.ctrlKey && !event.metaKey) filmTargets.clear();
            for (let i = Math.min(viewing, pos); i <= Math.max(viewing, pos); i++) filmTargets.add(shown[i]);
        } else if (event.ctrlKey || event.metaKey) {
            if (!filmTargets.delete(shown[pos])) filmTargets.add(shown[pos]);
        } else {
            stepViewer(pos - viewing);
            return;
        }
        updateFilm();
        refreshTools();
    };
}

function renderBatch() {
    if (copying?.phase === "idle") renderCopy(); // its scope follows the selection
    if (exporting) renderExport();
    // Always there, so selecting a file never moves the files below; while
    // files stay selected only the count changes, so a species being typed
    // survives the next click.
    if (!selected.size) {
        el.batch.classList.add("is-empty");
        el.batch.innerHTML = `<span role="status">${escHtml(t("review", "none_selected"))}</span>`;
        return;
    }
    const count = t("review", "selected", { n: fmt(selected.size) });
    if (!el.batch.classList.contains("is-empty") && el.batch.dataset.lang === currentLang) {
        el.batch.querySelector(".rv-batch-error").textContent = "";
        el.batch.querySelector(".rv-batch-count").textContent = count;
        if (viewing === null) refreshTools();
        return;
    }
    el.batch.classList.remove("is-empty");
    el.batch.dataset.lang = currentLang;
    el.batch.innerHTML = `
        <span class="rv-batch-count">${escHtml(count)}</span>
        <span class="rv-tools" data-tools>${annotationTools()}</span>
        <span class="rv-batch-group">
            <span class="rv-batch-label">${escHtml(t("review", "batch_rate"))}</span>
            ${[0, 1, 2, 3, 4, 5].map((r) => `<button type="button" class="secondary rv-batch-rate" data-action="batch-rate" data-value="${r}">${r === 0 ? escHtml(t("review", "rating_none")) : r}</button>`).join("")}
        </span>
        <details class="rv-species-actions">
            <summary>${fieldLabel("col_species")}</summary>
            <span class="rv-batch-group">
            <select class="rv-batch-op" aria-label="${escAttr(t("review", "col_species"))}">
                <option value="add_species">${escHtml(t("review", "batch_add_species"))}</option>
                <option value="rename_species">${escHtml(t("review", "batch_replace"))}</option>
                <option value="remove_species">${escHtml(t("review", "batch_remove"))}</option>
            </select>
            <input class="rv-batch-from" hidden list="rv-values-species" placeholder="${escAttr(t("review", "batch_from"))}" aria-label="${escAttr(t("review", "batch_from"))}">
            <input class="rv-batch-species" list="rv-values-species" placeholder="${escAttr(t("review", "col_species"))}" aria-label="${escAttr(t("review", "col_species"))}">
            <button type="button" class="secondary" data-action="batch-species">${escHtml(t("review", "apply"))}</button>
            </span>
        </details>
        <button type="button" class="link-button" data-action="clear-selection">${escHtml(t("review", "clear_selection"))}</button>
        <div class="rv-batch-error" role="alert"></div>`;
}

function renderList() {
    const start = page * PAGE_SIZE;
    const slice = Uint32Array.from(shown.slice(start, start + PAGE_SIZE));
    const records = JSON.parse(session.records_json(slice));
    const keeps = session.keeps(slice, JSON.stringify(filters));
    const allSelected = shown.length > 0 && shown.every((i) => selected.has(i));

    const head = `<thead><tr>
        <th class="rv-col-select"><input type="checkbox" data-action="select-all"${allSelected ? " checked" : ""} aria-label="${escAttr(t("review", "select_all", { n: fmt(shown.length) }))}" title="${escAttr(t("review", "select_all", { n: fmt(shown.length) }))}"></th>
        <th>${escHtml(t("review", "col_time"))}</th>
        <th>${escHtml(t("review", "col_file"))}</th>
        <th>${escHtml(t("review", "col_deployment"))}</th>
        <th>${escHtml(t("review", "col_species"))}</th>
        <th>${escHtml(t("review", "col_individuals"))}</th>
        <th>${escHtml(t("review", "col_rating"))}</th>
    </tr></thead>`;
    const rows = records.map((record, k) => row(record, keeps[k] === 1));
    el.list.innerHTML = `${head}<tbody>${rows.join("")}</tbody>`;

    const pages = Math.ceil(shown.length / PAGE_SIZE);
    el.pager.classList.toggle("hidden", pages <= 1);
    el.pager.innerHTML = `
        <button type="button" class="secondary" data-action="prev"${page === 0 ? " disabled" : ""}>${escHtml(t("review", "prev"))}</button>
        <span>${escHtml(t("review", "page", { from: fmt(shown.length ? start + 1 : 0), to: fmt(Math.min(start + PAGE_SIZE, shown.length)), n: fmt(shown.length) }))}</span>
        <button type="button" class="secondary" data-action="next"${page >= pages - 1 ? " disabled" : ""}>${escHtml(t("review", "next"))}</button>`;

    if (editor && viewing === null) {
        el.list.querySelector(".rv-add-input")?.select();
    }
}

function row(record, kept) {
    const i = record.index;
    const classes = [
        kept ? "" : "is-out",
        selected.has(i) ? "is-selected" : "",
        focus === i ? "is-focus" : "",
    ].filter(Boolean);
    const species = record.species.map((s) => chip("species", s, s)).join("");
    return `<tr data-i="${i}" class="${classes.join(" ")}">
        <td class="rv-col-select"><input type="checkbox" data-action="select"${selected.has(i) ? " checked" : ""} aria-label="${escAttr(record.name)}"></td>
        <td class="rv-time">${escHtml(record.datetime)}</td>
        <td class="rv-file">
            <span class="rv-name" title="${escAttr(record.media)}">${escHtml(record.name)}</span>
            ${record.video ? `<span class="tag">${escHtml(t("review", "video"))}</span>` : ""}
            ${record.changed ? `<span class="tag tag-accent">${escHtml(t("review", "edited"))}</span>` : ""}
            ${noteMark(record)}
            <span class="rv-folder">${escHtml(record.folder)}</span>
        </td>
        <td>${escHtml(record.deployment)}</td>
        <td class="rv-chips">${species}${adder(record, "species")}</td>
        <td class="rv-chips">${individualChips(record)}${adder(record, "individual")}</td>
        <td class="rv-rating">${stars(record)}</td>
    </tr>`;
}

// On a file with several species, each individual says whose it is.
function individualChips(record) {
    const several = record.species.length > 1;
    return record.individuals
        .map((ind) => {
            const of = record.pairs.filter((p) => p.individual === ind).map((p) => p.species).filter(Boolean);
            return chip("individual", ind, several && of.length ? `${ind} · ${of.join(", ")}` : ind);
        })
        .join("");
}

function chip(field, value, label) {
    const name = field === "species"
        ? `<button type="button" data-action="rename" data-field="species" data-value="${escAttr(value)}" title="${escAttr(t("review", "rename_tag", { value }))}" aria-label="${escAttr(t("review", "rename_tag", { value }))}">${escHtml(label)}</button>`
        : escHtml(label);
    return `<span class="rv-chip">${name}<button type="button" data-action="remove" data-field="${field}" data-value="${escAttr(value)}" aria-label="${escAttr(t("review", "remove", { value }))}">×</button></span>`;
}

function adder(record, field) {
    if (editor && editor.index === record.index && editor.field === field) {
        const choose =
            field === "individual" && record.species.length > 1
                ? `<select class="rv-add-species" aria-label="${escAttr(t("review", "col_species"))}">${record.species.map((s) => `<option>${escHtml(s)}</option>`).join("")}</select>`
                : "";
        const apply = editor.from === undefined ? "" :
            `<button type="button" class="secondary" data-action="save-tag">${escHtml(t("review", "apply"))}</button>`;
        return `<span class="rv-add-box"><input class="rv-add-input" list="rv-values-${field}" value="${escAttr(editor.from ?? "")}" aria-label="${escAttr(editor.from ? t("review", "rename_tag", { value: editor.from }) : t("review", "add"))}">${choose}${apply}</span>`;
    }
    return `<button type="button" class="rv-add" data-action="add" data-field="${field}" aria-label="${escAttr(t("review", "add"))}" title="${escAttr(t("review", "add"))}">+</button>`;
}

// The values each field already has in the table, for the add boxes'
// suggestions. They change only when the table or an edit does.
const knownValues = { species: new Set(), individual: new Set() };

function renderDatalists() {
    for (const field of ["species", "individual"]) {
        const id = `rv-values-${field}`;
        let list = document.getElementById(id);
        if (!list) {
            list = document.createElement("datalist");
            list.id = id;
            el.section.append(list);
        }
        const values = JSON.parse(session.values_json(field)).map(([v]) => v);
        knownValues[field] = new Set(values);
        if (field === "species") for (const tag of importedTags) knownValues[field].add(tag);
        list.innerHTML = [...knownValues[field]].map((v) => `<option value="${escAttr(v)}"></option>`).join("");
    }
}

function applyVocabulary() {
    const field = tagFields.find(([name]) => name === el.tagsColumn.value);
    if (!field) return;
    const before = knownValues.species.size;
    for (const tag of field[1]) importedTags.add(tag);
    renderDatalists();
    note = { kind: "imported_tags", n: knownValues.species.size - before };
    tagFields = [];
    el.tagsFields.classList.add("hidden");
    clearError();
    render();
}

async function loadVocabulary() {
    const file = el.tagsFile.files[0];
    if (!file) return;
    const request = ++tagRequest;
    tagFields = [];
    el.tagsFields.classList.add("hidden");
    el.tagsFile.value = "";
    try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (request !== tagRequest) return;
        tagFields = JSON.parse(vocabulary_json(bytes));
        const best = tagFields.map(([, values]) => values.filter((v) => knownValues.species.has(v)).length);
        el.tagsColumn.replaceChildren(...tagFields.map(([field, values]) => new Option(`${field} · ${values[0]}`, field)));
        el.tagsColumn.selectedIndex = best.indexOf(Math.max(...best));
        if (tagFields.length === 1) applyVocabulary();
        else el.tagsFields.classList.remove("hidden");
    } catch (error) {
        if (request === tagRequest) showError(message(error));
    }
}

function fmt(n) {
    return Number(n).toLocaleString();
}

// What the benchmark reports about the open table and its media.
function benchInfo() {
    const r = mediaReport;
    return {
        files: session?.file_count() ?? 0,
        rows: session?.row_count() ?? 0,
        buildMs,
        mediaFound: r?.kind === "linked" ? r.found : 0,
        linkMs: r?.ms ?? null, // a folder: finding the table's root in it, then checking every file
        media:
            r?.kind === "linked"
                ? `${media.sourceKind()} "${r.name}", ${r.found ?? "?"} of ${r.total} found`
                : "none linked",
    };
}

// ---- media ----------------------------------------------------------------------

function mediaPaths() {
    return JSON.parse(session.media_paths_json());
}

// Paths spread across the table, for finding where they sit in the folder.
function samplePaths(paths) {
    const step = Math.max(1, Math.floor(paths.length / 8));
    const picked = [];
    for (let i = 0; i < paths.length && picked.length < 8; i += step) picked.push(paths[i]);
    return picked;
}

async function chooseFolder() {
    if (!window.showDirectoryPicker) {
        openUploadPicker();
        return;
    }
    // A second click while the dialog is up throws "already active".
    if (pickerOpen) return;
    pickerOpen = true;
    try {
        const handle = await window.showDirectoryPicker({ id: "caracal-media", mode: "read" });
        recall = null;
        link = { kind: "folder", handle, label: handle.name };
        await linkFolder(handle);
    } catch (error) {
        if (error?.name === "AbortError" || /already active/i.test(error?.message || "")) return;
        // Refused for lack of a user gesture: the upload picker is laxer.
        if (error?.name === "SecurityError" || /user activation/i.test(error?.message || "")) {
            openUploadPicker();
            return;
        }
        showError(error.message || String(error));
    } finally {
        pickerOpen = false;
    }
}

// The browser lists the whole folder before `change` fires and nothing can be
// shown in between, so the warning goes up before the dialog opens.
function openUploadPicker() {
    mediaReport = { kind: "reading" };
    renderMediaStatus();
    el.folderInput.click();
}

async function linkFolder(handle) {
    const mine = ++linking;
    const paths = mediaPaths();
    mediaReport = { kind: "linking", name: handle.name };
    renderMediaStatus();
    const t0 = performance.now();
    let aligned;
    try {
        aligned = await media.linkFolder(handle, samplePaths(paths), (progress) => {
            if (mine !== linking) return;
            mediaReport = { kind: "searching", name: handle.name, n: progress.candidates };
            renderMediaStatus();
        });
    } catch {
        if (mine !== linking) return;
        media.forget();
        mediaReport = { kind: "not_found", name: handle.name, example: paths[0] || "" };
        afterLink();
        return;
    }
    const prefix = aligned.prefix || [];
    const label = [handle.name, ...prefix].join("/");
    if (mine !== linking) return;
    const t1 = performance.now();
    mediaReport = {
        kind: "linked",
        name: label,
        total: paths.length,
        found: null,
        missing: [],
        ambiguous: 0,
        shaky: aligned.hits < aligned.probes ? aligned : null,
        tied: aligned.tiedWith ? { n: aligned.tiedWith.length, path: label } : null,
    };
    // Queue the visible thumbnails before the worker enumerates directories.
    afterLink();
    let missing;
    try {
        ({ missing } = await media.check(paths));
    } catch {
        if (mine !== linking) return;
        mediaReport.checkFailed = true;
        renderMediaStatus();
        return;
    }
    if (mine !== linking) return;
    mediaReport.found = paths.length - missing.length;
    mediaReport.missing = missing;
    mediaReport.ms = { align: Math.round(t1 - t0), check: Math.round(performance.now() - t1) };
    if (mediaReport.found) media.rememberFolder(handle);
    renderMediaStatus();
}

function linkUpload(files, label) {
    linking++;
    const paths = mediaPaths();
    const picked = files.map((file) => file.webkitRelativePath || file.name);
    const matches = session.match_picked(JSON.stringify(picked));
    const byPath = new Map();
    const missing = [];
    const ambiguous = new Set();
    matches.forEach((m, i) => {
        if (m >= 0) byPath.set(paths[i], files[m]);
        else if (m === -2) ambiguous.add(paths[i]);
        else missing.push(paths[i]);
    });
    media.linkFiles(byPath, label, ambiguous);
    mediaReport = {
        kind: "linked",
        name: label,
        total: paths.length,
        found: byPath.size,
        missing,
        ambiguous: ambiguous.size,
        shaky: null,
        tied: null,
    };
    afterLink();
}

// Media from Waxbill on this computer. Waxbill may say which files are
// missing; if it cannot, each missing file shows on its own tile.
async function linkRemote(base) {
    const mine = ++linking;
    const paths = mediaPaths();
    media.linkRemote(base, "Waxbill", () => {
        if (mine !== linking) return;
        mediaReport = { kind: "bridge_lost" };
        renderMediaStatus();
        // Waxbill has closed: the folder this browser remembers takes over,
        // straight away if it may still be read, else offered as one click.
        link = null;
        recallFolder();
    });
    mediaReport = { kind: "linked", remote: true, name: "Waxbill", total: paths.length, found: null, missing: [], ambiguous: 0, shaky: null, tied: null };
    afterLink();
    let missing = null;
    try {
        ({ missing } = await media.check(paths));
    } catch {
        /* unreachable: the tiles say so */
    }
    if (mine !== linking || !missing || mediaReport.kind !== "linked") return;
    mediaReport = { ...mediaReport, found: paths.length - missing.length, missing };
    renderMediaStatus();
}

// A new table (or deployment level) keeps the folder already linked.
async function relink() {
    if (!link) return recallFolder();
    if (link.kind === "remote") await linkRemote(link.base);
    else if (link.kind === "folder") await linkFolder(link.handle);
    else linkUpload(link.files, link.label);
}

// The folder linked last time: linked straight away while the browser still
// allows reading it, else offered as one click (asking needs a click).
async function recallFolder() {
    if (!window.showDirectoryPicker) return;
    const handle = await media.rememberedFolder();
    if (!handle || link) return;
    let state;
    try {
        state = await handle.queryPermission({ mode: "read" });
    } catch {
        return;
    }
    if (link) return; // picked by hand meanwhile
    if (state === "granted") {
        link = { kind: "folder", handle, label: handle.name };
        await linkFolder(handle);
    } else if (state === "prompt") {
        recall = handle;
        renderRecall();
    }
}

async function useRecalled() {
    const handle = recall;
    recall = null;
    renderRecall();
    if (!handle) return;
    let state = "denied";
    try {
        state = await handle.requestPermission({ mode: "read" });
    } catch {
        /* treated as refused */
    }
    if (state !== "granted" || link) return;
    link = { kind: "folder", handle, label: handle.name };
    await linkFolder(handle);
}

function renderRecall() {
    const offer = recall && (!media.linked() || mediaReport?.kind === "bridge_lost");
    el.mediaRecall.classList.toggle("hidden", !offer);
    if (offer) el.mediaRecall.textContent = t("review", "media_recall", { name: recall.name });
}

function afterLink() {
    el.mediaLink.textContent = folderLabel();
    renderCopy();
    renderMediaStatus();
    renderRecall();
    clearViewerUrls();
    render();
}

// "Change media folder" only once a folder is linked; media from Waxbill
// come from no folder yet.
const folderLabel = () => t("review", ["folder", "upload"].includes(media.sourceKind()) ? "media_relink" : "media_link");

function renderMediaStatus() {
    const r = mediaReport;
    // Until the files are found, linking them is the next step: the row sits
    // where the files are, as a prompt. Once linked it is a status line above
    // the list.
    const prompt = !media.linked() || r?.kind === "not_found" || r?.kind === "bridge_lost";
    if (prompt && el.mediaRow.nextElementSibling !== el.batch) el.batch.before(el.mediaRow);
    if (!prompt && el.mediaRow.nextElementSibling !== el.bar) el.bar.before(el.mediaRow);
    el.mediaRow.classList.toggle("is-prompt", prompt);
    el.mediaStatus.classList.toggle("is-problem", !!r && (r.kind === "not_found" || r.kind === "bridge_lost" || (r.kind === "linked" && r.found !== null && r.found < r.total)));
    if (!r) {
        el.mediaStatus.textContent = t("review", "media_none");
        return;
    }
    if (r.kind !== "linked") {
        el.mediaStatus.textContent = t("review", `media_${r.kind}`, r);
        return;
    }
    if (!r.remote && r.found === null) {
        el.mediaStatus.textContent = t("review", r.checkFailed ? "media_unchecked" : "media_checking", r);
        el.mediaStatus.title = "";
        return;
    }
    let text = r.remote
        ? r.found === null
            ? t("review", "media_bridge", { total: fmt(r.total) })
            : t("review", "media_bridge_count", { found: fmt(r.found), total: fmt(r.total) })
        : t("review", "media_linked", { name: r.name, found: fmt(r.found), total: fmt(r.total) });
    if (r.missing.length) {
        const example = r.missing[0].split(/[\\/]/).slice(-2).join("/");
        text += t("review", "media_missing", { n: fmt(r.missing.length), example });
    }
    if (r.ambiguous) text += t("review", "media_ambiguous", { n: fmt(r.ambiguous) });
    if (r.tied) text += " " + t("review", "media_tied", r.tied);
    if (r.shaky) text += " " + t("review", "media_shaky", { hits: r.shaky.hits, probes: r.shaky.probes });
    el.mediaStatus.textContent = text;
    if (r.remote) {
        // A quieter second line: how long these media stay available.
        const keep = document.createElement("span");
        keep.className = "rv-media-keep";
        keep.textContent = t("review", "media_bridge_keep");
        el.mediaStatus.append(keep);
    }
    el.mediaStatus.title = r.missing.slice(0, 20).join("\n");
}

// ---- grid -----------------------------------------------------------------------

function thumbWidth() {
    const want = (grid?.tileWidth || TILE_MIN) * (window.devicePixelRatio || 1);
    return THUMB_WIDTHS.find((w) => w >= want) ?? THUMB_WIDTHS[THUMB_WIDTHS.length - 1];
}

function renderGrid() {
    if (!grid) {
        grid = new VirtualGrid(el.grid, {
            minTile: TILE_MIN,
            gap: TILE_GAP,
            meta: TILE_META,
            prepare: prepareTiles,
            render: tile,
            onRange: wantThumbs,
        });
    }
    if (scrollReset) {
        scrollReset = false;
        grid.setCount(shown.length);
    } else if (grid.count !== shown.length) {
        grid.setCount(shown.length, { keepScroll: true });
    } else {
        grid.update(true);
    }
}

function prepareTiles(from, to) {
    stopHover(); // its tile is about to be replaced
    prepared = new Map();
    const slice = Uint32Array.from(shown.slice(from, to));
    const records = JSON.parse(session.records_json(slice));
    const keeps = session.keeps(slice, JSON.stringify(filters));
    records.forEach((record, k) => {
        record.kept = keeps[k] === 1;
        prepared.set(from + k, record);
    });
}

function tile(pos) {
    const record = prepared.get(pos);
    if (!record) return "";
    const i = record.index;
    const classes = [
        "rv-tile",
        record.kept ? "" : "is-out",
        selected.has(i) ? "is-selected" : "",
        focus === i ? "is-focus" : "",
    ].filter(Boolean);
    const labels = [
        record.species.join(", ") || t("review", "none_species"),
        ...record.individuals,
    ].join(" · ");
    const when = record.datetime.slice(0, 16);
    return `<div class="${classes.join(" ")}" data-pos="${pos}" data-i="${i}">
        <div class="rv-thumb">${thumbHtml(record)}</div>
        <div class="rv-tile-meta">
            <div class="rv-tile-labels${record.species.length ? "" : " is-none"}" title="${escAttr(labels)}">${escHtml(labels)}</div>
            <div class="rv-tile-sub">${noteMark(record)}${escHtml([record.deployment, when].filter(Boolean).join(" · "))}${record.changed ? ` <span class="rv-tile-edited">${escHtml(t("review", "edited"))}</span>` : ""}</div>
            <div class="rv-tile-stars">${stars(record)}</div>
        </div>
    </div>`;
}

function thumbHtml(record) {
    const name = escHtml(record.name);
    if (!media.linked()) return `<span class="rv-thumb-note">${name}</span>`;
    const hit = media.cachedThumb(record.media, thumbWidth());
    if (hit?.url) {
        const badge = record.video ? `<span class="rv-thumb-badge">${escHtml(t("review", "video"))}</span>` : "";
        return `<img src="${hit.url}" alt="${name}" decoding="async">${badge}`;
    }
    if (hit?.error === "video") return `<span class="rv-thumb-note"><b>${escHtml(t("review", "video"))}</b>${name}</span>`;
    if (hit?.error) return `<span class="rv-thumb-note is-missing"><b>${escHtml(t("review", `thumb_${hit.error}`))}</b>${name}</span>`;
    return `<span class="rv-thumb-note is-pending">${name}</span>`;
}

function wantThumbs([from, to], [aheadFrom, aheadTo]) {
    if (viewing !== null || !media.linked()) return;
    const indices = shown.slice(from, aheadTo);
    if (!indices.length) return;
    const paths = JSON.parse(session.records_json(Uint32Array.from(indices))).map((r) => r.media);
    void aheadFrom; // on screen first: `paths` is already in that order
    media.want(paths, thumbWidth(), onThumb);
}

// A thumbnail arrived: redraw the picture of the tiles showing that file.
function onThumb(path) {
    if (view !== "grid") return;
    for (const [pos, record] of prepared) {
        if (record.media !== path) continue;
        if (hover?.video && hover.tile === grid.tileAt(pos)) continue; // playing
        const box = grid.tileAt(pos)?.querySelector(".rv-thumb");
        if (box) box.innerHTML = thumbHtml(record);
    }
}

function stars(record) {
    const rating = record.rating ?? 0;
    const buttons = [1, 2, 3, 4, 5]
        .map(
            (r) =>
                `<button type="button" class="rv-star${rating >= r ? " is-on" : ""}" data-action="rate" data-value="${r}" aria-label="${escAttr(t("review", "rate", { n: r }))}">★</button>`,
        )
        .join("");
    const rejected = record.rating === -1 ? `<span class="rv-rejected">${escHtml(t("review", "rating_rejected"))}</span>` : "";
    return buttons + rejected;
}

// Where the anchor is in the list, or null when it is not shown (filtered
// out, or another table): a Shift range then starts at the file clicked.
function anchorPos() {
    const pos = anchor === null ? -1 : shown.indexOf(anchor);
    return pos < 0 ? null : pos;
}

// Click: focus. Ctrl/Cmd-click: add or remove from the selection. Shift-click:
// select the range from the last clicked file.
// As in a file manager: a click selects that file alone, Ctrl (⌘) adds or
// removes one, Shift selects the run from the last file clicked (added to
// the selection with Ctrl as well).
function pickAt(pos, event) {
    const i = shown[pos];
    const toggle = event.ctrlKey || event.metaKey;
    focus = i;
    const from = event.shiftKey ? anchorPos() : null;
    if (from !== null) {
        if (!toggle) selected = new Set();
        const [a, b] = from < pos ? [from, pos] : [pos, from];
        for (let p = a; p <= b; p++) selected.add(shown[p]);
    } else if (toggle) {
        if (selected.has(i)) selected.delete(i);
        else selected.add(i);
        anchor = i;
    } else {
        selected = new Set([i]);
        anchor = i;
    }
    markSelection();
}

// Focus and selection change on every click and arrow key but only move marks
// on what is drawn, so they do not redraw the panel. A redraw between the two
// clicks of a double-click is also what kept the double-click from counting.
function markSelection() {
    for (const node of el.section.querySelectorAll(".rv-tile[data-i], tr[data-i]")) {
        const i = Number(node.dataset.i);
        node.classList.toggle("is-focus", focus === i);
        node.classList.toggle("is-selected", selected.has(i));
        const box = node.querySelector('input[data-action="select"]');
        if (box) box.checked = selected.has(i);
    }
    const all = el.list.querySelector('input[data-action="select-all"]');
    if (all && view === "table") all.checked = shown.length > 0 && selected.size >= shown.length && shown.every((i) => selected.has(i));
    renderBatch();
}

// The files only (rows or tiles, and the viewer), not the filters.
function renderItems() {
    if (viewing !== null) renderViewer();
    else if (view === "grid") renderGrid();
    else renderList();
}

// ---- hover to play --------------------------------------------------------------

// Resting the pointer on a video tile plays it in place, muted and looping.
// One at a time, and only after a moment, so sweeping across the grid does not
// start a read and a decode for every tile passed over.
const HOVER_DELAY = 300;
let hover = null; // { tile, timer, url, video }

function hoverTile(tile) {
    if (hover?.tile === tile) return;
    stopHover();
    if (!tile || !media.linked() || viewing !== null) return;
    const record = prepared.get(Number(tile.dataset.pos));
    if (!record?.video || !media.playable(record.media)) return;
    hover = { tile, timer: setTimeout(() => startHover(record), HOVER_DELAY) };
}

async function startHover(record) {
    const current = hover;
    let url;
    try {
        // Waxbill's clip plays from its URL, read as it plays.
        url = media.urlOf(record.media) ?? URL.createObjectURL(await media.fileOf(record.media));
    } catch {
        return; // missing: the tile already says so
    }
    if (hover !== current) {
        URL.revokeObjectURL(url);
        return;
    }
    const video = document.createElement("video");
    video.className = "rv-thumb-video";
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.src = url;
    current.url = url;
    current.video = video;
    current.tile.querySelector(".rv-thumb")?.append(video);
    video.play().catch(() => {}); // a codec it cannot play: the frame stays
}

function stopHover() {
    if (!hover) return;
    clearTimeout(hover.timer);
    hover.video?.remove();
    if (hover.url) URL.revokeObjectURL(hover.url);
    hover = null;
}

// ---- viewer ---------------------------------------------------------------------

function noteMark(record) {
    if (!record.description) return "";
    const label = escAttr(t("review", "description"));
    const preview = record.description.length > 120 ? record.description.slice(0, 120) + "…" : record.description;
    return `<span class="rv-note-mark" title="${escAttr(preview)}" aria-label="${label}">✎</span> `;
}

function saveNote(unify = false) {
    if (!noteDraft && !unify) return true;
    const record = viewerRecord();
    const draft = noteDraft ?? { text: record.description };
    if (!record.description_conflict && draft.text === (record.description ?? "").replace(/\r\n?/g, "\n")) {
        noteDraft = null;
        renderViewer();
        return true;
    }
    if (record.description_conflict && !window.confirm(t("review", "note_conflict"))) return false;
    noteDraft = null;
    if (edit({ op: "description", files: [record.media], text: draft.text })) return true;
    noteDraft = draft;
    return false;
}

function stopViewerMedia() {
    const video = el.viewerMedia.querySelector("video");
    if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
    }
    el.viewerMedia.replaceChildren();
}

function openViewer(pos) {
    clearTimeout(searchTimer);
    if (pos < 0 || pos >= shown.length) return;
    stopHover();
    media.want([], thumbWidth(), film.schedule);
    viewing = pos;
    focus = shown[pos];
    anchor = focus;
    editor = null;
    el.viewer.classList.remove("hidden");
    document.documentElement.classList.add("rv-viewer-open");
    const record = viewerRecord();
    renderViewer(record);
    if (!el.viewer.open) el.viewer.showModal();
    showViewerMedia(record);
}

/// Leaving the tab closes the viewer, which would otherwise keep the page from
/// scrolling.
export function leave() {
    return closeViewer();
}

function dismissViewer() {
    pasteDialog.close();
    film.clear();
    media.want([], thumbWidth(), film.schedule);
    filmTargets.clear();
    noteDraft = null;
    viewing = null;
    viewerToken++;
    el.viewer.close();
    el.viewer.classList.add("hidden");
    document.documentElement.classList.remove("rv-viewer-open");
    stopViewerMedia();
    clearViewerUrls();
}

function validCounts() {
    const invalid = el.viewerSide.querySelector('input[data-field=count][aria-invalid="true"]');
    if (!invalid) return true;
    invalid.closest("details").open = true;
    invalid.focus();
    return false;
}

function closeViewer() {
    if (viewing === null) return true;
    if (!validCounts() || !saveNote()) return false;
    dismissViewer();
    // Recount once, keeping the current order even when edits no longer match.
    render();
    if (view === "grid") grid?.reveal(shown.indexOf(focus));
    return true;
}

function stepViewer(delta) {
    if (viewing === null) return;
    const next = Math.max(0, Math.min(shown.length - 1, viewing + delta));
    if (next === viewing || !validCounts() || !saveNote()) return;
    filmTargets.clear();
    viewing = next;
    focus = shown[next];
    anchor = focus;
    editor = null;
    const record = viewerRecord();
    renderViewer(record);
    showViewerMedia(record);
}

function viewerRecord() {
    return JSON.parse(session.records_json(Uint32Array.of(shown[viewing])))[0];
}

const observationFields = ["count", "sex", "life_stage", "behavior"];
const behaviors = ["marking", "vigilance", "investigating", "resting", "feeding", "drinking",
    "social", "mating", "courtship", "parental_care", "grooming", "other"];
// Old tables retain their original, more specific labels.
const knownBehaviors = new Set([...behaviors, "walking", "running", "standing", "nursing"]);
const obsLabel = key => escHtml(t("observation", key));

function behaviorList(value) {
    const unique = new Map();
    for (const item of value.split("|").map(v => v.trim()).filter(Boolean)) {
        const key = item.toLowerCase();
        if (!unique.has(key)) unique.set(key, knownBehaviors.has(key) ? key : item);
    }
    return [...unique.values()];
}

function behaviorInputs(value) {
    const values = behaviorList(value);
    return values.map((v, i) => `<button type="button" class="secondary" data-remove-behavior="${i}">${knownBehaviors.has(v) ? obsLabel(v) : escHtml(v)} ×</button>`).join("") +
        `<select data-field="behavior" aria-label="${obsLabel("behavior")}"><option value="">+ ${obsLabel("behavior")}</option>
            ${behaviors.filter(v => !values.includes(v)).map(v => `<option value="${v}">${obsLabel(v)}</option>`).join("")}</select>`;
}

function observationPanel(record) {
    if (!record.species.length) return "";
    const open = observationsOpen;
    return `<details class="rv-observations" ${open ? "open" : ""}><summary>${obsLabel("title")} <small title="${escAttr(t("review", "export_changed_hint"))}">CSV</small></summary>
        ${open ? observationControls(record.index) : ""}</details>`;
}

const observationChoices = { sex: ["female", "male"], life_stage: ["adult", "subadult", "juvenile"] };

function observationButtons(field, value) {
    const choices = observationChoices[field];
    const selected = new Set(value.split("|").map(v => v.trim()).filter(Boolean).map(v =>
        choices.includes(v.toLowerCase()) ? v.toLowerCase() : v));
    const items = new Set([...choices, ...selected]);
    return `<div class="rv-choices rv-${field}" role="group" aria-label="${obsLabel(field)}">
        ${obsLabel(field)}
        <div class="rv-toggles">${[...items].map(v =>
            `<button type="button" class="secondary" data-field="${field}" value="${escAttr(v)}"
                aria-pressed="${selected.has(v)}">${choices.includes(v) ? obsLabel(v) : escHtml(v)}</button>`
        ).join("")}</div></div>`;
}

function observationControls(recordIndex) {
    const rows = JSON.parse(session.observations_json(recordIndex));
    return `${rows.map(({ pair, values: [count, sex, stage, behavior] }, index) => !pair.species ? "" :
            `<fieldset data-observation="${index}">
                <legend>${index + 1} · ${escHtml([pair.species, pair.individual].filter(Boolean).join(" / "))}</legend>
                <label>${obsLabel("count")}<input data-field="count" inputmode="numeric" value="${escAttr(count)}" aria-describedby="rv-count-${index}"><span id="rv-count-${index}" role="alert" hidden>${obsLabel("invalid_count")}</span></label>
                ${observationButtons("sex", sex)}
                ${observationButtons("life_stage", stage)}
                <div class="rv-behaviors">${behaviorInputs(behavior)}</div>
            </fieldset>`).join("")}
        <span class="rv-hint">${obsLabel("hint")}</span>`;
}

function changeObservation(control) {
    const record = viewerRecord();
    const index = Number(control.closest("[data-observation]").dataset.observation);
    const { pair, source, values } = JSON.parse(session.observations_json(record.index))[index];
    const field = control.dataset.field ?? "behavior";
    const previous = values[observationFields.indexOf(field)];
    let value = control.value.trim();
    if (observationChoices[field]) {
        const buttons = control.parentElement.querySelectorAll("button");
        value = [...buttons].filter(button => (button.getAttribute("aria-pressed") === "true") !== (button === control))
            .map(button => button.value).join("|");
    } else if (field === "behavior") {
        const list = behaviorList(previous);
        if (control.hasAttribute("data-remove-behavior")) list.splice(Number(control.dataset.removeBehavior), 1);
        else if (value) list.push(value);
        value = list.join("|");
    }
    if (field === "count") {
        const invalid = value !== previous && value !== "" &&
            (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 4294967295);
        control.setAttribute("aria-invalid", String(invalid));
        control.nextElementSibling.hidden = !invalid;
        if (invalid) return;
    }
    if (value === previous) return;
    if (!edit({ op: "attribute", files: [record.media], index, source, pair, field, value })) {
        renderViewer();
        return;
    }
    if (field === "behavior") control.closest(".rv-behaviors").innerHTML = behaviorInputs(value);
    else if (observationChoices[field]) {
        if (!observationChoices[field].includes(control.value)) control.remove();
        else control.setAttribute("aria-pressed", String(control.getAttribute("aria-pressed") !== "true"));
    } else control.defaultValue = control.value = value;
}

const viewerPanels = new Set();

function keywordChips(words) {
    return words.split("|").filter(Boolean).map((word, i) =>
        `<button type="button" class="secondary" data-remove-word="${i}">${escHtml(word)} ×</button>`
    ).join("");
}

function changeKeywords(input, remove = null) {
    const record = viewerRecord();
    const current = record.keywords ?? "";
    const words = new Map();
    for (const [i, word] of current.split("|").entries()) {
        if (word && i !== remove) words.set(word.toLowerCase(), word);
    }
    const additions = remove === null ? input.value.split("|").map(v => v.trim()).filter(Boolean) : [];
    for (const word of additions) words.set(word.toLowerCase(), word);
    const text = [...words.values()].join("|");
    if (text !== current && !edit({ op: "keywords", files: [record.media], text })) return;
    if (remove === null) {
        input.value = "";
        // Keep the current session's suggestions useful without recounting the table.
        const list = document.getElementById("rv-word-options");
        const known = new Set(Array.from(list.options, option => option.value.toLowerCase()));
        for (const key of new Set(additions.map(word => word.toLowerCase()))) {
            if (known.has(key)) continue;
            list.prepend(new Option(words.get(key), words.get(key)));
            if (list.options.length > WORD_SUGGESTIONS) list.lastElementChild.remove();
        }
    }
    el.viewerSide.querySelector(".rv-keyword-chips").innerHTML = keywordChips(text);
    el.viewerSide.querySelector(".rv-has-note").hidden = !text && !record.description;
}


function renderViewer(record = viewerRecord()) {
    const row = (label, value) =>
        `<div class="rv-viewer-row"><span class="rv-viewer-label">${escHtml(label)}</span>${value}</div>`;
    updateFilm();
    const nav = (action, disabled = false) => {
        const label = escAttr(t("review", "viewer_" + action));
        return `<button type="button" class="secondary" data-action="${action}" aria-label="${label}" title="${label}"${disabled ? " disabled" : ""}>${viewerIcon(action)}</button>`;
    };
    const position = t("review", "viewer_pos", { n: fmt(viewing + 1), total: fmt(shown.length) });
    el.viewerSide.innerHTML = `
        <div class="rv-viewer-head">
            ${nav("prev", viewing === 0)}
            <span class="rv-viewer-pos" title="${escAttr(position)}">${fmt(viewing + 1)} / ${fmt(shown.length)}</span>
            ${nav("next", viewing === shown.length - 1)}
            ${nav("close")}
        </div>
        <div class="rv-edit-error" role="alert"></div>
        <div class="rv-storage-warning rv-note" role="alert" ${storageFailed ? "" : "hidden"}>${storageFailed ? escHtml(t("review", "storage_failed")) : ""}</div>
        <h3 class="rv-viewer-name" id="rv-viewer-title">${escHtml(record.name)} <span class="tag tag-accent" ${record.changed ? "" : "hidden"}>${escHtml(t("review", "edited"))}</span></h3>
        <div class="rv-viewer-fields" data-i="${record.index}">
            ${row(t("review", "col_rating"), `<span class="rv-rating">${stars(record)}</span>`)}
            ${row(t("review", "col_species"), `<span class="rv-chips">${record.species.map((s) => chip("species", s, s)).join("")}${adder(record, "species")}</span>`)}
            <div class="rv-tools" data-tools>${annotationTools()}</div>
            <details class="rv-panel" data-panel="individuals" ${viewerPanels.has("individuals") ? "open" : ""}>
                <summary>${fieldLabel("col_individuals")}
                    <span class="rv-id-preview">${escHtml(record.individuals.join(", "))}</span>
                </summary>
                <div class="rv-chips">${individualChips(record)}${adder(record, "individual")}</div>
            </details>
            ${observationPanel(record)}
            <details class="rv-panel" data-panel="notes" ${viewerPanels.has("notes") || record.description_conflict || noteDraft ? "open" : ""}>
                <summary>${fieldLabel("notes_words")} <span class="rv-has-note" ${record.description || record.keywords ? "" : "hidden"}></span> <small title="${escAttr(t("review", "export_changed_hint"))}">CSV</small></summary>
            ${row(t("review", "description"), `
                <textarea class="rv-description" rows="2" aria-label="${escAttr(t("review", "description"))}" placeholder="${escAttr(t("review", "note_placeholder"))}"></textarea>
                ${record.description_conflict ? `<span class="rv-hint">${escHtml(t("review", "note_conflict_hint"))}
                    <button type="button" class="link-button" data-action="unify-note" ${noteDraft ? "hidden" : ""}>${escHtml(t("review", "unify_note"))}</button></span>` : ""}
                <div class="rv-note-actions" ${noteDraft ? "" : "hidden"}>
                    <button type="button" data-action="save-note">${escHtml(t("review", "apply"))}</button>
                    <button type="button" class="secondary" data-action="cancel-note">${escHtml(t("review", "note_cancel"))}</button>
                </div>`)}
            ${row(fieldLabel("keywords"), `<span class="rv-tools rv-keyword-chips">${keywordChips(record.keywords ?? "")}</span>
                <input class="rv-words" type="text" list="rv-word-options" aria-label="${fieldLabel("keywords")}" placeholder="${escAttr(fieldLabel("keyword_hint"))}">`)}
            </details>
            ${record.video ? row(t("review", "speed"), `<select class="rv-speed" aria-label="${escAttr(t("review", "speed"))}">${[...new Set([0.5, 1, 1.5, 2, 4, videoSpeed])].sort((a, b) => a - b).map(n => `<option value="${n}"${n === videoSpeed ? " selected" : ""}>${n}×</option>`).join("")}</select>`) : ""}
            <details class="rv-panel" data-panel="info" ${viewerPanels.has("info") ? "open" : ""}>
                <summary>${fieldLabel("file_info")}</summary>
            ${row(t("review", "col_time"), escHtml(record.datetime))}
            ${row(t("review", "col_deployment"), escHtml(record.deployment))}
            ${row(t("review", "folders"), escHtml(record.folder))}
            ${row(t("review", "path"), `<span class="rv-path">${escHtml(record.media)}</span> <button type="button" class="link-button" data-action="copy">${escHtml(t("review", "copy_path"))}</button>`)}
            </details>
            <details class="rv-panel" data-panel="view" ${viewerPanels.has("view") ? "open" : ""}>
                <summary>${fieldLabel("view_options")}</summary>
            <label>${fieldLabel("film")} <select class="rv-position">
                ${["bottom", "left", "off"].map(p => `<option value="${p}" ${film.position === p ? "selected" : ""}>${fieldLabel(p)}</option>`).join("")}
            </select></label>
                <p class="rv-hint">${escHtml(t("review", "viewer_keys"))}</p>
            </details>
        </div>`;
    document.getElementById("rv-film").title = fieldLabel("film_help");
    el.viewerSide.querySelector(".rv-description").value = noteDraft?.text ?? record.description ?? "";
    if (editor) el.viewerSide.querySelector(".rv-add-input")?.select();
}

async function showViewerMedia(record) {
    const token = ++viewerToken;
    stopViewerMedia();
    const neighbours = viewerNeighbours(record.media);
    const note = (text, path = "") => {
        const box = document.createElement("div");
        box.className = "rv-viewer-note";
        box.textContent = text;
        if (path) {
            const code = document.createElement("code");
            code.textContent = path;
            box.append(code);
        }
        el.viewerMedia.replaceChildren(box);
        el.viewerMedia.dataset.name = record.name;
    };
    if (!media.linked()) {
        note(t("review", "no_media"));
        return;
    }
    if (record.video && !media.playable(record.media)) {
        note(t("review", "cannot_play", { ext: record.name.split(".").pop().toUpperCase() }), record.media);
        return;
    }
    let url;
    try {
        url = await viewerUrl(record.media, record.video);
    } catch (error) {
        if (token !== viewerToken) return;
        if (error.message === "ambiguous") note(t("review", "media_ambiguous_file"), record.media);
        else if (error.message === "missing") note(t("review", media.sourceKind() === "remote" ? "media_bridge_missing_file" : "media_missing_file"), record.media);
        else if (error.message === "unreachable") note(t("review", "media_bridge_lost"), record.media);
        else note(t("review", "media_error", { error: error.message }), record.media);
        return;
    }
    if (!url || token !== viewerToken) return;
    if (record.video) {
        const video = document.createElement("video");
        video.controls = true;
        video.playsInline = true;
        video.defaultPlaybackRate = videoSpeed;
        video.src = url;
        video.playbackRate = videoSpeed;
        video.addEventListener("ratechange", () => {
            if (token !== viewerToken || video.readyState === 0) return;
            videoSpeed = video.playbackRate;
            const select = el.viewerSide.querySelector(".rv-speed");
            if (select) {
                if (![...select.options].some(o => Number(o.value) === videoSpeed))
                    select.add(new Option(videoSpeed + "×", videoSpeed));
                select.value = String(videoSpeed);
            }
        });
        video.addEventListener("error", () => {
            if (token === viewerToken) note(t("review", "cannot_play", { ext: record.name.split(".").pop().toUpperCase() }), record.media);
        });
        el.viewerMedia.replaceChildren(video);
        video.play().catch(error => {
            if (token !== viewerToken || error.name !== "NotAllowedError") return;
            video.muted = true;
            video.play().catch(() => {}); // Native controls remain available.
        });
        el.viewerMedia.dataset.name = record.name;
    } else {
        const img = document.createElement("img");
        img.alt = record.name;
        img.src = url;
        el.viewerMedia.replaceChildren(img);
        el.viewerMedia.dataset.name = record.name;
    }
    preloadNeighbours(token, neighbours);
}

// Store the pending read too. A click can reach a neighbour before its
// preload finishes, especially when the source is a remote folder.
function viewerUrl(path, video = false) {
    const cached = viewerUrls.get(path);
    if (cached) return cached;
    const stream = video && media.urlOf(path);
    const pending = (stream ? media.probe(path) : media.fileOf(path)).then(file => {
        if (viewerUrls.get(path) !== pending) return null;
        return stream || URL.createObjectURL(file);
    }, error => {
        if (viewerUrls.get(path) === pending) viewerUrls.delete(path);
        throw error;
    });
    viewerUrls.set(path, pending);
    return pending;
}

function clearViewerUrls(keep = new Set()) {
    for (const [path, pending] of viewerUrls) {
        if (keep.has(path)) continue;
        viewerUrls.delete(path);
        pending.then(url => {
            if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
        }, () => {}); // The reader already handles missing files.
    }
}

function viewerNeighbours(currentPath) {
    const around = [viewing - 1, viewing + 1].filter((p) => p >= 0 && p < shown.length);
    const records = JSON.parse(session.records_json(Uint32Array.from(around.map((p) => shown[p]))));
    clearViewerUrls(new Set([currentPath, ...records.map(r => r.media)]));
    return records;
}

async function preloadNeighbours(token, records) {
    for (const record of records) {
        if (token !== viewerToken || record.video || viewerUrls.has(record.media)) continue;
        try {
            const url = await viewerUrl(record.media);
            if (!url || token !== viewerToken) return;
            const img = new Image();
            img.src = url;
            await img.decode();
        } catch {
            /* shown as an error when it is opened */
        }
    }
}

// ---- edits --------------------------------------------------------------------

function editError(error) {
    const local = viewing !== null ? el.viewerSide.querySelector(".rv-edit-error") : el.batch.querySelector(".rv-batch-error");
    if (local) local.textContent = message(error);
    else showError(message(error));
}

function edit(change) {
    try {
        session.apply(JSON.stringify(change));
    } catch (error) {
        editError(error);
        return false;
    }
    el.viewerSide.querySelector(".rv-edit-error")?.replaceChildren();
    clearError();
    afterEdit(change.op);
    return true;
}

// Save immediately. The modal owns interaction until closeViewer() refreshes
// the background grid, facets, keyword suggestions and export controls.
function afterEdit(op) {
    note = null;
    save();
    if (!["attribute", "keywords", "description", "rating"].includes(op)) renderDatalists();
    if (viewing === null) return render();

    renderSaveStatus();
    const record = viewerRecord();
    el.viewerSide.querySelector(".rv-viewer-name .tag").hidden = !record.changed;
    // Attribute and keyword controls update in place in their own handlers.
    if (op === "attribute" || op === "keywords") return;
    if (op === "rating") {
        const rating = el.viewerSide.querySelector(".rv-rating");
        for (const star of rating.querySelectorAll(".rv-star")) {
            star.classList.toggle("is-on", Number(star.dataset.value) <= record.rating);
        }
        rating.querySelector(".rv-rejected")?.remove();
        return;
    }
    if (op === "description" && !el.viewerSide.querySelector('[data-action="unify-note"]')) {
        el.viewerSide.querySelector(".rv-note-actions").hidden = true;
        el.viewerSide.querySelector(".rv-description").value = record.description ?? "";
        el.viewerSide.querySelector(".rv-has-note").hidden = !record.description && !record.keywords;
        return;
    }
    renderViewer(record);
}

function mediaOf(indices) {
    return JSON.parse(session.records_json(Uint32Array.from(indices))).map((r) => r.media);
}

function knownValue(field, value) {
    return knownValues[field].has(value);
}

// A value the table has never used is easy to mistype; ask once.
function confirmNew(field, value) {
    return knownValue(field, value) || window.confirm(t("review", "new_value", { value }));
}

function rate(indices, rating) {
    edit({ op: "rating", files: mediaOf(indices), rating });
}

function commitEditor(box) {
    const value = box?.querySelector(".rv-add-input")?.value.trim();
    const species = box?.querySelector(".rv-add-species")?.value;
    const { index, field, from } = editor;
    editor = null;
    if (!value || value === from) {
        renderItems();
        return;
    }
    if (!confirmNew(field, value)) {
        renderItems();
        return;
    }
    const files = mediaOf([index]);
    if (from !== undefined) edit({ op: "rename_species", files, from, to: value });
    else if (field === "species") edit({ op: "add_species", files, species: value });
    else edit({ op: "add_individual", files, individual: value, species: species ?? null });
}

// ---- copying media into a folder ----------------------------------------------
// Flat, each file named by its tags (copy_name.rs, review-copy.js). The ticked
// files when there are any, otherwise every file shown.

function copyScope() {
    if (!selected.size) return { kind: "shown", indices: shown };
    const inView = shown.filter((i) => selected.has(i));
    const seen = new Set(inView);
    return { kind: "selected", indices: [...inView, ...[...selected].filter((i) => !seen.has(i))] };
}

const copyWhy = (why) =>
    ({ missing: t("review", "thumb_missing"), ambiguous: t("review", "thumb_ambiguous"), unreachable: t("review", "thumb_unreachable") })[why] ?? why;

function renderCopy() {
    const canWrite = typeof window.showDirectoryPicker === "function";
    el.copyOpen.disabled = !canWrite || !media.linked() || copying !== null;
    el.copyOpen.title = !canWrite ? t("review", "copy_unsupported") : media.linked() ? "" : t("review", "copy_unlinked");
    el.copyPanel.classList.toggle("hidden", !copying);
    if (!copying) {
        delete el.copyPanel.dataset.phase;
        return;
    }
    const button = (action, label, secondary = true) =>
        `<button type="button" class="${secondary ? "secondary" : ""}" data-action="${action}">${escHtml(t("review", label))}</button>`;
    if (copying.phase === "idle") {
        const scope = copyScope();
        const n = scope.indices.length;
        const examples = n ? JSON.parse(session.copy_names_json(Uint32Array.from(scope.indices.slice(0, 3)))) : [];
        el.copyPanel.innerHTML = `
            <p>${escHtml(n ? t("review", scope.kind === "selected" ? "copy_selected" : "copy_shown", { n: fmt(n) }) : t("review", "copy_none"))}</p>
            ${examples.length ? `<p class="rv-hint">${escHtml(t("review", "copy_example"))}</p>
            <ul class="rv-copy-names">${examples.map((e) => `<li><code>${escHtml(e.name)}</code></li>`).join("")}</ul>` : ""}
            <p class="rv-hint">${escHtml(t("review", "copy_note"))}</p>
            <div class="rv-copy-buttons">${n ? button("copy-start", "copy_start", false) : ""}${button("copy-close", "copy_close")}</div>`;
        return;
    }
    const phase = el.copyPanel.dataset.phase;
    el.copyPanel.dataset.phase = copying.phase;
    if (copying.phase === "running") {
        const { done } = copying.progress;
        const line = t("review", "copy_running", { folder: copying.folder, done: fmt(done), total: fmt(copying.total) });
        // Updated in place, so the Cancel button stays under the pointer.
        if (phase === "running") {
            el.copyPanel.querySelector("p").textContent = line;
            el.copyPanel.querySelector("progress").value = done;
            return;
        }
        el.copyPanel.innerHTML = `
            <p>${escHtml(line)}</p>
            <progress max="${copying.total}" value="${done}"></progress>
            <div class="rv-copy-buttons">${button("copy-cancel", "copy_cancel")}</div>`;
        return;
    }
    const r = copying.result;
    const counts = { folder: copying.folder, copied: fmt(r.copied), total: fmt(copying.total), done: fmt(r.copied + r.already + r.failed.length) };
    let text = t("review", r.cancelled ? "copy_cancelled" : "copy_done", counts);
    if (r.already) text += " " + t("review", "copy_already", { n: fmt(r.already) });
    if (r.failed.length) text += " " + t("review", "copy_failed", { n: fmt(r.failed.length) });
    const listed = r.failed.slice(0, 20);
    el.copyPanel.innerHTML = `
        <p>${escHtml(text)}</p>
        ${listed.length ? `<ul class="rv-copy-names">${listed.map((f) => `<li title="${escAttr(f.media)}"><code>${escHtml(f.media.split(/[\\/]/).slice(-2).join("/"))}</code> — ${escHtml(copyWhy(f.why))}</li>`).join("")}
            ${r.failed.length > listed.length ? `<li>${escHtml(t("review", "copy_more", { n: fmt(r.failed.length - listed.length) }))}</li>` : ""}</ul>` : ""}
        <div class="rv-copy-buttons">${button("copy-close", "copy_close")}</div>`;
}

async function startCopy() {
    const { indices } = copyScope();
    if (!indices.length) return;
    let dir;
    try {
        dir = await window.showDirectoryPicker({ id: "caracal-copy", mode: "readwrite" });
    } catch (error) {
        if (error?.name !== "AbortError") showError(error.message || String(error));
        return;
    }
    const entries = JSON.parse(session.copy_names_json(Uint32Array.from(indices)));
    const controller = new AbortController();
    const run = { phase: "running", controller, folder: dir.name, total: entries.length, progress: { done: 0 } };
    copying = run;
    renderCopy();
    let result;
    try {
        copyModule ??= await import("./review-copy.js");
        result = await copyModule.copyFiles(dir, entries, {
            signal: controller.signal,
            onProgress: (progress) => {
                if (copying !== run) return;
                run.progress = progress;
                renderCopy();
            },
        });
    } catch (error) {
        // The folder could not be read or written at all.
        result = { copied: 0, already: 0, failed: [{ media: dir.name, name: "", why: error?.message || String(error) }], cancelled: controller.signal.aborted };
    }
    if (copying !== run) return;
    copying = { phase: "done", folder: dir.name, total: entries.length, result };
    renderCopy();
}

// ---- export -------------------------------------------------------------------
// One button, one panel: which files go into the table, with the counts, and
// what serval xmp write will make of it.

function exportChoices() {
    const changed = session.changed_count();
    const choices = [{ value: "changed", label: t("review", "export_changed", { n: fmt(changed) }), hint: t("review", "export_changed_hint"), n: changed }];
    if (selected.size) choices.push({ value: "selected", label: t("review", "export_selected", { n: fmt(selected.size) }), n: selected.size });
    choices.push({ value: "shown", label: t("review", "export_shown", { n: fmt(shown.length) }), n: shown.length });
    choices.push({ value: "all", label: t("review", "export_all", { n: fmt(session.file_count()) }), n: session.file_count() });
    return choices;
}

function renderExport() {
    el.exportPanel.classList.toggle("hidden", !exporting || !session);
    if (!exporting || !session) return;
    const choices = exportChoices();
    const usable = choices.filter((c) => c.n > 0);
    // What was picked stays picked while it can be; otherwise the changed
    // files when there are any, else the selection, else what is shown.
    if (!usable.some((c) => c.value === exporting.choice)) exporting.choice = usable[0]?.value ?? null;
    el.exportPanel.innerHTML = `
        <p>${escHtml(t("review", "export_lead"))}</p>
        <div class="rv-export-choices" role="radiogroup">${choices.map((c) => `
            <label class="rv-export-choice${c.n ? "" : " is-none"}">
                <input type="radio" name="rv-export" value="${c.value}"${c.value === exporting.choice ? " checked" : ""}${c.n ? "" : " disabled"}>
                <span>${escHtml(c.label)}${c.hint ? `<span class="rv-hint-inline"> · ${escHtml(c.hint)}</span>` : ""}</span>
            </label>`).join("")}
        </div>
        <p class="rv-hint">${escHtml(t("review", "export_note"))}</p>
        <div class="rv-copy-buttons">
            <button type="button" data-action="export-download"${exporting.choice ? "" : " disabled"}>${escHtml(t("review", "export_download"))}</button>
            <button type="button" class="secondary" data-action="export-close">${escHtml(t("review", "copy_close"))}</button>
        </div>`;
    if (table.source?.writeView) renderWriteback(el.exportPanel, table, session, currentLang);
}

function downloadExport() {
    const choice = exporting?.choice;
    if (choice === "changed") exportTable({ scope: "changed" }, "changed");
    else if (choice === "all") exportTable({ scope: "all" }, "edited");
    else if (choice === "selected") exportTable({ scope: "some", files: copyScope().indices }, "selection");
    else if (choice === "shown") exportTable({ scope: "some", files: shown }, "shown");
}

function exportTable(scope, suffix) {
    const bytes = session.export(JSON.stringify(scope));
    const base = table.name.replace(/\.csv$/i, "");
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const url = URL.createObjectURL(new Blob([bytes], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${base}_${suffix}_${day}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- events -------------------------------------------------------------------

function wire() {
    wireAnnotations();
    el.order.addEventListener("change", () => {
        order = el.order.value;
        page = 0;
        refresh();
    });
    el.tagsOpen.addEventListener("click", () => el.tagsFile.click());
    el.tagsFile.addEventListener("change", loadVocabulary);
    el.tagsApply.addEventListener("click", applyVocabulary);
    el.undo.addEventListener("click", undo);
    // One panel at a time: opening one closes the other (unless it is copying).
    el.exportOpen.addEventListener("click", () => {
        exporting = exporting ? null : { choice: null };
        if (exporting && copying?.phase !== "running") copying = null;
        renderCopy();
        renderExport();
    });
    el.copyOpen.addEventListener("click", () => {
        copying = { phase: "idle" };
        exporting = null;
        renderCopy();
        renderExport();
    });
    el.exportPanel.addEventListener("change", (event) => {
        if (event.target.name === "rv-export" && exporting) exporting.choice = event.target.value;
    });
    el.section.addEventListener("click", (event) => {
        const action = event.target.closest("[data-action]")?.dataset.action;
        if (action === "copy-start") startCopy();
        if (action === "export-download") downloadExport();
        if (action === "export-close") {
            exporting = null;
            renderExport();
        }
        if (action === "copy-cancel") copying?.controller?.abort();
        if (action === "copy-close") {
            copying = null;
            renderCopy();
        }
        if (action === "refresh") refresh();
        if (action === "discard") {
            session.replay_json("[]");
            note = null;
            save();
            renderDatalists();
            refresh();
        }
    });

    document.getElementById("rv-active").onclick = event => {
        const chip = event.target.closest("[data-clear]");
        if (!chip) return;
        const key = chip.dataset.clear;
        if (Array.isArray(filters[key])) filters[key].splice(Number(chip.dataset.at), 1);
        else filters[key] = noFilters()[key];
        page = 0;
        refresh();
    };
    el.filters.addEventListener("change", (event) => {
        const target = event.target;
        if (target.dataset.facet) {
            const facet = target.dataset.facet;
            const value = facet === "ratings" ? Number(target.dataset.value) : facetLists[facet][Number(target.dataset.value)];
            const list = filters[facet];
            const at = list.indexOf(value);
            if (target.checked && at < 0) list.push(value);
            if (!target.checked && at >= 0) list.splice(at, 1);
        } else if (target.dataset.limit) {
            if (!target.validity.valid) return target.reportValidity();
            filters[target.dataset.limit] = target.value === "" ? null : Number(target.value);
        } else if (target.dataset.action === "has-note") {
            filters.has_note = [null, true, false][target.selectedIndex];
        } else if (target.dataset.action === "media-type") {
            filters.video = target.value === "all" ? null : target.value === "videos";
        } else if (target.dataset.date) {
            filters[target.dataset.date] = target.value;
        } else if (target.dataset.action === "changed-only") {
            filters.changed = target.checked;
        } else if (target.dataset.action === "level") {
            const edits = JSON.parse(session.edits_json());
            const was = level;
            level = Number(target.value);
            if (!build(edits)) {
                level = was;
                render();
            }
            return;
        } else {
            return;
        }
        page = 0;
        refresh();
    });
    el.filters.addEventListener("input", (event) => {
        const facet = event.target.dataset.search;
        if (!facet) return;
        if (facet === "notes") {
            clearTimeout(searchTimer);
            if (!event.isComposing) searchTimer = setTimeout(() => {
                if (viewing !== null || !event.target.isConnected) return;
                filters.text = event.target.value;
                page = 0;
                refresh();
            }, 180);
            return;
        }
        facetQuery[facet] = event.target.value;
        render();
    });
    el.filters.addEventListener("click", (event) => {
        const button = event.target.closest("[data-action]");
        if (!button) return;
        if (button.dataset.action === "facet-more") {
            facetOpen[button.dataset.facet] = !facetOpen[button.dataset.facet];
            render();
            return;
        }
        if (button.dataset.action === "clear-filters") {
            clearTimeout(searchTimer);
            filters = noFilters();
            facetQuery = {};
            facetOpen = {};
        } else {
            return;
        }
        page = 0;
        refresh();
    });

    el.batch.addEventListener("input", () => {
        el.batch.querySelector(".rv-batch-error").textContent = "";
    });
    el.batch.addEventListener("change", event => {
        if (!event.target.matches(".rv-batch-op")) return;
        const op = event.target.value;
        el.batch.querySelector(".rv-batch-from").hidden = op !== "rename_species";
        const input = el.batch.querySelector(".rv-batch-species");
        input.value = "";
        input.placeholder = t("review", op === "rename_species" ? "batch_to" : "col_species");
        input.setAttribute("aria-label", input.placeholder);
        el.batch.querySelector(".rv-batch-from").value = "";
    });
    el.batch.addEventListener("click", (event) => {
        const button = event.target.closest("[data-action]");
        if (!button) return;
        const indices = [...selected];
        if (button.dataset.action === "batch-rate") rate(indices, Number(button.dataset.value));
        if (button.dataset.action === "batch-species") {
            const feedback = el.batch.querySelector(".rv-batch-error");
            feedback.textContent = "";
            const value = el.batch.querySelector(".rv-batch-species").value.trim();
            const op = el.batch.querySelector(".rv-batch-op").value;
            const from = el.batch.querySelector(".rv-batch-from").value.trim();
            if (!value || (op === "rename_species" && !from)) {
                el.batch.querySelector(op === "rename_species" && !from ? ".rv-batch-from" : ".rv-batch-species").focus();
                return;
            }
            let files;
            if (op === "remove_species") {
                const plan = JSON.parse(session.removal_plan_json(Uint32Array.from(indices), value));
                if (plan.count) {
                    const lines = plan.blocked.map(([file, reason]) =>
                        file + " · " + t("review", reason.startsWith("last-species:") ? "only_species" : "only_individual"));
                    feedback.textContent = [t("review", "batch_blocked", { n: fmt(plan.count) }), ...lines].join("\n");
                    return;
                }
                files = plan.files;
            } else {
                const records = JSON.parse(session.records_json(Uint32Array.from(indices)));
                files = records.filter(r => op === "add_species" ? !r.species.includes(value)
                    : from !== value && r.species.includes(from)).map(r => r.media);
            }
            if (!files.length) {
                feedback.textContent = t("review", "batch_no_match");
                return;
            }
            if (op !== "remove_species" && !confirmNew("species", value)) return;
            if (op !== "add_species" && !window.confirm(t("review", "batch_confirm", {
                n: fmt(files.length), total: fmt(indices.length),
                action: op === "rename_species" ? from + " → " + value : t("review", "batch_remove") + " " + value,
            }))) return;
            edit(op === "rename_species" ? { op, files, from, to: value } : { op, files, species: value });
        }
        if (button.dataset.action === "clear-selection") {
            selected = new Set();
            markSelection();
        }
    });

    el.list.addEventListener("click", (event) => {
        const tr = event.target.closest("tr[data-i]");
        const control = event.target.closest("[data-action]");
        if (control?.dataset.action === "select-all") {
            const all = shown.every((i) => selected.has(i));
            selected = all ? new Set() : new Set(shown);
            markSelection();
            return;
        }
        if (!tr) return;
        const i = Number(tr.dataset.i);
        if (control) {
            focus = i;
            recordAction(i, control);
        } else {
            pickAt(shown.indexOf(i), event);
        }
    });
    el.list.addEventListener("dblclick", (event) => {
        const tr = event.target.closest("tr[data-i]");
        if (tr && !event.target.closest("[data-action], .rv-add-box")) openViewer(shown.indexOf(Number(tr.dataset.i)));
    });
    el.grid.addEventListener("click", (event) => {
        const tile = event.target.closest(".rv-tile");
        if (!tile) {
            if (selected.size && !(event.ctrlKey || event.metaKey || event.shiftKey)) {
                selected = new Set();
                markSelection();
            }
            return;
        }
        const control = event.target.closest("[data-action]");
        if (control) {
            focus = Number(tile.dataset.i);
            recordAction(focus, control);
        } else {
            pickAt(Number(tile.dataset.pos), event);
        }
    });
    el.grid.addEventListener("pointerover", (event) => hoverTile(event.target.closest(".rv-tile")));
    el.grid.addEventListener("pointerleave", stopHover);
    el.grid.addEventListener("dblclick", (event) => {
        const tile = event.target.closest(".rv-tile");
        if (tile && !event.target.closest("[data-action]")) openViewer(Number(tile.dataset.pos));
    });
    el.viewer.addEventListener("cancel", event => {
        event.preventDefault();
        closeViewer();
    });
    el.viewerSide.addEventListener("toggle", event => {
        const panel = event.target;
        if (!panel.isConnected) return;
        if (panel.dataset.panel) {
            if (panel.open) viewerPanels.add(panel.dataset.panel);
            else viewerPanels.delete(panel.dataset.panel);
            return;
        }
        if (!panel.matches(".rv-observations")) return;
        observationsOpen = panel.open;
        if (panel.open && panel.childElementCount === 1) {
            panel.insertAdjacentHTML("beforeend", observationControls(shown[viewing]));
        }
    }, true);
    el.viewerSide.addEventListener("input", event => {
        if (!event.target.matches(".rv-description")) return;
        const original = viewerRecord().description ?? "";
        const text = event.target.value.trim() ? event.target.value : "";
        noteDraft = text === original.replace(/\r\n?/g, "\n") ? null : { text };
        const unify = el.viewerSide.querySelector('[data-action="unify-note"]');
        if (unify) unify.hidden = !!noteDraft;
        el.viewerSide.querySelector(".rv-note-actions").hidden = !noteDraft;
    });
    // Keep focus on the draft. Otherwise blur commits the input before the
    // chip receives its click and replaces the button under the pointer.
    el.viewerSide.addEventListener("pointerdown", event => {
        if (event.target.matches("[data-remove-word]") && document.activeElement?.matches(".rv-words")) {
            event.preventDefault();
        }
    });
    el.viewerSide.addEventListener("change", event => {
        if (event.target.matches("input[data-field=count], select[data-field=behavior]")) return changeObservation(event.target);
        if (event.target.matches(".rv-position")) {
            film.move(event.target.value);
            filmTargets.clear();
            media.want([], thumbWidth(), film.schedule);
            updateFilm();
            refreshTools();
            event.target.blur();
            return;
        }
        if (event.target.matches(".rv-words")) return changeKeywords(event.target);
        if (!event.target.matches(".rv-speed")) return;
        videoSpeed = Number(event.target.value);
        const video = el.viewerMedia.querySelector("video");
        if (video) video.playbackRate = videoSpeed;
        event.target.blur();
    });
    el.viewerSide.addEventListener("click", (event) => {
        if (event.target.matches("[data-remove-word]")) {
            return changeKeywords(el.viewerSide.querySelector(".rv-words"), Number(event.target.dataset.removeWord));
        }
        if (event.target.matches("[data-remove-behavior], .rv-choices button")) return changeObservation(event.target);
        const control = event.target.closest("[data-action]");
        if (!control) return;
        const action = control.dataset.action;
        if (!validCounts()) return;
        if (action === "prev") stepViewer(-1);
        else if (action === "next") stepViewer(1);
        else if (action === "close") closeViewer();
        else if (action === "save-note") saveNote();
        else if (action === "unify-note") saveNote(true);
        else if (action === "cancel-note") {
            noteDraft = null;
            renderViewer();
        }
        else if (action === "copy") copyPath(control);
        else recordAction(Number(el.viewerSide.querySelector("[data-i]").dataset.i), control);
    });
    el.section.addEventListener("keydown", (event) => {
        // Escape belongs to the active editor before the native dialog.
        if (event.isComposing) {
            if (event.key === "Escape") event.preventDefault();
            return;
        }
        if (event.target.matches(".rv-words") && ["Escape", "Enter"].includes(event.key)) {
            event.preventDefault();
            if (event.key === "Enter") changeKeywords(event.target);
            else {
                event.target.value = "";
                event.target.blur();
            }
            return;
        }
        if (event.key === "Escape" && event.target.matches(".rv-description")) {
            event.preventDefault();
            event.target.blur();
            return;
        }
        if (event.target.matches("[data-field=count]")) {
            if (event.key === "Enter") {
                event.preventDefault();
                changeObservation(event.target);
                if (event.target.getAttribute("aria-invalid") !== "true") event.target.blur();
            } else if (event.key === "Escape") {
                event.preventDefault();
                event.target.value = event.target.defaultValue;
                event.target.blur();
                changeObservation(event.target);
            }
            return;
        }
        if (event.key === "Enter" && event.target.matches(".rv-batch-from, .rv-batch-species")) {
            event.preventDefault();
            el.batch.querySelector('[data-action="batch-species"]').click();
            return;
        }
        if (!event.target.classList.contains("rv-add-input")) return;
        if (event.key === "Enter") {
            event.preventDefault();
            commitEditor(event.target.closest(".rv-add-box"));
        } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            editor = null;
            renderItems();
        }
    });
    el.section.addEventListener("focusout", (event) => {
        // Leaving the add box for its own species picker keeps it open.
        if (!editor || !event.target.closest(".rv-add-box")) return;
        if (event.relatedTarget?.closest?.(".rv-add-box")) return;
        editor = null;
        renderItems();
    });
    el.mediaLink.addEventListener("click", chooseFolder);
    el.mediaRecall.addEventListener("click", useRecalled);
    el.folderInput.addEventListener("change", () => {
        const files = [...(el.folderInput.files || [])];
        el.folderInput.value = "";
        if (!files.length) {
            mediaReport = null;
            renderMediaStatus();
            return;
        }
        const label = (files[0].webkitRelativePath || files[0].name).split("/")[0];
        link = { kind: "upload", files, label };
        linkUpload(files, label);
    });
    el.views.addEventListener("click", (event) => {
        const next = event.target.closest("[data-view]")?.dataset.view;
        if (!next || next === view) return;
        view = next;
        try {
            localStorage.setItem(VIEW_KEY, view);
        } catch {
            /* the choice just is not remembered */
        }
        scrollReset = true;
        render();
    });
    el.pager.addEventListener("click", (event) => {
        const action = event.target.closest("[data-action]")?.dataset.action;
        if (action === "prev" && page > 0) page--;
        else if (action === "next" && (page + 1) * PAGE_SIZE < shown.length) page++;
        else return;
        renderList();
        el.list.scrollIntoView({ block: "start", behavior: "smooth" });
    });

    document.addEventListener("keydown", onKey);
}

// A control on a file, in a table row, a tile or the viewer.
function recordAction(i, control) {
    const { action, value, field } = control.dataset;
    if (action === "select") {
        if (selected.has(i)) selected.delete(i);
        else selected.add(i);
        markSelection();
    } else if (action === "rate") {
        const current = JSON.parse(session.records_json(Uint32Array.of(i)))[0].rating ?? 0;
        rate([i], current === Number(value) ? 0 : Number(value));
    } else if (action === "remove") {
        const files = mediaOf([i]);
        if (field === "species") edit({ op: "remove_species", files, species: value });
        else edit({ op: "remove_individual", files, individual: value });
    } else if (action === "save-tag") {
        commitEditor(control.closest(".rv-add-box"));
    } else if (action === "add" || action === "rename") {
        editor = { index: i, field, from: action === "rename" ? value : undefined };
        renderItems();
    }
}

async function copyPath(button) {
    try {
        await navigator.clipboard.writeText(viewerRecord().media);
        button.textContent = t("review", "copied");
    } catch {
        /* no clipboard here; the path is shown to select by hand */
    }
}

function undo() {
    if (viewing !== null && !validCounts()) return;
    if (session.undo()) afterEdit("undo");
}

// Arrows move, Enter or Space opens the viewer, Esc closes it (or clears the
// selection), 1–5 rate and 0 clears: on the selection when there is one, else
// on the focused file. Ctrl+Z undoes.
function onKey(event) {
    if (!session || el.section.classList.contains("hidden")) return;
    const tag = event.target.tagName;
    if (event.isComposing || tag === "VIDEO" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if (pasteDialog.open || event.target.isContentEditable) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.repeat && window.getSelection()?.isCollapsed) {
        const key = event.key.toLowerCase();
        const copy = key === "c" && !event.shiftKey && (viewing !== null || annotationTargets().length === 1);
        const paste = key === "v" && clipboard?.data.fields.length && annotationTargets().length;
        if (copy || paste) {
            event.preventDefault();
            annotate(copy ? "copy" : event.shiftKey ? "choose" : "paste");
            return;
        }
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        undo();
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && viewing === null) {
        event.preventDefault();
        selected = new Set(shown);
        markSelection();
        return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key;
    if (viewing !== null) {
        if (!validCounts()) return;
        if (key === "Escape") closeViewer();
        else if (key === "ArrowLeft") stepViewer(-1);
        else if (key === "ArrowRight") stepViewer(1);
        else if (/^[0-5]$/.test(key)) rate([shown[viewing]], Number(key));
        else return;
        event.preventDefault();
        return;
    }
    const targets = selected.size ? [...selected] : focus !== null ? [focus] : [];
    if (/^[0-5]$/.test(key) && targets.length) {
        event.preventDefault();
        rate(targets, Number(key));
        return;
    }
    if (key === "Escape" && selected.size) {
        selected = new Set();
        markSelection();
        return;
    }
    const pos = focus === null ? -1 : shown.indexOf(focus);
    if ((key === "Enter" || key === " ") && pos >= 0) {
        event.preventDefault();
        openViewer(pos);
        return;
    }
    const cols = view === "grid" ? grid?.cols || 1 : 1;
    const step = {
        ArrowDown: cols,
        ArrowUp: -cols,
        ArrowRight: view === "grid" ? 1 : 0,
        ArrowLeft: view === "grid" ? -1 : 0,
    }[key];
    if (!step || !shown.length) return;
    event.preventDefault();
    const next = pos < 0 ? 0 : Math.max(0, Math.min(shown.length - 1, pos + step));
    focus = shown[next];
    // The selection moves with the cursor; Shift stretches it from the anchor.
    const from = event.shiftKey ? anchorPos() : null;
    if (from !== null) {
        const [a, b] = from < next ? [from, next] : [next, from];
        selected = new Set(shown.slice(a, b + 1));
    } else {
        selected = new Set([focus]);
        anchor = focus;
    }
    if (view === "grid") {
        grid.reveal(next);
    } else if (Math.floor(next / PAGE_SIZE) !== page) {
        page = Math.floor(next / PAGE_SIZE);
        renderList();
    }
    markSelection();
    if (view === "table") el.list.querySelector("tr.is-focus")?.scrollIntoView({ block: "nearest" });
}
