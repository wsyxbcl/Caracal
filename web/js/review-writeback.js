// Each Waxbill table response has its own view. Keep acknowledgements attached
// to that table, including when Media is reopened or a deployment level changes.
const states = new WeakMap();

export function writeFields(before, after) {
    const fields = [];
    if (before.rating !== after.rating) fields.push("rating");
    for (const [name, column] of [["species", "species"], ["individuals", "individual"]]) {
        const previous = new Set(before[name]);
        if (previous.size !== after[name].length || after[name].some(value => !previous.has(value))) fields.push(column);
    }
    return fields;
}

export function renderWriteback(panel, table, session, lang) {
    const zh = lang === "zh";
    let state = states.get(table);
    if (!state) {
        state = { saved: new Map(), results: new Map(), busy: false };
        states.set(table, state);
    }
    const button = document.createElement("button");
    button.type = "button";
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    const render = () => {
        button.disabled = state.busy || !(session.changed_count() || state.saved.size);
        button.textContent = state.busy
            ? (zh ? "请在 Waxbill 查看预演并确认…" : "Review the preview in Waxbill…")
            : (zh ? "应用到文件（Waxbill）" : "Apply to files in Waxbill");
        status.replaceChildren();
        for (const [path, result] of state.results) {
            const row = document.createElement("div");
            const applied = result.status === "applied";
            const label = applied ? (zh ? "已应用" : "Applied") : (zh ? "待重试" : "Retry");
            row.textContent = label + " · " + path + (applied ? "" : " · " + result.detail);
            status.append(row);
        }
        if (state.message) status.append(document.createTextNode(state.message));
    };
    // Render a response only in the latest panel for this table.
    state.render = () => { if (button.isConnected) render(); };
    button.onclick = async () => {
        if (state.busy) return;
        state.busy = true;
        state.message = "";
        render();
        try {
            const indices = new Uint32Array(new Set([...session.query('{"changed":true}', "name"), ...state.saved.keys()]));
            const current = JSON.parse(session.records_json(indices));
            const original = JSON.parse(session.original_labels_json(indices));
            const changed = [];
            const fields = Object.create(null);
            const submitted = new Map();
            for (const [i, record] of current.entries()) {
                const edits = writeFields(state.saved.get(record.index) ?? original[i], record);
                if (!edits.length) {
                    if (state.results.get(record.media)?.status === "retry") state.results.delete(record.media);
                    continue;
                }
                const empty = edits.some(field => field === "rating" ? record.rating == null
                    : !(field === "species" ? record.species : record.individuals).length);
                if (empty) {
                    state.results.set(record.media, {status: "retry", detail: zh
                        ? "Serval 会保留空单元格的原值。请指定要写入的值。"
                        : "Serval preserves fields with empty cells. Choose a value to write."});
                    continue;
                }
                fields[record.media] = edits;
                changed.push(record.index);
                submitted.set(record.media, record);
            }
            if (!changed.length) {
                if (![...state.results.values()].some(row => row.status === "retry"))
                    state.message = zh ? "当前编辑均已处理。" : "All current edits have been processed.";
                return;
            }
            const csv = new TextDecoder().decode(session.export(JSON.stringify({ scope: "some", files: changed })));
            const response = await fetch(new URL("apply", table.source.base), {
                method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
                headers: { "Content-Type": "application/json", "X-Caracal-View": table.source.writeView },
                body: JSON.stringify({csv, fields}),
            });
            if (!response.ok) {
                const reason = await response.json().catch(() => ({}));
                throw new Error(reason.error || "Waxbill HTTP " + response.status);
            }
            const results = (await response.json())?.results;
            if (!Array.isArray(results) || results.some(item => !item || typeof item.path !== "string"
                || !["applied", "retry"].includes(item.status))) {
                throw new Error(zh ? "Waxbill 返回的逐文件结果格式异常。" : "Invalid per-file results from Waxbill.");
            }
            for (const path of submitted.keys()) {
                state.results.set(path, {status: "retry", detail: zh ? "Waxbill 尚未确认此文件。" : "Waxbill has not confirmed this file."});
            }
            for (const result of results) {
                const record = submitted.get(result.path);
                if (!record || !["applied", "retry"].includes(result.status)) continue;
                state.results.set(result.path, result);
                if (result.status === "applied") state.saved.set(record.index, record);
            }
        } catch (error) {
            state.message = (zh ? "写回未确认，可重试。 " : "Writeback unconfirmed. Retry. ") + error.message;
        } finally {
            state.busy = false;
            state.render();
        }
    };
    panel.append(button, status);
    render();
}
