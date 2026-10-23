// The table's line under the header stays in view and links to the cards of
// the mode on screen; a button takes the page back to the top.

import { t } from "./i18n.js";
import { currentMode } from "./modes.js";
import { escHtml } from "./util.js";

// Each mode's cards, top to bottom, with the label they get in the line.
const CARDS = {
    time: [
        ["section-overview", "overview"],
        ["section-detail", "detail"],
        ["section-hours", "hours"],
        ["section-inventory", "inventory"],
    ],
    species: [
        ["species-info", "info"],
        ["species-summary", "summary"],
        ["species-stats", "stats"],
        ["species-activity", "activity"],
        ["species-map-section", "map"],
    ],
    review: [],
};

const nav = document.getElementById("section-nav");
const toTop = document.getElementById("to-top");
const header = document.querySelector(".site-header");
const bar = document.getElementById("current-source");
let shown = []; // [element, link] for the cards on the page now
let frame = 0;
// The card whose link was followed, current until the reader scrolls: near
// the end of the page a short card cannot reach the line.
let followed = null;

const visible = (el) => el && el.getClientRects().length > 0;

export function renderSectionNav() {
    // Until a mode is chosen the page shows Time's cards.
    const cards = (CARDS[currentMode() ?? "time"] || []).map(([id, key]) => [document.getElementById(id), key]).filter(([el]) => visible(el));
    nav.setAttribute("aria-label", t("nav", "label"));
    // One card has nothing to move between.
    nav.innerHTML =
        cards.length > 1
            ? cards.map(([el, key]) => `<a href="#${el.id}" data-card="${el.id}">${escHtml(t("nav", key))}</a>`).join("")
            : "";
    shown = cards.map(([el]) => [el, nav.querySelector(`[data-card="${el.id}"]`)]);
    toTop.setAttribute("aria-label", t("nav", "top"));
    toTop.title = t("nav", "top");
    onScroll();
}

// The card being read: the last one whose top has passed under the line.
function onScroll() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
        frame = 0;
        const line = Math.max(header.getBoundingClientRect().bottom, bar.getBoundingClientRect().bottom || 0) + 24;
        let current = null;
        for (const [el, link] of shown) {
            if (link && el.getBoundingClientRect().top <= line) current = link;
        }
        // At the bottom of the page the last card is the one being read, even
        // when it is too short to reach the line.
        if (shown.length && innerHeight + scrollY >= document.documentElement.scrollHeight - 2) {
            current = shown[shown.length - 1][1];
        }
        const pinned = followed && shown.find(([el]) => el.id === followed);
        if (pinned) current = pinned[1];
        for (const [, link] of shown) {
            if (link) link.toggleAttribute("aria-current", link === current);
        }
        toTop.hidden = scrollY < innerHeight * 0.8;
    });
}

// How far down the header and the line reach, for sticking the line under
// the header and for where a card lands when its link is followed.
function measure() {
    const root = document.documentElement.style;
    root.setProperty("--header-h", `${header.offsetHeight}px`);
    const stuck = visible(bar) && getComputedStyle(bar).position === "sticky";
    root.setProperty("--sticky-h", `${header.offsetHeight + (stuck ? bar.offsetHeight : 0)}px`);
}

const smooth = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

export function initSectionNav() {
    // The page's own hash says which mode and table to open, so a link here
    // scrolls without touching it.
    nav.addEventListener("click", (event) => {
        const link = event.target.closest("a[data-card]");
        if (!link) return;
        event.preventDefault();
        followed = link.dataset.card;
        document.getElementById(link.dataset.card)?.scrollIntoView({ behavior: smooth(), block: "start" });
    });
    toTop.addEventListener("click", () => {
        followed = null;
        window.scrollTo({ top: 0, behavior: smooth() });
    });
    // The reader scrolling lets the page say again which card is current.
    for (const type of ["wheel", "touchstart", "keydown", "mousedown"]) {
        addEventListener(type, (event) => {
            if (followed && !event.target.closest?.("#section-nav")) {
                followed = null;
                onScroll();
            }
        }, { passive: true });
    }
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("resize", () => {
        measure();
        onScroll();
    });
    const sizes = new ResizeObserver(measure);
    sizes.observe(header);
    sizes.observe(bar);
    // Cards come and go (a species' activity, a map without coordinates), and
    // the mode changes which cards there are.
    const changes = new MutationObserver(renderSectionNav);
    for (const id of Object.values(CARDS).flat().map(([id]) => id)) {
        const el = document.getElementById(id);
        if (el) changes.observe(el, { attributes: true, attributeFilter: ["class", "hidden"] });
    }
    for (const id of ["section-species", "section-review"]) {
        const el = document.getElementById(id);
        if (el) changes.observe(el, { attributes: true, attributeFilter: ["class", "hidden"] });
    }
    changes.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    measure();
    renderSectionNav();
}
