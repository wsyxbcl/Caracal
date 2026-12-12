// Species analysis (maze-stats): the species table and bar chart, taxonomy
// filters, activity by hour, the RAI map, and the Time/Species mode switch.

import { mountSvg } from "./chart-frame.js";
import { showError } from "./errors.js";
import { currentLang, t } from "./i18n.js";
import { BASE_MAPS, onBaseMap, preferredBaseMap, rememberBaseMap, whenRefused } from "./base-maps.js";
import { setMode, showMode } from "./modes.js";
import { state } from "./state.js";
import {
    chartTheme,
    populateControls,
    renderAll,
    showTimePlaceholders,
    timeScopeSection,
} from "./time.js";
import {
    applySpeciesInfoText,
    excludeSpecies,
    excludedSpecies,
    gridReferenceLatitude,
    initSpeciesInfo,
} from "./species-info.js";
import { csvCell, escAttr, escHtml } from "./util.js";

// Static text for the species-analysis panel (kept in one place so both
// languages stay in sync).
export function applySpeciesText() {
    const set = (id, txt) => {
        const el = document.getElementById(id);
        if (el) el.textContent = txt;
    };
    set("mode-time", t("species", "mode_time"));
    set("mode-species", t("species", "mode_species"));
    const speciesTab = document.getElementById("mode-species");
    if (speciesTab)
        speciesTab.title = t("species", "mode_species_hint");
    set("species-section-title", t("species", "title"));
    set("species-section-copy", t("species", "copy"));
    const secCopy = document.getElementById("species-section-copy");
    if (secCopy) secCopy.hidden = !secCopy.textContent.trim();
    set("species-project-label", t("species", "project"));
    set("species-metric-label", t("species", "metric"));
    const metricSel = document.getElementById("species-metric");
    if (metricSel && metricSel.options.length >= 2) {
        metricSel.options[0].textContent = t(
            "species",
            "metric_detections",
        );
        metricSel.options[1].textContent = t(
            "species",
            "metric_captures",
        );
    }
    set("species-collections-label", t("species", "collections"));
    set("species-deployments-label", t("species", "deployments"));
    document
        .querySelectorAll("[data-taxon-label]")
        .forEach((el) => {
            el.textContent = t(
                "species",
                "taxon_" + el.dataset.taxonLabel,
            );
        });
    const search = document.getElementById("species-table-search");
    if (search)
        search.placeholder = t("species", "filter_placeholder");
    set("species-table-export", t("species", "export_csv"));
    set("species-placeholder", t("species", "placeholder"));
    set("species-activity-title", t("species", "activity_title"));
    set("species-activity-copy", t("species", "activity_copy"));
    set("species-map-title", t("species", "map_title"));
    set("species-map-copy", t("species", "map_copy"));
    set("rai-scale-label", t("species", "map_scale"));
    for (const option of raiScale.options) {
        option.textContent = option.value === "point"
            ? t("species", "map_point")
            : t("species", "map_km", { n: option.value });
    }
    set("summary-title", t("summary", "title"));
    set("summary-copy", t("summary", "copy"));
    applySpeciesInfoText();
}

export const spEl = {
    switch: document.getElementById("mode-switch"),
    timeTab: document.getElementById("mode-time"),
    speciesTab: document.getElementById("mode-species"),
    section: document.getElementById("section-species"),
    project: document.getElementById("species-project"),
    metric: document.getElementById("species-metric"),
    collections: document.getElementById("species-collections"),
    deployments: document.getElementById("species-deployments"),
    collectionHint: document.getElementById(
        "species-collection-hint",
    ),
    deploymentHint: document.getElementById(
        "species-deployment-hint",
    ),
    taxon: document.getElementById("species-taxon"),
    statLine: document.getElementById("species-stat-line"),
    frame: document.getElementById("species-frame"),
    tableWrap: document.getElementById("species-table-wrap"),
    tableSearch: document.getElementById("species-table-search"),
    tableExport: document.getElementById("species-table-export"),
};
export const TIME_SECTIONS = [
    "time-scope",
    "section-overview",
    "section-detail",
    "section-hours",
    "section-inventory",
];
const TAXON_LEVELS = [
    "class",
    "order",
    "family",
    "genus",
    "species",
];
const speciesState = {
    project: null,
    collections: new Set(),
    deployments: new Set(),
    taxon: {
        class: new Set(),
        order: new Set(),
        family: new Set(),
        genus: new Set(),
        species: new Set(),
    },
    hasEvents: false,
    metric: "detections",
    rows: [],
    sort: { key: "detections", dir: "desc" },
    wired: false,
};
const msWidgets = {};

function restoreFullExplorer() {
    if (state.fullExplorer && state.explorer !== state.fullExplorer) {
        state.explorer = state.fullExplorer;
        state.metadata = state.fullMetadata;
    }
}

// Entering either mode from its tab leaves a per-species view: go back to
// the full dataset.
export function enterTime() {
    restoreFullExplorer();
    selectedSpecies = null;
    enterTimeMode();
}

export function enterSpecies() {
    restoreFullExplorer();
    selectedSpecies = null;
    renderSpecies();
}

export const inSpeciesMode = () =>
    !document
        .getElementById("section-species")
        .classList.contains("hidden");
// True unless we're in a big lazy dataset with no scope picked yet
// (in which case there are no time charts to render — just a prompt).
export const timeChartsRenderable = () => !state.timePlaceholder && !state.timeUnavailable && (!state.timeLazy || !!state.timeExplorer);

// Entering time mode: eager render for small datasets, or the chosen
// scope's charts (falling back to a prompt) for big lazy ones.
async function enterTimeMode() {
    if (state.timeUnavailable) {
        timeScopeSection.classList.add("hidden");
        showTimePlaceholders(state.timeUnavailable);
        return;
    }
    if (!state.timeLazy) {
        timeScopeSection.classList.add("hidden");
        populateControls();
        await renderAll();
        return;
    }
    timeScopeSection.classList.remove("hidden");
    if (state.timeExplorer) {
        state.explorer = state.timeExplorer;
        const light = JSON.parse(state.timeExplorer.light_metadata_json());
        if (!light.range_start) {
            state.metadata = light;
            showTimePlaceholders("time_no_valid");
            return;
        }
        state.metadata = JSON.parse(state.timeExplorer.metadata_json());
        populateControls();
        await renderAll();
    } else {
        showTimePlaceholders();
    }
}

export function initSpeciesMode() {
    selectedSpecies = null;
    const available = state.explorer.species_available();
    spEl.switch.classList.remove("hidden");
    spEl.speciesTab.disabled = !available;
    if (!available) {
        setMode("time");
        return;
    }
    const projects = JSON.parse(state.explorer.projects_json());
    spEl.project.innerHTML = projects
        .map(
            (p) =>
                `<option value="${escAttr(p)}">${p === "__all__" ? escHtml(t("species", "all_data")) : escHtml(p)}</option>`,
        )
        .join("");
    // A table without projects has nothing to choose between.
    spEl.project.closest(".control").hidden = projects.length < 2;
    speciesState.project = projects[0];
    loadProjectFilters();
    initSpeciesInfo(onInfoChanged, speciesState.hasEvents);
    if (!speciesState.wired) {
        wireSpeciesControls();
        speciesState.wired = true;
    }
}

// Added deployment info or taxonomy: the taxon filters may appear, and keep
// what is still chosen; the counts, chart and map redraw.
function onInfoChanged() {
    if (selectedSpecies && excludedSpecies().some((s) => s.species === selectedSpecies)) selectedSpecies = null;
    const hasTaxonomy = state.explorer.has_taxonomy();
    spEl.taxon.classList.toggle("hidden", !hasTaxonomy);
    if (hasTaxonomy) {
        ensureTaxonWidgets();
        refreshTaxonLevels(TAXON_LEVELS);
    }
    renderSpecies();
}

function loadProjectFilters() {
    const summary = JSON.parse(
        state.explorer.project_summary_json(speciesState.project),
    );
    speciesState.collections = new Set(); // none selected = show all
    speciesState.deployments = new Set();
    const onScopeChange = () => {
        refreshTaxonLevels(TAXON_LEVELS);
        renderSpecies();
    };
    renderChips(
        spEl.collections,
        summary.collections,
        speciesState.collections,
        spEl.collectionHint,
        onScopeChange,
    );
    renderChips(
        spEl.deployments,
        summary.deployments,
        speciesState.deployments,
        spEl.deploymentHint,
        onScopeChange,
    );
    // Only the scopes this table has: no collection or deployment column, no
    // empty "ALL 0" chooser for it.
    spEl.collections.closest(".control").hidden = !summary.collections.length;
    spEl.deployments.closest(".control").hidden = !summary.deployments.length;
    document.getElementById("species-filters").hidden =
        !summary.collections.length && !summary.deployments.length;
    const capOpt = spEl.metric.querySelector(
        'option[value="captures"]',
    );
    capOpt.disabled = !summary.has_event_id;
    // Activity by hour and the RAI map count independent events.
    speciesState.hasEvents = summary.has_event_id;
    if (
        !summary.has_event_id &&
        speciesState.metric === "captures"
    ) {
        speciesState.metric = "detections";
        spEl.metric.value = "detections";
    }
    loadTaxonFilter();
}

function taxonFiltersJson() {
    const obj = {};
    for (const lvl of TAXON_LEVELS) {
        const s = speciesState.taxon[lvl];
        if (s.size) obj[lvl] = [...s];
    }
    return JSON.stringify(obj);
}

// Build the four dropdown widgets once (idempotent).
function ensureTaxonWidgets() {
    if (Object.keys(msWidgets).length) return;
    spEl.taxon.querySelectorAll(".ms").forEach((root) => {
        const level = root.dataset.level;
        root.innerHTML = `<button type="button" class="ms-btn">${escHtml(t("species", "ms_all"))}</button><div class="ms-panel hidden"></div>`;
        const btn = root.querySelector(".ms-btn"),
            panel = root.querySelector(".ms-panel");
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const willOpen = panel.classList.contains("hidden");
            closeAllTaxonPanels();
            if (willOpen) panel.classList.remove("hidden");
        });
        panel.addEventListener("click", (e) => e.stopPropagation());
        msWidgets[level] = { btn, panel };
    });
    document.addEventListener("click", closeAllTaxonPanels);
}

function closeAllTaxonPanels() {
    for (const lvl of TAXON_LEVELS)
        msWidgets[lvl] &&
            msWidgets[lvl].panel.classList.add("hidden");
}

// Repopulate the checkbox list of one level's dropdown from its available
// values, pruning selections that are no longer valid.
function populateMs(level, values) {
    const { btn, panel } = msWidgets[level];
    const selected = speciesState.taxon[level];
    for (const v of [...selected])
        if (!values.includes(v)) selected.delete(v);
    const rows = values
        .map((v) => {
            const on = selected.has(v) ? "checked" : "";
            return `<label class="ms-opt"><input type="checkbox" value="${escAttr(v)}" ${on}/> ${escHtml(v)}</label>`;
        })
        .join("");
    panel.innerHTML =
        `<div class="ms-actions"><span>${values.length}</span><button type="button" data-clear>${escHtml(t("species", "ms_clear"))}</button></div>` +
        (values.length ? rows : `<div class="ms-empty">—</div>`);
    panel
        .querySelector("[data-clear]")
        .addEventListener("click", () => {
            selected.clear();
            onTaxonChange(level);
        });
    panel
        .querySelectorAll('input[type="checkbox"]')
        .forEach((cb) => {
            cb.addEventListener("change", () => {
                if (cb.checked) selected.add(cb.value);
                else selected.delete(cb.value);
                onTaxonChange(level);
            });
        });
    btn.textContent = selected.size
        ? t("species", "ms_selected", { n: selected.size })
        : t("species", "ms_all");
    btn.classList.toggle("is-active", selected.size > 0);
}

// Fetch + repopulate the given levels (cascading), scoped by current filters.
// A table without taxonomy columns has no dropdowns to fill.
function refreshTaxonLevels(levels) {
    if (!state.explorer.has_taxonomy()) return;
    const collections = JSON.stringify([
        ...speciesState.collections,
    ]);
    const deployments = JSON.stringify([
        ...speciesState.deployments,
    ]);
    for (const level of levels) {
        const values = JSON.parse(
            state.explorer.taxonomy_values_json(
                level,
                speciesState.project,
                collections,
                deployments,
                taxonFiltersJson(),
            ),
        );
        populateMs(level, values);
    }
}

function loadTaxonFilter() {
    const hasTaxonomy = state.explorer.has_taxonomy();
    spEl.taxon.classList.toggle("hidden", !hasTaxonomy);
    if (!hasTaxonomy) return;
    ensureTaxonWidgets();
    for (const lvl of TAXON_LEVELS)
        speciesState.taxon[lvl] = new Set();
    refreshTaxonLevels(TAXON_LEVELS);
}

// A change at one level narrows the levels below it (hierarchy), then redraws.
function onTaxonChange(changedLevel) {
    const idx = TAXON_LEVELS.indexOf(changedLevel);
    const below = TAXON_LEVELS.slice(idx + 1);
    // update the changed level's button label + refresh dependent levels
    const sel = speciesState.taxon[changedLevel];
    msWidgets[changedLevel].btn.textContent = sel.size
        ? t("species", "ms_selected", { n: sel.size })
        : t("species", "ms_all");
    msWidgets[changedLevel].btn.classList.toggle(
        "is-active",
        sel.size > 0,
    );
    if (below.length) refreshTaxonLevels(below);
    renderSpecies();
}

function renderChips(
    container,
    values,
    selectedSet,
    hintEl,
    onChange,
) {
    const changed = onChange || renderSpecies;
    container.innerHTML = "";
    values.forEach((v) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "chip";
        chip.textContent = v;
        chip.addEventListener("click", () => {
            if (selectedSet.has(v)) {
                selectedSet.delete(v);
                chip.classList.remove("is-on");
            } else {
                selectedSet.add(v);
                chip.classList.add("is-on");
            }
            hintEl.textContent = selectedSet.size
                ? `(${selectedSet.size} of ${values.length})`
                : `(all ${values.length})`;
            changed();
        });
        container.appendChild(chip);
    });
    hintEl.textContent = `(all ${values.length})`;
}

function wireSpeciesControls() {
    raiScale.addEventListener("change", () => drawRaiCells(false));
    spEl.project.addEventListener("change", () => {
        speciesState.project = spEl.project.value;
        loadProjectFilters();
        renderSpecies();
    });
    spEl.metric.addEventListener("change", () => {
        speciesState.metric = spEl.metric.value;
        speciesState.sort = {
            key: speciesState.metric,
            dir: "desc",
        };
        renderSpecies();
    });
    spEl.tableSearch.addEventListener("input", renderSpeciesTable);
    spEl.tableExport.addEventListener("click", exportSpeciesCsv);
}

export function renderSpecies() {
    if (spEl.section.classList.contains("hidden") || !state.explorer)
        return;
    const project = speciesState.project;
    const collections = JSON.stringify([
        ...speciesState.collections,
    ]);
    const deployments = JSON.stringify([
        ...speciesState.deployments,
    ]);
    const metric = speciesState.metric;
    const taxonFilters = taxonFiltersJson();
    const summary = JSON.parse(
        state.explorer.project_summary_json(project),
    );
    spEl.statLine.textContent =
        !summary.collections.length && !summary.deployments.length
            ? ""
            : t("species", summary.collections.length ? "stat" : "stat_deployments", {
            c: summary.collections.length,
            d: summary.deployments.length,
        }) +
        (speciesState.collections.size ||
        speciesState.deployments.size
            ? t("species", "stat_sel", {
                  c: speciesState.collections.size,
                  d: speciesState.deployments.size,
              })
            : "");
    try {
        const svg = state.explorer.render_species_bar(
            project,
            collections,
            deployments,
            metric,
            taxonFilters,
            chartTheme(),
        );
        // A chart narrower than the usual 900 (a few species) keeps its size.
        const width = Number(/viewBox="0 0 ([\d.]+)/.exec(svg)?.[1] || 0);
        mountSvg(spEl.frame, svg, { zoomable: true, compact: width > 0 && width < 900, saveAs: `species_${metric}` });
    } catch (err) {
        spEl.frame.innerHTML = `<div class="placeholder">${escHtml((err && err.message) || err)}</div>`;
    }
    speciesState.rows = JSON.parse(
        state.explorer.species_stats_json(
            project,
            collections,
            deployments,
            metric,
            taxonFilters,
        ),
    );
    speciesState.sort = { key: metric, dir: "desc" };
    renderSpeciesTable();
    renderExcluded();
    renderSummary(project, collections, deployments);
    renderSpeciesActivity(); // keep the per-species insights in sync with filters
    renderSpeciesMap();
}

function renderSpeciesTable() {
    const q = (spEl.tableSearch.value || "").trim().toLowerCase();
    const hasCap = speciesState.rows.some(
        (r) => r.captures != null,
    );
    const { key, dir } = speciesState.sort;
    const strKey = (k) => k === "species" || k === "scientificName" || k.startsWith("protectLevel");
    const rows = speciesState.rows
        .filter(
            (r) =>
                !q ||
                r.species.toLowerCase().includes(q) ||
                (r.scientificName || "").toLowerCase().includes(q),
        )
        .slice()
        .sort((a, b) => {
            if (strKey(key))
                return dir === "asc"
                    ? String(a[key] || "").localeCompare(
                          b[key] || "",
                      )
                    : String(b[key] || "").localeCompare(
                          a[key] || "",
                      );
            const av = a[key] ?? -1,
                bv = b[key] ?? -1;
            return dir === "asc" ? av - bv : bv - av;
        });
    const cols = [
        ["species", t("species", "col_species")],
        ["scientificName", t("species", "col_scientific")],
        ["detections", t("species", "col_detections")],
    ];
    if (hasCap)
        cols.push(["captures", t("species", "col_captures")]);
    // Protection levels, for the columns the taxonomy has.
    const levels = [
        ["protectLevelNationalKey", "col_national"],
        ["protectLevelIUCN", "col_iucn"],
        ["protectLevelRCB", "col_rcb"],
    ].filter(([k]) => speciesState.rows.some((r) => r[k]));
    for (const [k, label] of levels) cols.push([k, t("species", label)]);
    const ths =
        cols
            .map(
                ([k, label]) =>
                    `<th data-key="${k}" class="${key === k ? (dir === "asc" ? "sorted-asc" : "sorted-desc") : ""}">${escHtml(label)}</th>`,
            )
            .join("") + `<th class="mark-col"><span class="sr-only">${escHtml(t("species", "exclude"))}</span></th>`;
    const excludeButton = (name) =>
        `<button type="button" class="link-button species-exclude" title="${escAttr(t("species", "exclude_hint"))}" aria-label="${escAttr(`${t("species", "exclude")}: ${name}`)}">${escHtml(t("species", "exclude"))}</button>`;
    const trs = rows
        .map(
            (r) =>
                `<tr data-species="${escAttr(r.species)}" class="${r.species === selectedSpecies ? "selected" : ""}"><td>${escHtml(r.species)}</td><td class="sci">${escHtml(r.scientificName || "")}</td><td>${r.detections}</td>${hasCap ? `<td>${r.captures ?? ""}</td>` : ""}${levels.map(([k]) => `<td>${escHtml(r[k] || "")}</td>`).join("")}<td class="mark-col">${excludeButton(r.species)}</td></tr>`,
        )
        .join("");
    spEl.tableWrap.innerHTML = `<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
    spEl.tableWrap
        .querySelectorAll("tbody tr")
        .forEach((tr) =>
            tr.addEventListener("click", (event) => {
                if (event.target.closest(".species-exclude")) return;
                selectSpeciesRow(tr.dataset.species);
            }),
        );
    spEl.tableWrap.querySelectorAll(".species-exclude").forEach((button) =>
        button.addEventListener("click", () => excludeSpecies(button.closest("tr").dataset.species, true)),
    );
    updateOpenTimeButton();
    spEl.tableWrap.querySelectorAll("th[data-key]").forEach((th) =>
        th.addEventListener("click", () => {
            const k = th.dataset.key;
            if (speciesState.sort.key === k)
                speciesState.sort.dir =
                    speciesState.sort.dir === "asc"
                        ? "desc"
                        : "asc";
            else
                speciesState.sort = {
                    key: k,
                    dir: k === "species" ? "asc" : "desc",
                };
            renderSpeciesTable();
        }),
    );
}

// The species left out of the counts, each a button that counts it again;
// the taglist's non-animals, left out by default, say so.
function renderExcluded() {
    const line = document.getElementById("species-excluded");
    const excluded = excludedSpecies();
    line.hidden = !excluded.length;
    line.innerHTML = excluded.length
        ? `<span>${escHtml(t("species", "excluded_line"))}</span>${excluded
              .map(
                  ({ species, nonAnimal }) =>
                      `<button type="button" data-species="${escAttr(species)}" title="${escAttr(t("species", "include_hint"))}">${escHtml(species)}${nonAnimal ? ` <span class="why">${escHtml(t("species", "non_animal"))}</span>` : ""}</button>`,
              )
              .join("")}`
        : "";
}

document.getElementById("species-excluded").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-species]");
    if (button) excludeSpecies(button.dataset.species, false);
});

// ---- richness and protection -------------------------------------------

const HIGHER_RANKS = new Set(["kingdom", "phylum", "class", "order", "family", "genus"]);

// What a tag counts as a species: its binomial (a subspecies counts with its
// species), the tag itself when there is no scientific name, or undefined for
// a tag named only to genus or above ("Pika spp.", rank family).
function speciesKey(row) {
    const rank = (row.rank || "").trim().toLowerCase();
    const name = (row.scientificName || "").trim();
    if (HIGHER_RANKS.has(rank) || /\bspp?\.?$/i.test(name)) return undefined;
    const words = name.split(/\s+/).filter(Boolean);
    if (words.length >= 2) return words.slice(0, 2).join(" ").toLowerCase();
    if (words.length === 1) return undefined;
    return `tag:${row.species}`;
}

const NATIONAL = { i: "I", "一级": "I", "1": "I", ii: "II", "二级": "II", "2": "II", "三有": "sanyou" };
const RED_LIST = ["CR", "EN", "VU", "NT"];

function renderSummary(project, collections, deployments) {
    const body = document.getElementById("summary-body");
    let rows;
    try {
        // Every species in scope, whatever the taxon filters say; excluded
        // species (the taglist's non-animals among them) are already gone.
        rows = JSON.parse(state.explorer.species_stats_json(project, collections, deployments, "detections", "{}"));
    } catch (err) {
        body.innerHTML = `<div class="placeholder">${escHtml((err && err.message) || err)}</div>`;
        return;
    }
    const distinct = (field) => new Set(rows.map((r) => r[field]).filter(Boolean)).size;
    const bySpecies = new Map(); // key -> rows
    const higher = [];
    for (const r of rows) {
        const key = speciesKey(r);
        if (key === undefined) higher.push(r.species);
        else bySpecies.set(key, [...(bySpecies.get(key) || []), r]);
    }
    const hasTaxonomy = rows.some((r) => r.classCN);
    const counts = hasTaxonomy
        ? [
              ["classes", distinct("classCN")],
              ["orders", distinct("orderCN")],
              ["families", distinct("familyCN")],
              ["genera", distinct("genusCN")],
              ["species", bySpecies.size],
          ]
        : [["species", bySpecies.size]];
    const fmt = (n) => n.toLocaleString();
    let html = `<div class="summary-counts">${counts
        .map(([k, n]) => `<div class="summary-count"><span class="summary-number">${fmt(n)}</span><span class="summary-label">${escHtml(t("summary", k))}</span></div>`)
        .join("")}</div>`;
    if (higher.length) {
        const shown = higher.slice(0, 6).join(", ");
        const names = higher.length > 6 ? t("info", "and_more", { names: shown, n: higher.length - 6 }) : shown;
        html += `<p class="summary-note">${escHtml(t("summary", "above_species", { n: higher.length, names }))}</p>`;
    }
    if (!hasTaxonomy) {
        html += `<p class="summary-note">${escHtml(t("summary", "no_taxonomy"))}</p>`;
        body.innerHTML = html;
        return;
    }
    // Each species once, under the level its first tag carries.
    const levelOf = (field, normalize) => {
        const groups = new Map();
        for (const tags of bySpecies.values()) {
            const raw = tags.map((r) => r[field]).find(Boolean);
            const level = raw && normalize(String(raw).trim());
            if (!level) continue;
            groups.set(level, [...(groups.get(level) || []), tags.map((r) => r.species).join(" / ")]);
        }
        return groups;
    };
    const lists = [
        ["national", "protectLevelNationalKey", (v) => NATIONAL[v.toLowerCase()], ["I", "II", "sanyou"]],
        ["iucn", "protectLevelIUCN", (v) => v.toUpperCase(), RED_LIST],
        ["rcb", "protectLevelRCB", (v) => v.toUpperCase(), RED_LIST],
    ].filter(([, field]) => rows.some((r) => r[field]));
    if (!lists.length) {
        html += `<p class="summary-note">${escHtml(t("summary", "no_levels"))}</p>`;
        body.innerHTML = html;
        return;
    }
    html += `<div class="summary-lists">${lists
        .map(([key, field, normalize, order]) => {
            const groups = levelOf(field, normalize);
            const trs = order
                .filter((level) => groups.has(level))
                .map((level) => {
                    const names = groups.get(level);
                    const title = t("summary", `level_${level}_title`);
                    return `<tr><th${title !== `level_${level}_title` ? ` title="${escAttr(title)}"` : ""}>${escHtml(t("summary", `level_${level}`))}</th><td class="n">${names.length}</td><td class="names">${escHtml(names.join(", "))}</td></tr>`;
                })
                .join("");
            return `<section><h3>${escHtml(t("summary", key))}</h3>${
                trs ? `<table class="summary-table"><tbody>${trs}</tbody></table>` : `<p class="summary-note">${escHtml(t("summary", "none_listed"))}</p>`
            }</section>`;
        })
        .join("")}</div>`;
    body.innerHTML = html;
}

function exportSpeciesCsv() {
    const hasCap = speciesState.rows.some(
        (r) => r.captures != null,
    );
    const header = hasCap
        ? "species,scientific_name,detections,captures"
        : "species,scientific_name,detections";
    const lines = speciesState.rows.map((r) => {
        const base = `${csvCell(r.species)},${csvCell(r.scientificName || "")},${r.detections}`;
        return hasCap ? `${base},${r.captures ?? ""}` : base;
    });
    const blob = new Blob(
        ["﻿" + header + "\n" + lines.join("\n")],
        { type: "text/csv;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "species_stats.csv";
    a.click();
    URL.revokeObjectURL(url);
}

// ---- species -> time analysis --------------------------------------
// Selecting a species swaps `explorer` for a species-scoped one and
// re-runs the EXISTING time-analysis views (controls, overview, detail,
// hour, inventory) — no duplicated UI, so deployment select, buckets,
// dark mode, colours, zoom/pan all just work. "Back" restores the full
// explorer and returns to the species list.
let selectedSpecies = null;

document
    .getElementById("species-open-time")
    .addEventListener("click", openSpeciesTime);

// Row click just selects (highlights) a species; the user then presses the
// "Time analysis" button to open its time view (no auto-jump).
function selectSpeciesRow(name) {
    selectedSpecies = selectedSpecies === name ? null : name;
    renderSpeciesTable();
    renderSpeciesActivity();
    renderSpeciesMap();
}

// In-page per-species insight: activity by hour for the selected species, as
// a strip, bars or a 24-hour clock; with species to compare, each one's share
// of its events by hour as lines.
const activity = { view: "strip", compare: [] };
const MAX_COMPARED = 5;

function renderSpeciesActivity() {
    const sec = document.getElementById("species-activity");
    const titleEl = document.getElementById("species-activity-title");
    const frame = document.getElementById("species-activity-frame");
    const tools = document.getElementById("activity-tools");
    const copy = document.getElementById("species-activity-copy");
    if (spEl.section.classList.contains("hidden") || !state.explorer) {
        sec.classList.add("hidden");
        return;
    }
    // Kept visible in species mode so the header "Activity" link always
    // has a target; a prompt stands in until a species is picked.
    sec.classList.remove("hidden");
    if (!speciesState.hasEvents) {
        titleEl.textContent = t("species", "activity_title");
        tools.hidden = true;
        copy.textContent = t("species", "activity_copy");
        frame.innerHTML = `<p class="frame-note">${escHtml(t("species", "activity_no_events"))}</p>`;
        return;
    }
    titleEl.textContent = t("species", "activity_title") + (selectedSpecies ? ` — ${selectedSpecies}` : "");
    // Species no longer in the table (filtered or excluded) leave the comparison.
    const inTable = new Set(speciesState.rows.map((r) => r.species));
    activity.compare = activity.compare.filter((name) => inTable.has(name) && name !== selectedSpecies);
    tools.hidden = !selectedSpecies;
    if (!selectedSpecies) {
        copy.textContent = t("species", "activity_copy");
        frame.innerHTML = `<p class="frame-note">${escHtml(t("species", "select_prompt"))}</p>`;
        return;
    }
    const comparing = activity.compare.length > 0;
    copy.textContent = t("species", comparing ? "compare_copy" : "activity_copy");
    renderActivityTools(inTable, comparing);
    const species = [selectedSpecies, ...activity.compare];
    try {
        const svg = state.explorer.render_species_activity_view(
            speciesState.project,
            JSON.stringify([...speciesState.collections]),
            JSON.stringify([...speciesState.deployments]),
            JSON.stringify(species),
            activity.view,
            chartTheme(),
        );
        mountSvg(frame, svg, {
            zoomable: true,
            compact: !comparing && activity.view === "clock",
            saveAs: comparing ? `activity_${species.join("_")}` : `activity_${activity.view}_${selectedSpecies}`,
        });
    } catch (e) {
        frame.innerHTML = `<div class="placeholder">${escHtml((e && e.message) || e)}</div>`;
    }
}

function renderActivityTools(inTable, comparing) {
    document.getElementById("activity-view-label").textContent = t("species", "activity_view");
    document.getElementById("activity-compare-label").textContent = t("species", "compare_with");
    for (const button of document.querySelectorAll("#activity-view button")) {
        button.textContent = t("species", `view_${button.dataset.view}`);
        button.setAttribute("aria-pressed", String(!comparing && button.dataset.view === activity.view));
        // Lines are the only way to show several species at once.
        button.disabled = comparing;
    }
    const select = document.getElementById("activity-compare");
    const choices = speciesState.rows
        .map((r) => r.species)
        .filter((name) => name !== selectedSpecies && !activity.compare.includes(name));
    select.innerHTML =
        `<option value="">${escHtml(t("species", "compare_add"))}</option>` +
        choices.map((name) => `<option value="${escAttr(name)}">${escHtml(name)}</option>`).join("");
    select.disabled = activity.compare.length >= MAX_COMPARED || !choices.length;
    document.getElementById("activity-compared").innerHTML = activity.compare
        .map(
            (name) =>
                `<button type="button" data-species="${escAttr(name)}" title="${escAttr(t("species", "compare_remove", { species: name }))}">${escHtml(name)}</button>`,
        )
        .join("");
}

document.getElementById("activity-view").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-view]");
    if (!button || button.disabled) return;
    activity.view = button.dataset.view;
    renderSpeciesActivity();
});
document.getElementById("activity-compare").addEventListener("change", (event) => {
    const name = event.target.value;
    if (name && !activity.compare.includes(name)) activity.compare.push(name);
    renderSpeciesActivity();
});
document.getElementById("activity-compared").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-species]");
    if (!button) return;
    activity.compare = activity.compare.filter((name) => name !== button.dataset.species);
    renderSpeciesActivity();
});

// ---- RAI map (Leaflet) ---------------------------------------------
const raiScale = document.getElementById("rai-scale");
let speciesMap = null,
    speciesMapLayer = null,
    raiLegendCtl = null,
    baseMap = null, // id of the base map shown (see base-maps.js)
    baseNote = "", // why the base map shown is not the one chosen
    raiPoints = []; // scoped deployments in WGS-84, reused on scale changes

function renderSpeciesMap() {
    const sec = document.getElementById("species-map-section");
    const available =
        state.explorer &&
        typeof state.explorer.map_available === "function" &&
        state.explorer.map_available();
    // Kept visible in species mode (base map + prompt) so the header
    // "Abundance" link always has a target. Without coordinates it says
    // where to add them.
    if (spEl.section.classList.contains("hidden")) {
        sec.classList.add("hidden");
        return;
    }
    sec.classList.remove("hidden");
    const mapEl = document.getElementById("species-map");
    document.getElementById("rai-controls").hidden = !speciesState.hasEvents || !available || !selectedSpecies;
    raiPoints = [];
    if (!speciesState.hasEvents) {
        document.getElementById("species-map-title").textContent = t("species", "map_title");
        mapEl.hidden = true;
        setMapNote(t("species", "map_no_events"));
        return;
    }
    document.getElementById("species-map-title").textContent =
        t("species", "map_title") +
        (available && selectedSpecies ? ` — ${selectedSpecies}` : "");
    // Until a species is picked the map has nothing to show: a line says so.
    mapEl.hidden = !available || !selectedSpecies;
    setMapNote(!available ? t("species", "map_no_coords") : !selectedSpecies ? t("species", "select_prompt") : "");
    if (!available || !selectedSpecies) {
        speciesMapLayer?.remove();
        raiLegendCtl?.remove();
        return;
    }
    if (!speciesMap) {
        speciesMap = L.map("species-map", {
            scrollWheelZoom: true,
        });
        // A choice of base maps; the cells move with one in other coordinates.
        const layers = Object.fromEntries(BASE_MAPS.map((b) => [b.name, b.layer()]));
        baseMap = preferredBaseMap(currentLang);
        layers[BASE_MAPS.find((b) => b.id === baseMap).name].addTo(speciesMap);
        L.control.layers(layers, null, { position: "topright" }).addTo(speciesMap);
        // Leaflet says "baselayerchange" for any base map added, so the
        // fallback below marks its own change, which is not the reader's.
        let fallingBack = false;
        speciesMap.on("baselayerchange", (event) => {
            if (fallingBack) return;
            baseMap = BASE_MAPS.find((b) => b.name === event.name).id;
            rememberBaseMap(baseMap);
            baseNote = "";
            drawRaiCells(false);
            showMapNote();
        });
        // A base map that sends nothing (unreachable, or its key refuses this
        // address) gives way to the next one that has not failed, saying so.
        // Not remembered: the choice stands for the next visit. The maps of
        // one service (天地图's road, imagery, terrain) share its server and
        // key, so one refused rules out all of them.
        const refused = new Set();
        const service = (id) => id.split("-")[0];
        for (const b of BASE_MAPS)
            whenRefused(layers[b.name], () => {
                for (const n of BASE_MAPS) if (service(n.id) === service(b.id)) refused.add(n.id);
                if (baseMap !== b.id) return;
                const next = BASE_MAPS.find((n) => !refused.has(n.id));
                if (!next) return;
                fallingBack = true;
                speciesMap.removeLayer(layers[b.name]);
                layers[next.name].addTo(speciesMap);
                fallingBack = false;
                baseMap = next.id;
                baseNote = t("species", "map_fallback", { from: b.name, to: next.name });
                drawRaiCells(false);
                showMapNote();
            });
        speciesMap.setView([35, 101], 5);
    }
    // The map may have just been shown: measure it before fitting cells.
    speciesMap.invalidateSize();
    setTimeout(() => speciesMap.invalidateSize(), 30);

    const collections = JSON.stringify([
        ...speciesState.collections,
    ]);
    const deployments = JSON.stringify([
        ...speciesState.deployments,
    ]);
    let points;
    try {
        points = JSON.parse(
            state.explorer.deployment_points_json(
                speciesState.project,
                collections,
                deployments,
                selectedSpecies,
            ),
        );
    } catch (error) {
        speciesMapLayer?.remove();
        raiLegendCtl?.remove();
        showError(error.message || String(error));
        return;
    }
    // A deployment without a place, or without the days it worked, can't
    // be counted: its events have no cell or no effort to divide by.
    const usable = points.filter((p) => p.lat != null && p.lon != null && p.camera_days > 0);
    if (usable.length < points.length)
        setMapNote(t("species", "map_left_out", {
            n: points.length - usable.length,
            total: points.length,
        }));
    raiPoints = usable;
    drawRaiCells(true);
}

// The map's note: what it says about the table, then why its base map is
// not the one chosen, when it is not.
let mapNoteText = "";
function setMapNote(text) {
    mapNoteText = text;
    showMapNote();
}
function showMapNote() {
    document.getElementById("species-map-note").textContent = [mapNoteText, baseNote].filter(Boolean).join(" ");
}

// The cells on the base map shown (shifted to GCJ-02 on AMap); `fit` frames
// them, as for a new species, but not when only the base map changed.
function drawRaiCells(fit) {
    if (!speciesMap) return;
    const byPoint = raiScale.value === "point";
    const cells = byPoint ? raiPoints : gridRai(raiPoints, Number(raiScale.value));
    if (speciesMapLayer) speciesMapLayer.remove();
    speciesMapLayer = L.layerGroup().addTo(speciesMap);
    if (!cells.length) {
        raiLegendCtl?.remove();
        return;
    }
    const maxRai = cells.reduce((max, c) => Math.max(max, rai(c)), 0);
    const bounds = [];
    for (const c of cells) {
        const value = rai(c);
        const style = {
            color: "#5a5a5a",
            weight: byPoint ? 1 : 0.5,
            fillColor: raiColor(maxRai ? value / maxRai : 0),
            fillOpacity: byPoint ? 0.9 : 0.7,
        };
        let layer;
        let detail;
        if (byPoint) {
            const point = onBaseMap(baseMap, c.lat, c.lon);
            layer = L.circleMarker(point, { ...style, radius: 6 });
            bounds.push(point);
            detail = t("species", "map_site", { name: escHtml(c.deployment) });
        } else {
            const corners = [onBaseMap(baseMap, c.lat0, c.lon0), onBaseMap(baseMap, c.lat1, c.lon1)];
            layer = L.rectangle(corners, style);
            bounds.push(...corners);
            detail = t("species", "map_detected", { hits: c.hits, total: c.total });
        }
        const effort = t("species", "map_effort", { events: c.events, days: Number(c.camera_days.toFixed(2)) });
        layer.bindTooltip(`RAI <b>${value.toFixed(1)}</b><br>${effort}<br>${detail}`, { sticky: true })
            .addTo(speciesMapLayer);
    }
    if (fit)
        speciesMap.fitBounds(bounds, {
            padding: [24, 24],
            maxZoom: 12,
        });
    drawRaiLegend(maxRai);
}

// Bin deployment points into ~`km` cells (fixed lon scale at the mean
// latitude so cells align) and compute RAI = events/camera_days*100.
function gridRai(points, km) {
    if (!points.length) return [];
    const dLat = km / 111;
    const dLon = km / (111 * Math.cos((gridReferenceLatitude * Math.PI) / 180));
    const cells = new Map();
    for (const p of points) {
        const gi = Math.floor(p.lat / dLat),
            gj = Math.floor(p.lon / dLon);
        const key = gi + "|" + gj;
        let c = cells.get(key);
        if (!c) {
            c = {
                lat0: gi * dLat,
                lat1: (gi + 1) * dLat,
                lon0: gj * dLon,
                lon1: (gj + 1) * dLon,
                events: 0,
                camera_days: 0,
                total: 0,
                hits: 0,
            };
            cells.set(key, c);
        }
        c.total++;
        if (p.events > 0) c.hits++;
        c.events += p.events || 0;
        c.camera_days += p.camera_days || 0;
    }
    return [...cells.values()];
}

function rai(point) {
    return point.events / point.camera_days * 100;
}

// YlGn-style scale (0..1) matching the reference "observations per 100 trap nights".
function raiColor(t) {
    t = Math.max(0, Math.min(1, t));
    const stops = [
        [255, 255, 229],
        [120, 198, 121],
        [0, 90, 50],
    ];
    const seg = t < 0.5 ? 0 : 1,
        u = t < 0.5 ? t / 0.5 : (t - 0.5) / 0.5;
    const a = stops[seg],
        b = stops[seg + 1];
    const c = a.map((v, i) => Math.round(v + (b[i] - v) * u));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function drawRaiLegend(maxRai) {
    if (raiLegendCtl) raiLegendCtl.remove();
    raiLegendCtl = L.control({ position: "bottomright" });
    raiLegendCtl.onAdd = () => {
        const div = L.DomUtil.create("div", "rai-legend");
        div.innerHTML =
            `<div>${t("species", "map_legend")}</div>` +
            `<span class="bar" style="background:linear-gradient(to right, ${raiColor(0)}, ${raiColor(0.5)}, ${raiColor(1)})"></span>` +
            `<span class="ends"><span>0</span><span>${maxRai.toFixed(1)}</span></span>`;
        return div;
    };
    raiLegendCtl.addTo(speciesMap);
}

export function updateOpenTimeButton() {
    const btn = document.getElementById("species-open-time");
    btn.disabled = !selectedSpecies;
    btn.textContent = selectedSpecies
        ? t("species", "open_time_named", { name: selectedSpecies })
        : t("species", "open_time");
}

function openSpeciesTime() {
    const name = selectedSpecies;
    if (!name || !state.fullExplorer) return;
    const collections = JSON.stringify([
        ...speciesState.collections,
    ]);
    const deployments = JSON.stringify([
        ...speciesState.deployments,
    ]);
    let scoped;
    try {
        scoped = state.fullExplorer.species_time_explorer(
            speciesState.project,
            collections,
            deployments,
            name,
        );
    } catch (err) {
        showError(err && err.message ? err.message : String(err));
        return;
    }
    const light = JSON.parse(scoped.light_metadata_json());
    if (!light.range_start) {
        state.explorer = scoped;
        state.metadata = light;
        showMode("time");
        timeScopeSection.classList.add("hidden");
        showTimePlaceholders(light.has_time_columns ? "time_no_valid" : "time_columns_missing");
        return;
    }
    state.explorer = scoped;
    state.metadata = JSON.parse(scoped.metadata_json());
    selectedSpecies = name;
    // Show this species' time-analysis views; mark the Time tab active so the
    // Species tab is the clear way back (no separate banner needed).
    showMode("time");
    // This view is already scoped to one species — no collection scope.
    timeScopeSection.classList.add("hidden");
    populateControls();
    renderAll();
    document
        .getElementById("section-overview")
        .scrollIntoView({ behavior: "smooth", block: "start" });
}
