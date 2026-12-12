// Deployment info and taxonomy the table itself lacks, imported from a
// trap_info sheet, a Camtrap DP deployments.csv or a taglist; and which
// species are left out of the counts. What is added here is
// written over the table's own values in the species view (see
// SpeciesData::set_deployment_info / set_taxonomy / set_excluded); the table
// is not changed. To fill in what is missing, export, fill in and import.

import { t } from "./i18n.js";
import { state } from "./state.js";
import { readSheet } from "./sheet.js";
import { matchDeployments, matchTaxonomy } from "./side-tables.js";
import { csvCell } from "./util.js";
import { downloadTrapInfoTemplate } from "../trap_info_export.js";

// Added values by deployment and by species. A field that is null (or
// missing) leaves the table's own value. `excluded`: species the reader left
// out; `included`: non-animals (taglist rank null, left out by default) the
// reader counts after all.
const added = { deployments: new Map(), species: new Map(), excluded: new Set(), included: new Set() };
const NOTHING_ADDED = { deployments: new Map(), species: new Map(), excluded: new Set(), included: new Set() };
// The table all this was added to: app.js keys each table it opens, and a
// table read again (Reload, another path level) keeps its key. Another
// table starts with nothing added, so one survey's deployment D1 never
// takes another's coordinates.
let owner;
const pendingImports = new Map();

const DEPLOYMENT_COLUMNS = ["latitude", "longitude", "camera_days"];
export const PROTECTION_COLUMNS = ["protectLevelNationalKey", "protectLevelIUCN", "protectLevelRCB"];
const TAXON_COLUMNS = ["scientificName", "classCN", "orderCN", "familyCN", "genusCN", "rank", ...PROTECTION_COLUMNS];

// The open table's own values: [{ deployment, latitude, ... }], [{ species, ... }].
let own = { explorer: null, deployments: [], species: [] };
let importKind = null;
let lastResult = null; // { key, params } of the last import, re-translated on language change
let onChange = () => {};

const el = {
    card: document.getElementById("species-info"),
    depStatus: document.getElementById("info-dep-status"),
    taxStatus: document.getElementById("info-tax-status"),
    result: document.getElementById("info-result"),
    glance: document.getElementById("info-glance"),
    file: document.getElementById("info-file"),
};

const present = (v) => v != null && v !== "";

function merged(ownRow, extra, fields) {
    const out = { ...ownRow };
    for (const f of fields) if (extra && present(extra[f])) out[f] = extra[f];
    return out;
}

export function deploymentInfo(name) {
    const ownRow = own.deployments.find((d) => d.deployment === name) || { deployment: name };
    return merged(ownRow, added.deployments.get(name), DEPLOYMENT_COLUMNS);
}

const speciesInfo = (row, from = added) => merged(row, from.species.get(row.species), TAXON_COLUMNS);

const nonAnimal = (row) => row.rank === "null";

function isNonAnimal(name) {
    const ownRow = own.species.find((s) => s.species === name) || { species: name };
    return nonAnimal(speciesInfo(ownRow));
}

const excludedRow = (row, from = added) =>
    from.excluded.has(row.species) || (nonAnimal(speciesInfo(row, from)) && !from.included.has(row.species));

const isExcluded = (name) => excludedRow(own.species.find((s) => s.species === name) || { species: name });

/// Leave a species out of the counts, or count it again.
export function excludeSpecies(name, exclude) {
    setExcluded(name, exclude);
    commit();
}

function setExcluded(name, exclude) {
    const byDefault = isNonAnimal(name);
    added.excluded.delete(name);
    added.included.delete(name);
    if (exclude && !byDefault) added.excluded.add(name);
    if (!exclude && byDefault) added.included.add(name);
}

/// The table's species left out of the counts, by name: [{ species, nonAnimal }].
export function excludedSpecies() {
    return own.species
        .filter((row) => excludedRow(row))
        .map((s) => s.species)
        .sort()
        .map((species) => ({ species, nonAnimal: isNonAnimal(species) }));
}

/// Hand the added info to an explorer: a newly opened table (`key` from
/// app.js), or the open one after a change. Another table than the one it
/// was added to gets nothing added, only its own non-animals left out.
export function applyAddedInfo(explorer, key = owner) {
    if (!explorer?.set_deployment_info) return;
    const from = key === owner ? added : NOTHING_ADDED;
    const deployments = [...from.deployments].map(([deployment, v]) => ({ deployment, ...v }));
    const species = [...from.species].map(([name, v]) => ({ species: name, ...v }));
    explorer.set_deployment_info(JSON.stringify(deployments));
    explorer.set_taxonomy(JSON.stringify(species));
    // A table just opened has its own non-animals.
    const ownSpecies =
        explorer === own.explorer
            ? own.species
            : explorer.species_available()
              ? JSON.parse(explorer.species_overview_json())
              : [];
    explorer.set_excluded(JSON.stringify(ownSpecies.filter((row) => excludedRow(row, from)).map((s) => s.species)));
}

/// The table now open in the analysis views: if it is not the one the info
/// was added to, forget the info (called once the table has opened, so one
/// that fails to open leaves it).
export function keepAddedInfoFor(key) {
    if (key === owner) return;
    owner = key;
    pendingImports.clear();
    for (const part of Object.values(added)) part.clear();
    lastResult = null;
}

/// Read the open table's own values and show the card. `changed` is called
/// after the added info changes, to redraw the species view. The card is one
/// line until opened; it opens itself when the table has events for the RAI
/// map (`mapCounts`) but no deployment it can place and divide by.
export function initSpeciesInfo(changed, mapCounts = false) {
    onChange = changed;
    const explorer = state.fullExplorer || state.explorer;
    own = {
        explorer,
        deployments: JSON.parse(explorer.deployment_overview_json()),
        species: JSON.parse(explorer.species_overview_json()),
    };
    if (!el.card.dataset.wired) wire();
    el.card.dataset.wired = "1";
    lastResult = null;
    renderStatus();
    const gaps = deploymentGaps();
    el.card.open = mapCounts && gaps.total > 0 && gaps.usable === 0;
}

// Use the full table, including imported coordinates, so scope filters cannot
// move a deployment across the grid by changing the longitude scale.
export let gridReferenceLatitude = 0;

function mergedDeployments() {
    return own.deployments.map((row) => merged(row, added.deployments.get(row.deployment), DEPLOYMENT_COLUMNS));
}

/// How many deployments the map has to leave out, for its note.
export function deploymentGaps() {
    const rows = mergedDeployments();
    return {
        total: rows.length,
        coords: rows.filter((d) => present(d.latitude) && present(d.longitude)).length,
        days: rows.filter((d) => present(d.camera_days)).length,
        usable: rows.filter((d) => present(d.latitude) && present(d.longitude) && Number(d.camera_days) > 0).length,
    };
}

function renderStatus() {
    const deps = mergedDeployments();
    const located = deps.filter((d) => present(d.latitude) && present(d.longitude));
    gridReferenceLatitude = located.length
        ? located.reduce((sum, d) => sum + Number(d.latitude), 0) / located.length
        : 0;
    const species = own.species.map((row) => speciesInfo(row));
    const depRow = document.getElementById("info-deployments");
    depRow.hidden = !deps.length;
    el.depStatus.textContent = t("info", "dep_status", {
        n: deps.length,
        coords: located.length,
        days: deps.filter((d) => present(d.camera_days)).length,
    });
    const excluded = excludedSpecies().length;
    el.taxStatus.textContent = t("info", excluded ? "tax_status_excluded" : "tax_status", {
        n: species.length,
        done: species.filter((s) => present(s.classCN)).length,
        excluded,
    });
    // The closed card's one line: both statuses.
    el.glance.textContent = [deps.length ? el.depStatus.textContent : "", el.taxStatus.textContent]
        .filter(Boolean)
        .join(" · ");
    document.getElementById("info-dep-clear").hidden = !added.deployments.size;
    document.getElementById("info-tax-clear").hidden =
        !added.species.size && !added.excluded.size && !added.included.size;
    el.result.textContent = lastResult ? t("info", lastResult.key, lastResult.params) : "";
    el.result.classList.toggle("is-error", Boolean(lastResult?.error));
}

export function applySpeciesInfoText() {
    const set = (id, key) => {
        const node = document.getElementById(id);
        if (node) node.textContent = t("info", key);
    };
    set("info-title", "title");
    set("info-toggle", "toggle");
    set("info-copy", "copy");
    set("info-dep-label", "deployments");
    set("info-tax-label", "species");
    set("info-dep-import", "dep_import");
    set("info-tax-import", "tax_import");
    set("info-dep-export", "dep_export");
    set("info-tax-export", "tax_export");
    set("info-dep-clear", "clear");
    set("info-tax-clear", "clear");
    if (own.deployments.length || own.species.length) renderStatus();
}

function wire() {
    document.getElementById("info-dep-import").addEventListener("click", () => chooseFile("deployments"));
    document.getElementById("info-tax-import").addEventListener("click", () => chooseFile("species"));
    document.getElementById("info-dep-export").addEventListener("click", exportTrapInfo);
    document.getElementById("info-tax-export").addEventListener("click", exportTaglist);
    document.getElementById("info-dep-clear").addEventListener("click", () => clear("deployments"));
    document.getElementById("info-tax-clear").addEventListener("click", () => clear("species"));
    el.file.addEventListener("change", async () => {
        const file = el.file.files[0];
        el.file.value = "";
        if (file) await importFile(importKind, file);
    });
}

function chooseFile(kind) {
    importKind = kind;
    el.file.click();
}

/// Import a sheet into the added info. Exported for tests and drops.
export async function importFile(kind, file) {
    const request = Symbol();
    pendingImports.set(kind, request);
    let rows;
    try {
        rows = await readSheet(file);
    } catch (error) {
        if (pendingImports.get(kind) !== request) return;
        lastResult = { error: true, key: error.code === "not_utf8" ? "err_not_utf8" : "err_unreadable", params: { file: file.name } };
        renderStatus();
        return;
    }
    if (pendingImports.get(kind) !== request) return;
    const names =
        kind === "deployments" ? own.deployments.map((d) => d.deployment) : own.species.map((s) => s.species);
    const result = kind === "deployments" ? matchDeployments(rows, names) : matchTaxonomy(rows, names);
    const prefix = kind === "deployments" ? "dep" : "tax";
    if (result.error) {
        lastResult = {
            error: true,
            key: `${prefix}_${result.error}`,
            params: { file: file.name, rows: result.rows ?? 0 },
        };
        renderStatus();
        return;
    }
    const target = added[kind];
    const exclusions = [];
    for (const [name, { exclude, ...values }] of result.entries) {
        const next = { ...(target.get(name) || {}) };
        for (const [field, value] of Object.entries(values)) if (present(value)) next[field] = value;
        target.set(name, next);
        if (exclude != null) exclusions.push([name, exclude]);
    }
    // A taglist this page wrote says which species were left out, and which
    // non-animals were counted (after the ranks above are in).
    for (const [name, exclude] of exclusions) setExcluded(name, exclude);
    lastResult =
        kind === "deployments"
            ? {
                  key: result.unmatched.length ? "dep_imported_some" : "dep_imported",
                  params: {
                      file: file.name,
                      column: String(result.key).trim(),
                      rows: result.rows,
                      matched: result.matched,
                      n: result.entries.size,
                      names: shortList(result.unmatched),
                  },
              }
            : {
                  key: "tax_imported",
                  params: { file: file.name, column: String(result.key).trim(), n: result.matched, total: names.length },
              };
    commit(true);
}

function shortList(names) {
    const shown = names.slice(0, 5).join(", ");
    return names.length > 5 ? t("info", "and_more", { names: shown, n: names.length - 5 }) : shown;
}

function clear(kind) {
    pendingImports.delete(kind);
    added[kind].clear();
    if (kind === "species") {
        added.excluded.clear();
        added.included.clear();
    }
    lastResult = null;
    commit();
}

// Apply the added info and redraw.
function commit() {
    applyAddedInfo(state.fullExplorer);
    renderStatus();
    onChange();
}

// ---- export -----------------------------------------------------------

function exportTrapInfo() {
    const seen = new Map((state.fullMetadata?.deployment_options || []).map((o) => [o.deployment, o]));
    const options = own.deployments.map((d) => {
        const info = deploymentInfo(d.deployment);
        return {
            ...(seen.get(d.deployment) || {}),
            deployment: d.deployment,
            latitude: info.latitude,
            longitude: info.longitude,
            camera_days: info.camera_days,
        };
    });
    downloadTrapInfoTemplate(options, "trap_info.xlsx");
}

function exportTaglist() {
    const header = [
        "species",
        "mazeScientificName",
        "classCN",
        "orderCN",
        "familyCN",
        "genusCN",
        "rank",
        ...PROTECTION_COLUMNS,
        "exclude",
    ];
    const lines = own.species.map((row) => {
        const s = speciesInfo(row);
        return [
            s.species,
            s.scientificName,
            s.classCN,
            s.orderCN,
            s.familyCN,
            s.genusCN,
            s.rank,
            ...PROTECTION_COLUMNS.map((f) => s[f]),
            isExcluded(s.species) ? "1" : added.included.has(s.species) ? "0" : "",
        ]
            .map((v) => csvCell(v ?? ""))
            .join(",");
    });
    const blob = new Blob(["﻿" + header.join(",") + "\n" + lines.join("\n") + "\n"], {
        type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "taglist.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
