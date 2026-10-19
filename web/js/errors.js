// The page's error banner. A keyed error is re-translated on a language change.
// `lead` ({ key, params }) is an optional first sentence, such as which table
// did not open.

import { currentLang, t } from "./i18n.js";

let lastErrorState = null;

const errorEl = document.getElementById("error");

export function clearError() {
    lastErrorState = null;
    errorEl.style.display = "none";
    errorEl.textContent = "";
}

export function showError(message, lead = null) {
    lastErrorState = { kind: "text", message, lead };
    errorEl.style.display = "block";
    render();
}

export function showErrorKey(key, params = {}, lead = null) {
    lastErrorState = { kind: "key", key, params, lead };
    errorEl.style.display = "block";
    render();
}

export function refreshErrorText() {
    if (lastErrorState) render();
}

function render() {
    const { kind, message, key, params, lead } = lastErrorState;
    const text = kind === "key" ? t("error", key, params) : message;
    const gap = currentLang === "zh" ? "" : " ";
    errorEl.textContent = lead ? `${t("error", lead.key, lead.params)}${gap}${text}` : text;
}
