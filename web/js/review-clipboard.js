import { t } from "./i18n.js";
import { escHtml } from "./util.js";

const label = (key, args) => escHtml(t("review", key, args));

// Keep the source independent of later edits and of the system clipboard.
export function snapshot(session, record, attributes) {
    const rows = JSON.parse(session.observations_json(record.index));
    const description = record.description_conflict ? null : record.description;
    const fields = [];
    if (record.species.length) fields.push("species");
    if (record.individuals.length) fields.push("individual");
    attributes.forEach((field, i) => {
        if (rows.some(row => row.values[i].trim())) fields.push(field);
    });
    if (description) fields.push("description");
    if (record.keywords) fields.push("keywords");
    if (record.rating != null) fields.push("rating");
    return { rows, description, keywords: record.keywords, rating: record.rating, fields };
}

export function pasteOptions(dialog, fields, fieldLabel, count, apply) {
    dialog.innerHTML = `<form>
        <h3 id="rv-paste-title">${label("targets", { n: count })}</h3>
        <p>${label("paste_hint")}</p>
        ${fields.map(f => `<label class="rv-check"><input type="checkbox" value="${f}" ${f === "rating" ? "" : "checked"}>${escHtml(fieldLabel(f))}</label>`).join("")}
        <div class="rv-tools"><button type="submit">${label("paste_labels")}</button>
        <button type="button" class="secondary">${label("viewer_close")}</button></div></form>`;
    const form = dialog.firstElementChild;
    form.onchange = () => { form.querySelector("[type=submit]").disabled = !form.querySelector(":checked"); };
    form.onchange();
    form.querySelector("[type=button]").onclick = () => dialog.close();
    form.onsubmit = event => {
        event.preventDefault();
        const chosen = [...form.querySelectorAll(":checked")].map(box => box.value);
        dialog.close();
        if (chosen.length) apply(chosen);
    };
    dialog.showModal();
}
