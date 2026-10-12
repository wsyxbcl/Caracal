// Review: filter the files of a table, correct ratings, species and
// individuals, and export a table for `serval xmp write`. The model is the
// caracal-review wasm (review/ in the repo), loaded with this module, so the
// charting bundle is not needed here.

import initReview, { ReviewSession } from "../pkg-review/caracal_review.js";
import { clearError, showError } from "./errors.js";
import { t } from "./i18n.js";
import { escAttr, escHtml } from "./util.js";

const PAGE_SIZE = 100;
const STORAGE_PREFIX = "caracal.review.v1:";
const FACETS = ["species", "individuals", "deployments", "folders"];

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
    exportAll: document.getElementById("review-export-all"),
    exportChanged: document.getElementById("review-export-changed"),
    exportShown: document.getElementById("review-export-shown"),
    exportHint: document.getElementById("review-export-hint"),
    filters: document.getElementById("review-filters"),
    batch: document.getElementById("review-batch"),
    list: document.getElementById("review-list"),
    pager: document.getElementById("review-pager"),
    keys: document.getElementById("review-keys"),
};

let wasm = null; // init promise
let session = null;
let table = null; // { bytes, name, size }
let level = null; // forced deployment path level, or null to detect
let filters = noFilters();
let order = "time";
let shown = []; // record indices in display order, fixed until refresh()
let page = 0;
let selected = new Set();
let focus = null; // record index with keyboard focus
let note = null; // { kind, n }
let editor = null; // { index, field } of an open "add" box
let facetLists = {}; // facet -> values, in the order shown
let facetQuery = {}; // facet -> search text
let wired = false;

function noFilters() {
    return {
        species: [],
        individuals: [],
        ratings: [],
        deployments: [],
        folders: [],
        from: "",
        to: "",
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
    }
    applyText();
    if (!nextTable) {
        showEmpty(t("review", "empty"));
        return;
    }
    if (nextTable !== table) {
        table = nextTable;
        level = null;
        build([]);
    }
    render();
}

function build(edits) {
    session?.free();
    session = null;
    filters = noFilters();
    selected = new Set();
    page = 0;
    focus = null;
    editor = null;
    note = null;
    try {
        session = new ReviewSession(table.bytes, level ?? undefined);
    } catch (error) {
        showEmpty(message(error));
        showError(message(error));
        return;
    }
    clearError();
    const saved = edits.length ? JSON.stringify(edits) : readSaved();
    if (saved) {
        const dropped = session.replay_json(saved);
        const restored = session.edit_count();
        if (dropped) note = { kind: "dropped", n: dropped };
        else if (restored && !edits.length) note = { kind: "restored", n: restored };
    }
    renderDatalists();
    refresh();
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
        return localStorage.getItem(storageKey());
    } catch {
        return null;
    }
}

function save() {
    try {
        if (session.edit_count()) {
            localStorage.setItem(storageKey(), session.edits_json());
        } else {
            localStorage.removeItem(storageKey());
        }
    } catch {
        /* storage may be unavailable; edits still work for this visit */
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
    el.undo.textContent = t("review", "undo");
    el.exportAll.textContent = t("review", "export_all");
    el.exportChanged.textContent = t("review", "export_changed");
    el.exportShown.textContent = t("review", "export_shown");
    el.exportHint.textContent = t("review", "export_hint");
    el.keys.textContent = t("review", "keys");
    if (!table) el.empty.textContent = t("review", "empty");
    if (session) render();
}

// Run the filters again: the list order is fixed between refreshes so a file
// edited out of the filter stays in place (dimmed) instead of jumping away.
function refresh() {
    shown = Array.from(session.query(JSON.stringify(filters), order));
    page = Math.min(page, Math.max(0, Math.ceil(shown.length / PAGE_SIZE) - 1));
    render();
}

function render() {
    if (!session) return;
    el.empty.classList.add("hidden");
    el.body.classList.remove("hidden");
    const counts = JSON.parse(session.counts_json(JSON.stringify(filters)));
    renderSummary(counts);
    renderFilters(counts);
    renderBatch();
    renderList();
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
    el.undo.disabled = !session.edit_count();
    el.exportChanged.disabled = !changed;
    el.exportShown.disabled = !shown.length;

    el.note.innerHTML = "";
    el.note.classList.toggle("hidden", !note);
    if (note) {
        el.note.append(t("review", note.kind, { n: fmt(note.n) }));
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

function renderFilters(counts) {
    const scroll = {};
    for (const list of el.filters.querySelectorAll("[data-list]")) {
        scroll[list.dataset.list] = list.scrollTop;
    }
    const source = JSON.parse(session.deployment_source_json());
    const blocks = [];

    blocks.push(`<div class="rv-filter-head">
        <span class="rv-filter-title">${escHtml(t("review", "filters"))}</span>
        <button type="button" class="link-button" data-action="clear-filters">${escHtml(t("review", "clear_filters"))}</button>
    </div>`);

    // Ratings: one row per value, plus the shortcuts users ask for most.
    const ratingRows = [];
    for (let r = -1; r <= 5; r++) {
        const n = counts.ratings[r + 1];
        if (r === -1 && !n && !filters.ratings.includes(-1)) continue;
        const label =
            r === -1 ? t("review", "rating_rejected") : r === 0 ? t("review", "rating_none") : "★".repeat(r);
        ratingRows.push(checkRow("ratings", String(r), label, n, filters.ratings.includes(r)));
    }
    blocks.push(`<fieldset class="rv-facet">
        <legend>${escHtml(t("review", "rating"))}</legend>
        <div class="rv-shortcuts">
            ${[
                ["all", t("review", "rating_all")],
                ["3", "≥3"],
                ["4", "≥4"],
                ["5", "5"],
            ]
                .map(([v, text]) => `<button type="button" class="rv-shortcut" data-action="ratings" data-value="${v}">${escHtml(text)}</button>`)
                .join("")}
        </div>
        ${ratingRows.join("")}
    </fieldset>`);

    const facetSpecs = [
        ["species", counts.species, t("review", "none_species")],
        ["individuals", counts.individuals, t("review", "none_individual")],
        ["deployments", counts.deployments, t("review", "none_deployment")],
        ["folders", counts.folders, t("review", "none_deployment")],
    ];
    for (const [facet, values, none] of facetSpecs) {
        // Nothing to choose between: a column with one value, or none at all.
        if (values.length <= 1 && !filters[facet].length) continue;
        const query = (facetQuery[facet] || "").toLowerCase();
        const visible = values.filter(([v]) => !query || v.toLowerCase().includes(query));
        facetLists[facet] = visible.map(([v]) => v);
        const rows = visible.map(([v, n], i) =>
            checkRow(facet, String(i), v === "" ? none : v, n, filters[facet].includes(v), v === ""),
        );
        const search =
            values.length > 12
                ? `<input type="search" class="rv-facet-search" data-search="${facet}" placeholder="${escAttr(t("review", "search"))}" value="${escAttr(facetQuery[facet] || "")}">`
                : "";
        const levelControl =
            facet === "deployments" && !source.from_column && source.levels.length
                ? `<select class="rv-level" data-action="level" aria-label="${escAttr(t("review", "level"))}" title="${escAttr(t("review", "level"))}">
                    ${source.levels.map((name, i) => `<option value="${i + 1}"${source.level === i + 1 ? " selected" : ""}>${escHtml(t("review", "level_option", { n: i + 1, name }))}</option>`).join("")}
                   </select>`
                : "";
        blocks.push(`<fieldset class="rv-facet">
            <legend>${escHtml(t("review", facet))}</legend>
            ${levelControl}${search}
            <div class="rv-facet-list" data-list="${facet}">${rows.join("")}</div>
        </fieldset>`);
    }

    blocks.push(`<fieldset class="rv-facet">
        <legend>${escHtml(t("review", "date"))}</legend>
        <div class="rv-dates">
            <label>${escHtml(t("review", "date_from"))}<input type="date" data-date="from" value="${escAttr(filters.from)}"></label>
            <label>${escHtml(t("review", "date_to"))}<input type="date" data-date="to" value="${escAttr(filters.to)}"></label>
        </div>
    </fieldset>`);
    blocks.push(`<label class="checkbox-inline rv-changed-only">
        <input type="checkbox" data-action="changed-only"${filters.changed ? " checked" : ""}>
        ${escHtml(t("review", "changed_only"))}
    </label>`);

    const active = document.activeElement?.dataset?.search;
    el.filters.innerHTML = blocks.join("");
    for (const list of el.filters.querySelectorAll("[data-list]")) {
        list.scrollTop = scroll[list.dataset.list] || 0;
    }
    if (active) {
        const input = el.filters.querySelector(`[data-search="${active}"]`);
        input?.focus();
        input?.setSelectionRange(input.value.length, input.value.length);
    }
}

function checkRow(facet, value, label, n, checked, muted = false) {
    return `<label class="rv-check${muted ? " is-none" : ""}">
        <input type="checkbox" data-facet="${facet}" data-value="${escAttr(value)}"${checked ? " checked" : ""}>
        <span class="rv-check-label">${escHtml(label)}</span>
        <span class="rv-count">${fmt(n)}</span>
    </label>`;
}

function renderBatch() {
    el.batch.classList.toggle("hidden", !selected.size);
    if (!selected.size) return;
    el.batch.innerHTML = `
        <span class="rv-batch-count">${escHtml(t("review", "selected", { n: fmt(selected.size) }))}</span>
        <span class="rv-batch-group">
            <span class="rv-batch-label">${escHtml(t("review", "batch_rate"))}</span>
            ${[0, 1, 2, 3, 4, 5].map((r) => `<button type="button" class="secondary rv-batch-rate" data-action="batch-rate" data-value="${r}">${r === 0 ? escHtml(t("review", "rating_none")) : r}</button>`).join("")}
        </span>
        <span class="rv-batch-group">
            <input class="rv-batch-species" list="rv-values-species" placeholder="${escAttr(t("review", "batch_add_species"))}" aria-label="${escAttr(t("review", "batch_add_species"))}">
            <button type="button" class="secondary" data-action="batch-species">${escHtml(t("review", "apply"))}</button>
        </span>
        <button type="button" class="link-button" data-action="clear-selection">${escHtml(t("review", "clear_selection"))}</button>`;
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

    if (editor) {
        el.list.querySelector(".rv-add-input")?.focus();
    }
}

function row(record, kept) {
    const i = record.index;
    const classes = [
        kept ? "" : "is-out",
        selected.has(i) ? "is-selected" : "",
        focus === i ? "is-focus" : "",
    ].filter(Boolean);
    const several = record.species.length > 1;
    const speciesOf = (individual) =>
        record.pairs.filter((p) => p.individual === individual).map((p) => p.species).filter(Boolean);
    const species = record.species.map((s) => chip("species", s, s)).join("");
    const individuals = record.individuals
        .map((ind) => {
            const of = speciesOf(ind);
            return chip("individual", ind, several && of.length ? `${ind} · ${of.join(", ")}` : ind);
        })
        .join("");
    const stars = [1, 2, 3, 4, 5]
        .map(
            (r) =>
                `<button type="button" class="rv-star${(record.rating ?? 0) >= r ? " is-on" : ""}" data-action="rate" data-value="${r}" aria-label="${escAttr(t("review", "rate", { n: r }))}">★</button>`,
        )
        .join("");
    const rejected = record.rating === -1 ? `<span class="rv-rejected">${escHtml(t("review", "rating_rejected"))}</span>` : "";
    return `<tr data-i="${i}" class="${classes.join(" ")}">
        <td class="rv-col-select"><input type="checkbox" data-action="select"${selected.has(i) ? " checked" : ""} aria-label="${escAttr(record.name)}"></td>
        <td class="rv-time">${escHtml(record.datetime)}</td>
        <td class="rv-file">
            <span class="rv-name" title="${escAttr(record.media)}">${escHtml(record.name)}</span>
            ${record.video ? `<span class="tag">${escHtml(t("review", "video"))}</span>` : ""}
            ${record.changed ? `<span class="tag tag-accent">${escHtml(t("review", "edited"))}</span>` : ""}
            <span class="rv-folder">${escHtml(record.folder)}</span>
        </td>
        <td>${escHtml(record.deployment)}</td>
        <td class="rv-chips">${species}${adder(record, "species")}</td>
        <td class="rv-chips">${individuals}${adder(record, "individual")}</td>
        <td class="rv-rating">${stars}${rejected}</td>
    </tr>`;
}

function chip(field, value, label) {
    return `<span class="rv-chip">${escHtml(label)}<button type="button" data-action="remove" data-field="${field}" data-value="${escAttr(value)}" aria-label="${escAttr(t("review", "remove", { value }))}">×</button></span>`;
}

function adder(record, field) {
    if (editor && editor.index === record.index && editor.field === field) {
        const choose =
            field === "individual" && record.species.length > 1
                ? `<select class="rv-add-species" aria-label="${escAttr(t("review", "col_species"))}">${record.species.map((s) => `<option>${escHtml(s)}</option>`).join("")}</select>`
                : "";
        return `<span class="rv-add-box"><input class="rv-add-input" list="rv-values-${field}" aria-label="${escAttr(t("review", "add"))}">${choose}</span>`;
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
        list.innerHTML = values.map((v) => `<option value="${escAttr(v)}"></option>`).join("");
    }
}

function fmt(n) {
    return Number(n).toLocaleString();
}

// ---- edits --------------------------------------------------------------------

function edit(change) {
    try {
        session.apply(JSON.stringify(change));
    } catch (error) {
        showError(message(error));
        return false;
    }
    clearError();
    note = null;
    save();
    renderDatalists();
    render();
    return true;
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

function commitEditor() {
    const box = el.list.querySelector(".rv-add-box");
    const value = box?.querySelector(".rv-add-input")?.value.trim();
    const species = box?.querySelector(".rv-add-species")?.value;
    const { index, field } = editor;
    editor = null;
    if (!value) {
        render();
        return;
    }
    if (!confirmNew(field, value)) {
        render();
        return;
    }
    const files = mediaOf([index]);
    if (field === "species") edit({ op: "add_species", files, species: value });
    else edit({ op: "add_individual", files, individual: value, species: species ?? null });
}

// ---- export -------------------------------------------------------------------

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
    el.order.addEventListener("change", () => {
        order = el.order.value;
        page = 0;
        refresh();
    });
    el.undo.addEventListener("click", undo);
    el.exportAll.addEventListener("click", () => exportTable({ scope: "all" }, "edited"));
    el.exportChanged.addEventListener("click", () => exportTable({ scope: "changed" }, "changed"));
    el.exportShown.addEventListener("click", () => exportTable({ scope: "some", files: shown }, "selection"));

    el.section.addEventListener("click", (event) => {
        const action = event.target.closest("[data-action]")?.dataset.action;
        if (action === "refresh") refresh();
        if (action === "discard") {
            session.replay_json("[]");
            note = null;
            save();
            renderDatalists();
            refresh();
        }
    });

    el.filters.addEventListener("change", (event) => {
        const target = event.target;
        if (target.dataset.facet) {
            const facet = target.dataset.facet;
            const value = facet === "ratings" ? Number(target.dataset.value) : facetLists[facet][Number(target.dataset.value)];
            const list = filters[facet];
            const at = list.indexOf(value);
            if (target.checked && at < 0) list.push(value);
            if (!target.checked && at >= 0) list.splice(at, 1);
        } else if (target.dataset.date) {
            filters[target.dataset.date] = target.value;
        } else if (target.dataset.action === "changed-only") {
            filters.changed = target.checked;
        } else if (target.dataset.action === "level") {
            const edits = JSON.parse(session.edits_json());
            level = Number(target.value);
            build(edits);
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
        facetQuery[facet] = event.target.value;
        render();
    });
    el.filters.addEventListener("click", (event) => {
        const button = event.target.closest("[data-action]");
        if (!button) return;
        if (button.dataset.action === "clear-filters") {
            filters = noFilters();
            facetQuery = {};
        } else if (button.dataset.action === "ratings") {
            const v = button.dataset.value;
            filters.ratings = v === "all" ? [] : [1, 2, 3, 4, 5].filter((r) => r >= Number(v));
        } else {
            return;
        }
        page = 0;
        refresh();
    });

    el.batch.addEventListener("click", (event) => {
        const button = event.target.closest("[data-action]");
        if (!button) return;
        const indices = [...selected];
        if (button.dataset.action === "batch-rate") rate(indices, Number(button.dataset.value));
        if (button.dataset.action === "batch-species") {
            const value = el.batch.querySelector(".rv-batch-species").value.trim();
            if (value && confirmNew("species", value)) {
                edit({ op: "add_species", files: mediaOf(indices), species: value });
            }
        }
        if (button.dataset.action === "clear-selection") {
            selected = new Set();
            render();
        }
    });

    el.list.addEventListener("click", (event) => {
        const tr = event.target.closest("tr[data-i]");
        const control = event.target.closest("[data-action]");
        if (control?.dataset.action === "select-all") {
            const all = shown.every((i) => selected.has(i));
            selected = all ? new Set() : new Set(shown);
            render();
            return;
        }
        if (!tr) return;
        const i = Number(tr.dataset.i);
        focus = i;
        if (!control) {
            renderList();
            return;
        }
        const { action, value, field } = control.dataset;
        if (action === "select") {
            if (selected.has(i)) selected.delete(i);
            else selected.add(i);
            render();
        } else if (action === "rate") {
            const current = JSON.parse(session.records_json(Uint32Array.of(i)))[0].rating ?? 0;
            rate([i], current === Number(value) ? 0 : Number(value));
        } else if (action === "remove") {
            const files = mediaOf([i]);
            if (field === "species") edit({ op: "remove_species", files, species: value });
            else edit({ op: "remove_individual", files, individual: value });
        } else if (action === "add") {
            editor = { index: i, field };
            renderList();
        }
    });
    el.list.addEventListener("keydown", (event) => {
        if (!event.target.classList.contains("rv-add-input")) return;
        if (event.key === "Enter") {
            event.preventDefault();
            commitEditor();
        } else if (event.key === "Escape") {
            editor = null;
            renderList();
        }
    });
    el.list.addEventListener("focusout", (event) => {
        // Leaving the add box for its own species picker keeps it open.
        if (!editor || !event.target.closest(".rv-add-box")) return;
        if (event.relatedTarget?.closest?.(".rv-add-box")) return;
        editor = null;
        renderList();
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

function undo() {
    if (session.undo()) {
        note = null;
        save();
        renderDatalists();
        render();
    }
}

// 1–5 rate, 0 clears, ↑ ↓ move, Space selects, Ctrl+Z undoes; on the
// selection when there is one, else the focused file.
function onKey(event) {
    if (!session || el.section.classList.contains("hidden")) return;
    const tag = event.target.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        undo();
        return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const targets = selected.size ? [...selected] : focus !== null ? [focus] : [];
    if (/^[0-5]$/.test(event.key) && targets.length) {
        event.preventDefault();
        rate(targets, Number(event.key));
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const onPage = shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
        if (!onPage.length) return;
        event.preventDefault();
        const at = onPage.indexOf(focus);
        const next = event.key === "ArrowDown" ? Math.min(onPage.length - 1, at + 1) : Math.max(0, at - 1);
        focus = onPage[at < 0 ? 0 : next];
        renderList();
        el.list.querySelector("tr.is-focus")?.scrollIntoView({ block: "nearest" });
    } else if (event.key === " " && focus !== null) {
        event.preventDefault();
        if (selected.has(focus)) selected.delete(focus);
        else selected.add(focus);
        render();
    }
}
