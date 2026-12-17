// The tab bar. Each mode owns some sections of the page and knows how to
// enter itself; switching shows its sections and hides every other mode's.

const modes = new Map(); // id -> { tab, sections, enter, leave }
let current = null;

export const currentMode = () => current;

export function registerMode(id, { tab, sections, enter, leave }) {
    modes.set(id, { tab, sections, enter, leave });
    tab.addEventListener("click", () => {
        if (!tab.disabled) setMode(id);
    });
}

// Show a mode's tab and sections without entering it, for a view that sets
// itself up (a species' time analysis is shown under the Time tab).
export function showMode(id) {
    current = id;
    for (const [other, mode] of modes) {
        const on = other === id;
        mode.tab.classList.toggle("is-active", on);
        for (const section of mode.sections) {
            document.getElementById(section).classList.toggle("hidden", !on);
        }
    }
}

export function setMode(id) {
    if (id !== current && modes.get(current)?.leave?.() === false) return false;
    showMode(id);
    return modes.get(id).enter();
}
