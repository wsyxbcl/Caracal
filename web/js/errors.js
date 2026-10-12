// The page's error banner. A keyed error is re-translated on a language change.

import { t } from "./i18n.js";

let lastErrorState = null;

const errorEl = document.getElementById("error");

export function clearError() {
    lastErrorState = null;
    errorEl.style.display = "none";
    errorEl.textContent = "";
}

export function showError(message) {
    lastErrorState = { kind: "text", message };
    errorEl.style.display = "block";
    errorEl.textContent = message;
}

export function showErrorKey(key, params = {}) {
    lastErrorState = { kind: "key", key, params };
    errorEl.style.display = "block";
    errorEl.textContent = t("error", key, params);
}

export function refreshErrorText() {
    if (lastErrorState?.kind === "key") {
        errorEl.textContent = t(
            "error",
            lastErrorState.key,
            lastErrorState.params,
        );
    }
}
