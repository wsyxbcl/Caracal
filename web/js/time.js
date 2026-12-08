// Time analysis: the overview, per-deployment detail, hour-of-day heatmap and
// deployment inventory, their controls, and the scope picker for large tables.

import {
    downloadTrapInfoTemplate,
    sortDeploymentOptions,
} from "../trap_info_export.js";
import { deploymentInfo } from "./species-info.js";
import {
    highlightDeployment,
    mountSvg,
    openFullscreen,
    setDeploymentAxisHost,
} from "./chart-frame.js";
import { clearError, showError, showErrorKey } from "./errors.js";
import { bucketLabel, t } from "./i18n.js";
import { state } from "./state.js";
import { escAttr, escHtml } from "./util.js";

const controlsPanel = document.getElementById("controls-panel");
// Time-analysis scope (lazy render for big multi-collection imports).
export const timeScopeSection = document.getElementById("time-scope");
const timeProjectSelect = document.getElementById("time-project");
const timeCollectionSelect = document.getElementById("time-collection");
export const timeScopeHint = document.getElementById("time-scope-hint");
// Above this many deployments a whole-dataset overview heatmap is too
// big to render/read, so require a collection scope first.
export const LAZY_TIME_THRESHOLD = 120;
export const bucketSelect = document.getElementById("bucket-select");
const deploymentSelect =
    document.getElementById("deployment-select");
const pathLevelControl =
    document.getElementById("path-level-control");
export const pathLevelLabel = document.getElementById("path-level-label");
export const pathLevelSelect =
    document.getElementById("path-level-select");
const pathLevelHint = document.getElementById("path-level-hint");
export const overviewFrame = document.getElementById("overview-frame");
export const overviewPlaceholder = document.getElementById(
    "overview-placeholder",
);
export const detailFrame = document.getElementById("detail-frame");
export const detailPlaceholder =
    document.getElementById("detail-placeholder");
export const hourFrame = document.getElementById("hour-frame");
export const hourPlaceholder = document.getElementById("hour-placeholder");
const inventoryFrame = document.getElementById("inventory-frame");
export const inventoryPlaceholder = document.getElementById(
    "inventory-placeholder",
);
export const exportInventoryButton = document.getElementById(
    "export-inventory-xlsx",
);
const detailCaption = document.getElementById("detail-caption");
export const detailCopy = document.getElementById("detail-copy");

// Populate the path-level selector from a probe result (no explorer yet).
// Only the path-level control is shown; the other controls need a
// successful load.
export function populatePathLevelChooser(probe) {
    pathLevelLabel.textContent = t("static", "path_level_label");
    pathLevelSelect.innerHTML = "";
    for (const level of probe.path_levels || []) {
        const node = document.createElement("option");
        node.value = String(level.index);
        const suffix =
            level.index === probe.detected_path_index
                ? ` ${t("static", "path_level_detected")}`
                : "";
        node.textContent = `${level.index}: ${level.name}${suffix}`;
        pathLevelSelect.appendChild(node);
    }
    if (probe.detected_path_index != null) {
        pathLevelSelect.value = String(probe.detected_path_index);
    }
    pathLevelControl.classList.remove("hidden");
    pathLevelHint.classList.add("hidden");
    bucketSelect.closest(".control").classList.add("hidden");
    deploymentSelect.closest(".control").classList.add("hidden");
    controlsPanel.classList.remove("hidden");
}

function deploymentNames() {
    return new Set(
        (state.metadata?.deployment_options || []).map(
            (option) => option.deployment,
        ),
    );
}

function deploymentOption(deployment) {
    return (
        (state.metadata?.deployment_options || []).find(
            (option) => option.deployment === deployment,
        ) || null
    );
}

export function updateDetailText() {
    if (!state.metadata || !deploymentSelect.value) {
        detailCopy.textContent = t("static", "detail_copy_base");
        detailCaption.textContent = "";
        return;
    }

    const option = deploymentOption(deploymentSelect.value);
    if (!option) {
        detailCopy.textContent = t("static", "detail_copy_base");
        detailCaption.textContent = "";
        return;
    }

    detailCopy.textContent = t("dynamic", "detail_copy_selected", {
        deployment: option.deployment,
    });
    detailCaption.textContent = t("dynamic", "detail_caption", {
        count: option.event_count_display,
        start: option.first_seen,
        end: option.last_seen,
        media_breakdown: option.media_breakdown,
    });
}

function sortedDeploymentOptions() {
    return sortDeploymentOptions(
        state.metadata?.deployment_options || [],
    );
}

export function renderInventory() {
    if (!state.metadata?.deployment_options?.length) {
        inventoryFrame.innerHTML = `<div class="placeholder">${t("static", "inventory_empty")}</div>`;
        exportInventoryButton.disabled = true;
        return;
    }

    exportInventoryButton.disabled = false;

    const table = document.createElement("table");
    const thead = document.createElement("thead");
    const headerRow = document.createElement("tr");
    for (const title of [
        t("static", "inventory_header_deployment"),
        t("static", "inventory_header_media_count"),
        t("static", "inventory_header_first_seen"),
        t("static", "inventory_header_last_seen"),
        t("static", "inventory_header_media_types"),
    ]) {
        const th = document.createElement("th");
        th.textContent = title;
        headerRow.appendChild(th);
    }
    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const option of sortedDeploymentOptions()) {
        const row = document.createElement("tr");

        const deployment = document.createElement("td");
        deployment.className = "mono";
        deployment.textContent = option.deployment;
        row.appendChild(deployment);

        const mediaCount = document.createElement("td");
        mediaCount.textContent = option.event_count_display;
        row.appendChild(mediaCount);

        const firstSeen = document.createElement("td");
        firstSeen.textContent = option.first_seen;
        row.appendChild(firstSeen);

        const lastSeen = document.createElement("td");
        lastSeen.textContent = option.last_seen;
        row.appendChild(lastSeen);

        const media = document.createElement("td");
        media.textContent = option.media_breakdown;
        row.appendChild(media);

        tbody.appendChild(row);
    }

    table.appendChild(tbody);
    inventoryFrame.replaceChildren(table);
}

export function populateControls() {
    state.timePlaceholder = null;
    deploymentSelect.innerHTML = "";
    for (const option of state.metadata.deployment_options) {
        const node = document.createElement("option");
        node.value = option.deployment;
        node.textContent = `${option.deployment} (${option.event_count_display})`;
        deploymentSelect.appendChild(node);
    }

    bucketSelect.value = state.metadata.default_bucket;
    deploymentSelect.value = state.metadata.default_deployment;
    highlightDeployment(null);
    // Restore controls that the path-level fallback may have hidden.
    bucketSelect.closest(".control").classList.remove("hidden");
    deploymentSelect.closest(".control").classList.remove("hidden");
    populatePathLevelControl();
    controlsPanel.classList.remove("hidden");
}

export function populatePathLevelControl() {
    if (!state.metadata?.deployment_from_path) {
        pathLevelControl.classList.add("hidden");
        pathLevelHint.classList.add("hidden");
        pathLevelSelect.innerHTML = "";
        return;
    }

    pathLevelSelect.innerHTML = "";
    for (const level of state.metadata.path_levels || []) {
        const node = document.createElement("option");
        node.value = String(level.index);
        const suffix =
            level.index === state.metadata.detected_path_index
                ? ` ${t("static", "path_level_detected")}`
                : "";
        node.textContent = `${level.index}: ${level.name}${suffix}`;
        pathLevelSelect.appendChild(node);
    }
    if (state.metadata.deploy_path_index != null) {
        pathLevelSelect.value = String(state.metadata.deploy_path_index);
    }
    pathLevelControl.classList.remove("hidden");

    const sample = (state.metadata.path_levels || [])
        .map((level) => level.name)
        .join("/");
    pathLevelHint.textContent = t("static", "path_level_hint", {
        sample,
    });
    pathLevelHint.classList.remove("hidden");
}

export function chartTheme() {
    return document.documentElement.getAttribute("data-theme") ===
        "dark"
        ? "dark"
        : "light";
}

async function renderOverview() {
    const svgMarkup = state.explorer.render_overview(
        bucketSelect.value,
        chartTheme(),
    );
    mountSvg(overviewFrame, svgMarkup, {
        saveAs: `overview_${bucketSelect.value}`,
        zoomable: true,
        deploymentAxis: true,
        rowHighlight: true,
        fullscreenable: true,
        onFullscreen: () =>
            openFullscreen({
                title: t("chart", "overview_title"),
                subtitle: t("chart", "overview_subtitle", {
                    bucket: bucketLabel(bucketSelect.value),
                }),
                svgMarkup,
                deploymentAxis: true,
                rowHighlight: true,
            }),
    });
}

async function renderDetail() {
    const deployment = deploymentSelect.value;
    const svgMarkup = state.explorer.render_detail(
        deployment,
        chartTheme(),
    );
    mountSvg(detailFrame, svgMarkup, {
        saveAs: `detail_${deployment}`,
        zoomable: true,
        fullscreenable: true,
        onFullscreen: () =>
            openFullscreen({
                title: t("chart", "detail_title", { deployment }),
                subtitle: t("chart", "detail_subtitle"),
                svgMarkup,
                deploymentAxis: false,
                rowHighlight: false,
            }),
    });
    updateDetailText();
}

async function renderHour() {
    const svgMarkup = state.explorer.render_hour_heatmap(chartTheme());
    mountSvg(hourFrame, svgMarkup, {
        saveAs: "hour_of_day",
        zoomable: true,
        deploymentAxis: true,
        rowHighlight: true,
        fullscreenable: true,
        onFullscreen: () =>
            openFullscreen({
                title: t("chart", "hour_title"),
                subtitle: t("chart", "hour_subtitle"),
                svgMarkup,
                deploymentAxis: true,
                rowHighlight: true,
            }),
    });
}

export async function renderAll() {
    showTimeParticipation(state.metadata.rows, state.metadata.rows_display);
    await renderOverview();
    await renderDetail();
    await renderHour();
    renderInventory();
}

// Fill the time-analysis scope selectors from the full dataset.
export function populateTimeScope() {
    timeScopeSection.classList.toggle("hidden", !state.timeLazy);
    if (!state.timeLazy) return;
    const projects = JSON.parse(state.fullExplorer.projects_json());
    timeProjectSelect.innerHTML = projects
        .map(
            (p) =>
                `<option value="${escAttr(p)}">${p === "__all__" ? "(all data)" : escHtml(p)}</option>`,
        )
        .join("");
    timeProjectSelect.value = projects[0];
    populateTimeCollections();
}

function populateTimeCollections() {
    const summary = JSON.parse(
        state.fullExplorer.project_summary_json(timeProjectSelect.value),
    );
    // A leading "choose" option so nothing renders until picked.
    timeCollectionSelect.innerHTML =
        `<option value="">—</option>` +
        summary.collections
            .map((c) => `<option value="${escAttr(c)}">${escHtml(c)}</option>`)
            .join("");
    timeCollectionSelect.value = "";
}

// Build a scope-limited explorer and render its time-analysis charts.
async function applyTimeScope() {
    const project = timeProjectSelect.value;
    const collection = timeCollectionSelect.value;
    if (!collection) {
        state.explorer = state.fullExplorer;
        state.metadata = state.fullMetadata;
        state.timeExplorer = null;
        showTimePlaceholders();
        return;
    }
    try {
        state.timeExplorer = state.fullExplorer.scoped_time_explorer(
            project,
            JSON.stringify([collection]),
        );
    } catch (err) {
        showError(err && err.message ? err.message : String(err));
        return;
    }
    const light = JSON.parse(state.timeExplorer.light_metadata_json());
    state.explorer = state.timeExplorer;
    if (!light.range_start) {
        state.metadata = light;
        showTimePlaceholders("time_no_valid");
        return;
    }
    state.explorer = state.timeExplorer;
    state.metadata = JSON.parse(state.timeExplorer.metadata_json());
    populateControls();
    await renderAll();
}

function showTimeParticipation(rows, display) {
    const label = document.getElementById("time-participation");
    label.hidden = rows === null;
    label.textContent = rows === null ? "" : t("static", rows === 1 ? "time_one_row" : "time_rows", { n: display });
}

export function showTimePlaceholders(key = "time_scope_prompt") {
    state.timePlaceholder = key;
    showTimeParticipation(key === "time_columns_missing" || key === "time_no_valid" ? 0 : null, "0");
    exportInventoryButton.disabled = true;
    const msg = `<div class="placeholder">${escHtml(t("static", key))}</div>`;
    controlsPanel.classList.add("hidden");
    overviewFrame.innerHTML = msg;
    detailFrame.innerHTML = msg;
    hourFrame.innerHTML = msg;
    inventoryFrame.innerHTML = msg;
}

exportInventoryButton.addEventListener("click", () => {
    if (!state.metadata?.deployment_options?.length) {
        showErrorKey("export_without_data");
        return;
    }

    clearError();
    // With what is known of each deployment on the Species page, so both
    // exports agree.
    downloadTrapInfoTemplate(
        sortedDeploymentOptions().map((option) => {
            const { latitude, longitude, camera_days } = deploymentInfo(option.deployment);
            return { ...option, latitude, longitude, camera_days };
        }),
    );
});

bucketSelect.addEventListener("change", async () => {
    if (!state.explorer) {
        return;
    }
    try {
        await renderOverview();
    } catch (error) {
        showError(
            error && error.message ? error.message : String(error),
        );
    }
});

timeProjectSelect.addEventListener("change", () => {
    populateTimeCollections();
    applyTimeScope(); // clears the previous collection
});
timeCollectionSelect.addEventListener("change", async () => {
    try {
        await applyTimeScope();
    } catch (error) {
        showError(
            error && error.message ? error.message : String(error),
        );
    }
});

deploymentSelect.addEventListener("change", async () => {
    if (!state.explorer) {
        return;
    }
    highlightDeployment(deploymentSelect.value);
    try {
        await renderDetail();
    } catch (error) {
        showError(
            error && error.message ? error.message : String(error),
        );
    }
});

setDeploymentAxisHost({
    names: deploymentNames,
    pick: async (label) => {
        deploymentSelect.value = label;
        await renderDetail();
    },
});
