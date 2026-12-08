// Mounting a charton SVG: zoom, pan, fullscreen, and the clickable deployment axis.

import { showError } from "./errors.js";
import { currentLang, t } from "./i18n.js";
import { escapeHtml } from "./util.js";

// How the deployment axis recognises a label, and what picking one does by
// default. The time view registers itself; a chart can still pass `onSelect`.
const deploymentAxisHost = { names: () => new Set(), pick: async () => {} };

export function setDeploymentAxisHost(host) {
    Object.assign(deploymentAxisHost, host);
}

export const fullscreenShell = document.getElementById("fullscreen-shell");
const fullscreenFrame = document.getElementById("fullscreen-frame");
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
let svgNamespaceCounter = 0;

function svgBaseWidth(svg) {
    if (svg?.viewBox?.baseVal?.width) {
        return svg.viewBox.baseVal.width;
    }
    const width = Number.parseFloat(
        svg?.getAttribute("width") || "",
    );
    return Number.isFinite(width) && width > 0 ? width : 1200;
}

function svgBaseHeight(svg) {
    if (svg?.viewBox?.baseVal?.height) {
        return svg.viewBox.baseVal.height;
    }
    const height = Number.parseFloat(
        svg?.getAttribute("height") || "",
    );
    return Number.isFinite(height) && height > 0 ? height : 800;
}

function computeBaseScale(frame, svg, options = {}) {
    const baseWidth = svgBaseWidth(svg);
    const baseHeight = svgBaseHeight(svg);
    const toolsHeight =
        frame.querySelector(".frame-tools")?.offsetHeight || 0;
    const availableWidth = Math.max(160, frame.clientWidth - 4);
    const availableHeight = Math.max(
        160,
        frame.clientHeight - toolsHeight - 8,
    );
    const fitWidth = availableWidth / baseWidth;

    if (options.fitMode === "contain") {
        const fitHeight = availableHeight / baseHeight;
        return Math.min(fitWidth, fitHeight, 1);
    }

    return Math.min(fitWidth, 1);
}

function cleanupPanState(frame) {
    frame.classList.remove("is-panning");
    delete frame._panState;
}

function attachPanListeners(frame) {
    if (frame._panListenersAttached) {
        return;
    }

    const moveHandler = (event) => {
        if (!frame._panState) {
            return;
        }

        frame.scrollLeft =
            frame._panState.scrollLeft -
            (event.clientX - frame._panState.startX);
        frame.scrollTop =
            frame._panState.scrollTop -
            (event.clientY - frame._panState.startY);
    };

    const upHandler = () => {
        if (frame._panState) {
            cleanupPanState(frame);
        }
    };

    window.addEventListener("mousemove", moveHandler);
    window.addEventListener("mouseup", upHandler);
    frame._panListenersAttached = true;
}

function applyZoom(frame, scale) {
    const stage = frame.querySelector(".svg-stage");
    const svg = stage?.querySelector("svg");
    if (!stage || !svg) {
        return;
    }

    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
    const baseWidth = Number(
        stage.dataset.baseWidth || svgBaseWidth(svg),
    );
    const baseScale = Number(stage.dataset.baseScale || 1);
    stage.dataset.scale = String(clamped);
    stage.style.width = `${baseWidth * baseScale * clamped}px`;
    frame.classList.toggle("is-zoomed", clamped > 1.01);

    const label = frame.querySelector("[data-role='zoom-label']");
    if (label) {
        label.textContent = `${Math.round(clamped * 100)}%`;
    }

    if (clamped <= 1.01) {
        frame.scrollLeft = 0;
        frame.scrollTop = 0;
        cleanupPanState(frame);
    }
}

function extractDeploymentFromTitle(title) {
    const match = title.match(/^(?:Deployment|位点)[:：]\s*(.+)$/m);
    return match ? match[1].trim() : null;
}

function buildHeatmapRowCache(frame) {
    if (frame._heatmapRowCache) {
        return frame._heatmapRowCache;
    }

    const svg = frame.querySelector("svg");
    const plotRect = svg?.querySelector("clipPath rect");
    const plotX = Number(plotRect?.getAttribute("x") || "0");
    const plotWidth = Number(
        plotRect?.getAttribute("width") || "0",
    );
    const rows = new Map();
    for (const rect of frame.querySelectorAll("svg rect")) {
        const title =
            rect.querySelector("title")?.textContent || "";
        const deployment = extractDeploymentFromTitle(title);
        if (!deployment) {
            continue;
        }

        if (!rows.has(deployment)) {
            rows.set(deployment, {
                rects: [],
                minY: Number.POSITIVE_INFINITY,
                maxY: Number.NEGATIVE_INFINITY,
            });
        }
        const row = rows.get(deployment);
        const y = Number(rect.getAttribute("y") || "0");
        const height = Number(rect.getAttribute("height") || "0");
        row.rects.push(rect);
        row.minY = Math.min(row.minY, y);
        row.maxY = Math.max(row.maxY, y + height);
    }

    frame._heatmapRowCache = { rows, plotX, plotWidth };
    return frame._heatmapRowCache;
}

function deploymentFromHeatmapCell(cell) {
    const title = cell?.querySelector("title")?.textContent || "";
    return extractDeploymentFromTitle(title);
}

function ensureRowHighlightRect(frame) {
    if (frame._rowHighlightRect) {
        return frame._rowHighlightRect;
    }

    const svg = frame.querySelector("svg");
    if (!svg) {
        return null;
    }

    const highlightRect = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "rect",
    );
    highlightRect.setAttribute("fill", "rgba(176,84,43,0.16)");
    highlightRect.setAttribute("rx", "4");
    highlightRect.setAttribute("ry", "4");
    highlightRect.setAttribute("pointer-events", "none");
    highlightRect.style.display = "none";

    svg.appendChild(highlightRect);
    frame._rowHighlightRect = highlightRect;
    return highlightRect;
}

function clearDeploymentRowHighlight(frame) {
    for (const node of frame.querySelectorAll(
        "[data-deployment-axis='true']",
    )) {
        node.style.fill = "";
        node.style.fontWeight = "";
        node.style.textDecorationColor = "";
    }

    if (frame._rowHighlightRect) {
        frame._rowHighlightRect.style.display = "none";
    }

    delete frame._activeDeploymentHighlight;
}

function highlightDeploymentRow(frame, deployment) {
    if (frame._activeDeploymentHighlight === deployment) {
        return;
    }

    const cache = buildHeatmapRowCache(frame);
    const row = cache.rows.get(deployment);
    const highlightRect = ensureRowHighlightRect(frame);
    clearDeploymentRowHighlight(frame);

    if (row && highlightRect) {
        highlightRect.setAttribute("x", String(cache.plotX));
        highlightRect.setAttribute("y", String(row.minY));
        highlightRect.setAttribute(
            "width",
            String(cache.plotWidth),
        );
        highlightRect.setAttribute(
            "height",
            String(Math.max(1, row.maxY - row.minY)),
        );
        highlightRect.style.display = "";
    }

    for (const node of frame.querySelectorAll(
        "[data-deployment-axis='true']",
    )) {
        if (node.dataset.deploymentLabel === deployment) {
            node.style.fill = "#b0542b";
            node.style.fontWeight = "700";
            node.style.textDecorationColor =
                "rgba(176, 84, 43, 0.55)";
        }
    }

    frame._activeDeploymentHighlight = deployment;
}

// The deployment picked last, from a heatmap row or the detail chart's
// menu. Every heatmap with row highlighting marks the same one, including a
// chart drawn later (another bucket, fullscreen).
let pickedDeployment = null;
const rowHighlightFrames = new Set();

function showPickedDeployment(frame) {
    if (!frame.querySelector("svg")) return;
    if (pickedDeployment) highlightDeploymentRow(frame, pickedDeployment);
    else clearDeploymentRowHighlight(frame);
}

export function highlightDeployment(deployment) {
    pickedDeployment = deployment || null;
    for (const frame of rowHighlightFrames) showPickedDeployment(frame);
}

// Picking the marked row again clears the mark everywhere.
function toggleDeploymentRowHighlight(deployment) {
    highlightDeployment(pickedDeployment === deployment ? null : deployment);
}

function decorateDeploymentAxis(frame, options = {}) {
    const names = deploymentAxisHost.names();
    if (!names.size) {
        return;
    }
    // Who handles a deployment picked from the graph: the main tool by
    // default, or a caller-supplied handler (e.g. the species-time view).
    const pick = options.onSelect || deploymentAxisHost.pick;

    for (const node of frame.querySelectorAll("svg text")) {
        const label = node.textContent?.trim();
        if (!label || !names.has(label)) {
            continue;
        }

        node.dataset.deploymentAxis = "true";
        node.dataset.deploymentLabel = label;
        node.style.cursor = "pointer";
        node.style.textDecoration = "underline";
        node.style.textDecorationColor = "rgba(176, 84, 43, 0.35)";
        node.addEventListener("click", async () => {
            if (options.rowHighlight) {
                toggleDeploymentRowHighlight(label);
            }
            try {
                await pick(label);
            } catch (error) {
                showError(
                    error && error.message
                        ? error.message
                        : String(error),
                );
            }
        });
    }

    if (options.rowHighlight) {
        const cache = buildHeatmapRowCache(frame);
        for (const row of cache.rows.values()) {
            for (const rect of row.rects) {
                rect.style.cursor = "pointer";
                rect.addEventListener("click", async () => {
                    const deployment =
                        deploymentFromHeatmapCell(rect);
                    if (!deployment) {
                        return;
                    }

                    toggleDeploymentRowHighlight(deployment);
                    try {
                        await pick(deployment);
                    } catch (error) {
                        showError(
                            error && error.message
                                ? error.message
                                : String(error),
                        );
                    }
                });
            }
        }
    }
}

function addZoomControls(frame, options = {}) {
    const toolbar = document.createElement("div");
    toolbar.className = `frame-tools${options.fullscreenMode ? " is-fullscreen" : ""}`;
    toolbar.innerHTML = options.fullscreenMode
        ? `
                <span class="tool-heading">${escapeHtml(options.title || t("chart", "chart"))}</span>
                <button type="button" class="tool-button" data-role="zoom-out">-</button>
                <button type="button" class="tool-button" data-role="zoom-in">+</button>
                <button type="button" class="tool-button" data-role="zoom-reset">${t("chart", "reset")}</button>
                <button type="button" class="tool-button" data-role="close">${t("chart", "close")}</button>
                <span class="tool-label">${escapeHtml(options.subtitle || t("chart", "zoom_workspace"))}</span>
                <span class="tool-label">${t("chart", "zoom_level")}</span>
            `
        : `
                <button type="button" class="tool-button" data-role="zoom-out">-</button>
                <button type="button" class="tool-button" data-role="zoom-in">+</button>
                <button type="button" class="tool-button" data-role="zoom-reset">${t("chart", "reset")}</button>
                ${options.fullscreenable ? `<button type="button" class="tool-button" data-role="fullscreen">${t("chart", "fullscreen")}</button>` : ""}
                <span class="tool-label">${t("chart", "zoom_hint")}</span>
                ${
                    options.saveAs
                        ? `<span class="tool-save">
                            <button type="button" class="tool-button" data-role="save-svg">${t("chart", "save_svg")}</button>
                            <button type="button" class="tool-button" data-role="save-png">${t("chart", "save_png")}</button>
                          </span>`
                        : ""
                }
            `;

    toolbar
        .querySelector("[data-role='zoom-out']")
        .addEventListener("click", () => {
            const current = Number(
                frame.querySelector(".svg-stage")?.dataset.scale ||
                    1,
            );
            applyZoom(frame, current / 1.25);
        });

    toolbar
        .querySelector("[data-role='zoom-in']")
        .addEventListener("click", () => {
            const current = Number(
                frame.querySelector(".svg-stage")?.dataset.scale ||
                    1,
            );
            applyZoom(frame, current * 1.25);
        });

    toolbar
        .querySelector("[data-role='zoom-reset']")
        .addEventListener("click", () => {
            applyZoom(frame, 1);
        });

    if (options.fullscreenable) {
        toolbar
            .querySelector("[data-role='fullscreen']")
            .addEventListener("click", () => {
                if (options.onFullscreen) {
                    options.onFullscreen();
                }
            });
    }

    if (options.saveAs && !options.fullscreenMode) {
        toolbar
            .querySelector("[data-role='save-svg']")
            .addEventListener("click", () => saveChart(frame, options.saveAs, "svg"));
        toolbar
            .querySelector("[data-role='save-png']")
            .addEventListener("click", () => saveChart(frame, options.saveAs, "png"));
    }

    if (options.fullscreenMode) {
        toolbar
            .querySelector("[data-role='close']")
            .addEventListener("click", closeFullscreen);
    }

    frame.prepend(toolbar);
}

function enableZoomPan(frame, options = {}) {
    const stage = frame.querySelector(".svg-stage");
    const svg = stage?.querySelector("svg");
    if (!stage || !svg) {
        return;
    }

    attachPanListeners(frame);
    frame.classList.add("is-zoomable");
    stage.dataset.baseWidth = String(svgBaseWidth(svg));
    svg.style.width = "100%";
    svg.style.maxWidth = "none";
    svg.removeAttribute("height");
    addZoomControls(frame, options);
    stage.dataset.baseScale = String(
        computeBaseScale(frame, svg, options),
    );
    applyZoom(frame, 1);

    stage.addEventListener(
        "wheel",
        (event) => {
            if (!event.shiftKey) {
                return;
            }

            event.preventDefault();
            const current = Number(stage.dataset.scale || 1);
            const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
            applyZoom(frame, current * factor);
        },
        { passive: false },
    );

    stage.addEventListener("mousedown", (event) => {
        if (Number(stage.dataset.scale || 1) <= 1.01) {
            return;
        }

        const canPan =
            (event.button === 0 && event.shiftKey) ||
            event.button === 1;
        if (!canPan) {
            return;
        }

        const target = event.target;
        if (
            target instanceof Element &&
            target.matches("[data-deployment-axis='true']")
        ) {
            return;
        }

        event.preventDefault();
        frame._panState = {
            startX: event.clientX,
            startY: event.clientY,
            scrollLeft: frame.scrollLeft,
            scrollTop: frame.scrollTop,
        };
        frame.classList.add("is-panning");
    });

    stage.addEventListener("auxclick", (event) => {
        if (event.button === 1) {
            event.preventDefault();
        }
    });
}

export function closeFullscreen() {
    fullscreenShell.classList.remove("is-open");
    fullscreenShell.setAttribute("aria-hidden", "true");
    fullscreenFrame.innerHTML = "";
}

export function openFullscreen(config) {
    fullscreenShell.classList.add("is-open");
    fullscreenShell.setAttribute("aria-hidden", "false");
    mountSvg(fullscreenFrame, config.svgMarkup, {
        zoomable: true,
        deploymentAxis: config.deploymentAxis,
        rowHighlight: config.rowHighlight,
        fullscreenMode: true,
        fitMode: "contain",
        title: config.title,
        subtitle: config.subtitle,
    });
}

function namespaceSvgDefinitions(svg) {
    const nodesWithIds = Array.from(svg.querySelectorAll("[id]"));
    if (!nodesWithIds.length) {
        return;
    }

    const prefix = `svg${++svgNamespaceCounter}_`;
    const idMap = new Map();

    for (const node of nodesWithIds) {
        const oldId = node.id;
        const newId = `${prefix}${oldId}`;
        idMap.set(oldId, newId);
        node.id = newId;
    }

    for (const node of svg.querySelectorAll("*")) {
        for (const attribute of Array.from(node.attributes)) {
            let next = attribute.value;

            for (const [oldId, newId] of idMap) {
                next = next
                    .split(`url(#${oldId})`)
                    .join(`url(#${newId})`);
                next = next
                    .split(`url('#${oldId}')`)
                    .join(`url(#${newId})`);
                next = next
                    .split(`url("#${oldId}")`)
                    .join(`url(#${newId})`);

                if (
                    (attribute.name === "href" ||
                        attribute.name === "xlink:href") &&
                    next === `#${oldId}`
                ) {
                    next = `#${newId}`;
                }
            }

            if (next !== attribute.value) {
                node.setAttribute(attribute.name, next);
            }
        }
    }
}

function localizeSvgTitles(svg) {
    if (currentLang === "zh") {
        const labels = {
            Deployment: "位点", Bucket: "时间桶", "Media count": "媒体数量",
            Events: "事件数", Timestamp: "时间", Hour: "小时", Media: "媒体",
            "Media type": "媒体类型", Path: "路径",
        };
        for (const title of svg.querySelectorAll("title")) {
            const value = title.textContent || "";
            title.textContent = value.replace(
                /^(Deployment|Bucket|Media count|Events|Timestamp|Hour|Media|Media type|Path): (.*)$/gm,
                (_, field, data) => {
                    if (field === "Media" && data === "image") data = "图片";
                    if (field === "Media" && data === "video") data = "视频";
                    return labels[field] + "：" + data;
                },
            );
        }

        const svgTextZh = {
            media_count: "媒体数量",
            events: "事件数",
            class: "纲",
            media: "媒体",
            detections: "有效探测次数",
            "independent captures": "独立捕获次数",
            "Hour of day": "每日时段",
            "% of events": "事件占比（%）",
            species: "物种",
        };
        // Charton renders axis and legend headings in bold. Tick labels and
        // legend values may contain arbitrary deployment or species names.
        const headings = svg.querySelectorAll('text[font-weight="bold"]');
        const mediaLegend = Array.from(headings).some(node => node.textContent === "media");
        if (mediaLegend) {
            for (const node of svg.querySelectorAll('text[text-anchor="start"][font-weight="normal"]')) {
                if (node.textContent === "image") node.textContent = "图片";
                if (node.textContent === "video") node.textContent = "视频";
            }
        }
        for (const textNode of headings) {
            const value = textNode.textContent?.trim();
            if (
                value &&
                Object.prototype.hasOwnProperty.call(
                    svgTextZh,
                    value,
                )
            ) {
                textNode.textContent = svgTextZh[value];
            }
        }
    }
}

// ---- saving a chart --------------------------------------------------------

const SVG_NS = "http://www.w3.org/2000/svg";

// The chart as charton drew it, without the page's highlights and zoom, on
// the card's background (the page draws it on a transparent one), sized by
// its own view box.
function standaloneSvg(markup) {
    const svg = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
    localizeSvgTitles(svg);
    const [x, y, width, height] = (svg.getAttribute("viewBox") || "").split(/[\s,]+/).map(Number);
    svg.setAttribute("xmlns", SVG_NS);
    svg.removeAttribute("style");
    if (width > 0 && height > 0) {
        svg.setAttribute("width", String(width));
        svg.setAttribute("height", String(height));
    }
    const background = svg.ownerDocument.createElementNS(SVG_NS, "rect");
    for (const [name, value] of [["x", x || 0], ["y", y || 0], ["width", width || "100%"], ["height", height || "100%"]]) {
        background.setAttribute(name, String(value));
    }
    background.setAttribute("fill", getComputedStyle(document.body).getPropertyValue("--card").trim() || "#ffffff");
    svg.insertBefore(background, svg.firstChild);
    return { text: new XMLSerializer().serializeToString(svg), width, height };
}

// "<table>_<chart>.svg": the open table's name without its extension.
function chartFileName(name, extension) {
    const table = (document.getElementById("current-source-name")?.textContent || "").trim().replace(/\.[^.]+$/, "");
    const safe = (text) => text.replace(/[\\/:*?"<>|\s]+/g, "_").replace(/^_+|_+$/g, "");
    return `${[safe(table), safe(name)].filter(Boolean).join("_") || "chart"}.${extension}`;
}

function download(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function saveChart(frame, name, format) {
    const markup = frame._svgMarkup;
    if (!markup) return;
    const { text, width, height } = standaloneSvg(markup);
    const svgBlob = new Blob([text], { type: "image/svg+xml" });
    if (format === "svg") {
        download(svgBlob, chartFileName(name, "svg"));
        return;
    }
    // PNG at twice the chart's size, so it stays sharp on a slide or a page.
    const url = URL.createObjectURL(svgBlob);
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const scale = 2;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round((width || image.naturalWidth) * scale);
        canvas.height = Math.round((height || image.naturalHeight) * scale);
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        const png = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        if (png) download(png, chartFileName(name, "png"));
    } catch (err) {
        showError(String(err?.message || err));
    } finally {
        URL.revokeObjectURL(url);
    }
}

export function mountSvg(frame, svgMarkup, options = {}) {
    frame.classList.remove(
        "is-zoomable",
        "is-zoomed",
        "is-panning",
    );
    // A chart drawn to a fixed size (the 24-hour clock) keeps it, centred,
    // rather than stretching to the frame's width.
    frame.classList.toggle("is-compact", Boolean(options.compact));
    delete frame._heatmapRowCache;
    delete frame._rowHighlightRect;
    delete frame._activeDeploymentHighlight;
    delete frame._panState;
    frame._svgMarkup = svgMarkup;
    frame.innerHTML = "";

    const stage = document.createElement("div");
    stage.className = "svg-stage";
    stage.innerHTML = svgMarkup;
    frame.appendChild(stage);

    const svg = stage.querySelector("svg");
    if (!svg) {
        frame.innerHTML = `<div class="placeholder">${t("error", "no_svg")}</div>`;
        return;
    }

    namespaceSvgDefinitions(svg);
    localizeSvgTitles(svg);

    if (options.deploymentAxis) {
        decorateDeploymentAxis(frame, options);
    }
    if (options.rowHighlight) {
        rowHighlightFrames.add(frame);
        showPickedDeployment(frame);
    } else {
        rowHighlightFrames.delete(frame);
    }

    if (options.zoomable) {
        enableZoomPan(frame, options);
    }
}

fullscreenShell.addEventListener("click", (event) => {
    if (event.target === fullscreenShell) {
        closeFullscreen();
    }
});
document.addEventListener("keydown", (event) => {
    if (
        event.key === "Escape" &&
        fullscreenShell.classList.contains("is-open")
    ) {
        closeFullscreen();
    }
});
