import { t } from "./i18n.js";
import { escAttr, escHtml } from "./util.js";

const fmt = n => Number(n).toLocaleString();
const FACET_SHOWN = 8;
const groupOrder = ["species", "ratings", "media", "deployments", "date", "time", "individuals",
    "behavior", "sex", "life_stage", "count", "notes", "keywords", "folders"];
const folded = new Set(groupOrder.slice(4));

function activeFilters(filters, fieldLabel, facetLabel) {
    const chips = [];
    for (const [key, raw] of Object.entries(filters)) {
        if (raw === null || raw === "" || (key === "changed" && !raw)) continue;
        for (const [i, value] of (Array.isArray(raw) ? raw : [raw]).entries()) {
            let label = facetLabel(key, value);
            if (key === "video") label = t("review", value ? "videos" : "photos");
            if (key === "has_note") label = t("review", value ? "has_note" : "no_note");
            if (key === "changed") label = fieldLabel(key);
            if (key === "ratings") label = value > 0 ? "★".repeat(value) : t("review", value ? "rating_rejected" : "rating_none");
            if (key === "keywords") label = "#" + value;
            if (key.endsWith("_count")) label = t("observation", "count") + (key === "min_count" ? " ≥ " : " ≤ ") + value;
            if (value === "") label = t("review", key === "species" ? "none_species" : key === "individuals" ? "none_individual" : "none_deployment");
            chips.push(`<button type="button" class="secondary" data-clear="${key}" data-at="${i}">${escHtml(String(label))} ×</button>`);
        }
    }
    document.getElementById("rv-active").innerHTML = chips.join("");
}

export function renderFilters(root, filters, counts, source, state, fieldLabel, facetLabel) {
    const { facetLists, facetOpen, facetQuery } = state;
    activeFilters(filters, fieldLabel, facetLabel);
    const scrollTop = root.scrollTop;
    const groups = new Map();

    const header = `<div class="rv-filter-head">
        <span class="rv-filter-title">${escHtml(t("review", "filters"))}</span>
        <button type="button" class="link-button" data-action="clear-filters">${escHtml(t("review", "clear_filters"))}</button>
    </div>`;

    if (counts.has_notes || filters.text || filters.has_note !== null) groups.set("notes", `<legend>${fieldLabel("description")}</legend>
        <input type="search" class="rv-facet-search" data-search="notes" placeholder="${escAttr(t("review", "search"))}" value="${escAttr(filters.text)}">
        <select class="rv-level" data-action="has-note" aria-label="${fieldLabel("description")}">
            ${[null,true,false].map((v,i) => `<option value="${i}"${filters.has_note === v ? " selected" : ""}>${t("review", ["all","has_note","no_note"][i])}</option>`).join("")}
        </select>`);
    const [photos, videos] = counts.media_types;
    const types = [["all", null, photos + videos], ["photos", false, photos], ["videos", true, videos]];
    groups.set("media", `
        <legend>${escHtml(t("review", "media_type"))}</legend>
        ${types.map(([key, value, n]) => `<label class="rv-check"><input type="radio" name="rv-media-type" data-action="media-type" value="${key}"${value === filters.video ? " checked" : ""}><span class="rv-check-label">${escHtml(t("review", key))}</span><span class="rv-count">${fmt(n)}</span></label>`).join("")}
    `);

    // Ratings: one row per value.
    const ratingRows = [];
    for (let r = -1; r <= 5; r++) {
        const n = counts.ratings[r + 1];
        if (r === -1 && !n && !filters.ratings.includes(-1)) continue;
        const label =
            r === -1 ? t("review", "rating_rejected") : r === 0 ? t("review", "rating_none") : "★".repeat(r);
        ratingRows.push(checkRow("ratings", String(r), label, n, filters.ratings.includes(r)));
    }
    groups.set("ratings", `
        <legend>${escHtml(t("review", "rating"))}</legend>
        ${ratingRows.join("")}
    `);

    const facetSpecs = [
        ["species", counts.species, t("review", "none_species")],
        ...["keywords", "behavior", "sex", "life_stage"].map(k => [k, counts[k], ""]),
        ["individuals", counts.individuals, t("review", "none_individual")],
        ["deployments", counts.deployments, t("review", "none_deployment")],
        ["folders", counts.folders, t("review", "none_deployment")],
    ];
    for (const [facet, values, none] of facetSpecs) {
        // Nothing to choose between: a column with one value, or none at all.
        // The deployment group stays while its path level can be changed, or
        // a level that leaves one deployment could not be changed back.
        const levelChoice = facet === "deployments" && !source.from_column && source.levels.length > 1;
        for (const chosen of filters[facet]) {
            if (!values.some(([v]) => v === chosen)) values.push([chosen, 0]);
        }
        if (values.length <= (none && !values.some(([,n]) => n < counts.total) ? 1 : 0) && !filters[facet].length && !levelChoice) continue;
        const query = (facetQuery[facet] || "").toLowerCase();
        const visible = values.filter(([v]) => !query || v.toLowerCase().includes(query) || facetLabel(facet, v).toLowerCase().includes(query));
        facetLists[facet] = visible.map(([v]) => v);
        // A search shows every match; otherwise a long list is cut short.
        const long = !query && visible.length > FACET_SHOWN + 2;
        const rows = visible
            .map(([v, n], i) => ({ v, n, i }))
            .filter(({ v, i }) => !long || facetOpen[facet] || i < FACET_SHOWN || filters[facet].includes(v))
            .map(({ v, n, i }) => checkRow(facet, String(i), v === "" ? none : facetLabel(facet, v), n, filters[facet].includes(v), v === ""));
        const more = long
            ? `<button type="button" class="link-button rv-facet-more" data-action="facet-more" data-facet="${facet}">${escHtml(
                  t("review", facetOpen[facet] ? "show_fewer" : "show_all", { n: visible.length.toLocaleString() }),
              )}</button>`
            : "";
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
        groups.set(facet, `
            <legend>${escHtml(fieldLabel(facet))}</legend>
            ${levelControl}${search}
            <div class="rv-facet-list" data-list="${facet}">${rows.join("")}</div>${more}
        `);
    }

    if (counts.has_counts || filters.min_count !== null || filters.max_count !== null) groups.set("count", `
        <legend>${fieldLabel("count")}</legend>
        <div class="rv-dates">${["min_count","max_count"].map(k => `<label>${fieldLabel(k)}<input type="number" min="0" max="4294967295" data-limit="${k}" value="${filters[k] ?? ""}"></label>`).join("")}</div>
    `);
    groups.set("date", `
        <legend>${escHtml(t("review", "date"))}</legend>
        <div class="rv-dates">
            <label>${escHtml(t("review", "date_from"))}<input type="date" data-date="from" value="${escAttr(filters.from)}"></label>
            <label>${escHtml(t("review", "date_to"))}<input type="date" data-date="to" value="${escAttr(filters.to)}"></label>
        </div>
    `);
    const overnight = filters.time_from && filters.time_to && filters.time_from > filters.time_to;
    groups.set("time", `
        <legend>${escHtml(t("review", "time_of_day"))}</legend>
        <div class="rv-dates">
            <label>${escHtml(t("review", "date_from"))}<input type="time" data-date="time_from" value="${escAttr(filters.time_from)}"></label>
            <label>${escHtml(t("review", "date_to"))}<input type="time" data-date="time_to" value="${escAttr(filters.time_to)}"></label>
        </div>
        ${overnight ? `<p class="rv-facet-note">${escHtml(t("review", "time_overnight"))}</p>` : ""}
    `);
    const changed = `<label class="checkbox-inline rv-changed-only">
        <input type="checkbox" data-action="changed-only"${filters.changed ? " checked" : ""}>
        ${escHtml(t("review", "changed_only"))}
    </label>`;

    const active = document.activeElement?.dataset?.search;
    root.innerHTML = header + groupOrder.filter(key => groups.has(key)).map(key =>
        `<fieldset class="rv-facet" data-group="${key}">${groups.get(key)}</fieldset>`
    ).join("") + changed;
    for (const legend of root.querySelectorAll("legend")) {
        const group = legend.parentElement;
        const id = group.dataset.group;
        const button = document.createElement("button");
        button.className = "link-button";
        button.type = "button";
        button.textContent = legend.textContent;
        const update = () => {
            legend.parentElement.classList.toggle("folded", folded.has(id));
            button.setAttribute("aria-expanded", String(!folded.has(id)));
        };
        button.onclick = () => {
            if (folded.has(id)) folded.delete(id);
            else folded.add(id);
            update();
        };
        legend.replaceChildren(button);
        update();
    }
    root.scrollTop = scrollTop;
    if (active) {
        const input = root.querySelector(`[data-search="${active}"]`);
        input?.focus({ preventScroll: true });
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
