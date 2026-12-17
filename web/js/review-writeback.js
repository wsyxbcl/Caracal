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

// Reuse the plan across selection and filter changes. Invalidate on edits,
// session rebuilds and receipts, never mutate a plan already in flight.
export function invalidateWriteback(table) {
    const state = states.get(table);
    if (state) state.plan = null;
}

export function pendingWrites(session, saved) {
    const indices = new Uint32Array(new Set([...session.query('{"changed":true}', "name"), ...saved.keys()]));
    const current = JSON.parse(session.records_json(indices));
    const original = JSON.parse(session.original_labels_json(indices));
    const fields = Object.create(null);
    const counts = { rating: 0, species: 0, individual: 0 };
    const blocked = [];
    const submitted = new Map();
    for (const [i, record] of current.entries()) {
        const edits = writeFields(saved.get(record.index) ?? original[i], record);
        if (!edits.length) continue;
        if (edits.some(field => field === "rating" ? record.rating == null
            : !(field === "species" ? record.species : record.individuals).length)) {
            blocked.push(record.media);
            continue;
        }
        fields[record.media] = edits;
        for (const field of edits) counts[field]++;
        const { index, rating, species, individuals } = record;
        submitted.set(record.media, { index, rating, species, individuals });
    }
    return { fields, counts, blocked, submitted };
}

const unverified = { status: "retry", code: "unverified" };
export function receipts(submitted, results) {
    const byPath = new Map();
    if (Array.isArray(results) && results.every(r => r && submitted.has(r.path))) {
        for (const r of results) {
            const ok = r.status === "applied" && (r.code === undefined || ["written", "already"].includes(r.code));
            const retry = r.status === "retry" && !["written", "already"].includes(r.code);
            if (byPath.has(r.path) || !(ok || retry) ||
                (r.detail !== undefined && typeof r.detail !== "string") ||
                (r.code !== undefined && typeof r.code !== "string")) {
                byPath.set(r.path, unverified);
            } else if (retry && !r.code && r.detail === "Next confirmation batch; retry remaining edits") {
                byPath.set(r.path, { ...r, code: "deferred" });
            } else {
                byPath.set(r.path, r);
            }
        }
    }
    for (const path of submitted.keys()) if (!byPath.has(path)) byPath.set(path, unverified);
    return byPath;
}

function renderReceipts(status, results, zh) {
    status.replaceChildren();
    if (!results.size) return;
    const labels = zh
        ? { cancelled: "已取消", missing: "文件缺失", invalid: "数据无效", failed: "写入失败", unverified: "未核实" }
        : { cancelled: "Cancelled", missing: "Missing file", invalid: "Invalid data", failed: "Failed", unverified: "Unverified" };
    let waiting = 0, applied = 0, unknown = 0;
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    details.append(summary);
    for (const [path, result] of results) {
        if (result.status === "applied") { applied++; continue; }
        if (result.code === "deferred") { waiting++; continue; }
        if (result.code === "unverified") unknown++;
        const row = document.createElement("div");
        const label = Object.hasOwn(labels, result.code) ? labels[result.code] : (zh ? "需检查" : "Check");
        row.textContent = [label, path, result.detail].filter(Boolean).join(" · ");
        details.append(row);
    }
    const issues = results.size - applied - waiting;
    const parts = [zh ? `最近回执 · 已确认 ${applied}` : `Last receipts · Confirmed ${applied}`];
    if (waiting) parts.push(zh ? `等待下一批 ${waiting}` : `Awaiting next batch ${waiting}`);
    if (issues) parts.push(zh ? `需检查 ${issues}` : `Check ${issues}`);
    if (unknown) {
        const warning = document.createElement("p");
        warning.textContent = zh
            ? "部分写入结果未核实。请先下载 CSV 备份编辑并重新读取 XMP 核对，再决定是否重新提交。"
            : "Some writes are unverified. Back up your edits as CSV and reread the XMP files before resubmitting.";
        status.append(warning);
    }
    summary.textContent = parts.join(" · ");
    if (issues) {
        details.open = true;
        status.append(details);
    } else {
        status.append(document.createTextNode(summary.textContent));
    }
}

export function renderWriteback(panel, table, session, lang) {
    const zh = lang === "zh";
    const batch = table.source.batchWriteback;
    let state = states.get(table);
    if (!state) {
        state = { saved: new Map(), results: new Map(), busy: false };
        states.set(table, state);
    }
    const section = document.createElement("div");
    section.className = "rv-writeback";
    const scope = document.createElement("p");
    const notice = document.createElement("p");
    const blocked = document.createElement("details");
    const button = document.createElement("button");
    button.type = "button";
    const status = document.createElement("div");
    status.setAttribute("role", "status");
    const render = () => {
        if (state.session !== session || !state.plan) {
            state.session = session;
            state.plan = pendingWrites(session, state.saved);
        }
        const { counts, submitted, blocked: skipped } = state.plan;
        const n = submitted.size;
        const names = zh ? {species:"物种", individual:"个体", rating:"评分"}
            : {species:"Species", individual:"Individuals", rating:"Rating"};
        const fields = Object.keys(names).filter(k => counts[k]).map(k => names[k] + " " + counts[k]);
        scope.textContent = [zh ? `Waxbill · 待写入 ${n} 个文件` : `Waxbill · Pending files: ${n}`, ...fields].join(" · ");
        notice.textContent = zh
            ? "写入全部待处理修改，选中、筛选和 CSV 范围不影响写入。写入会替换对应字段，请避免同时用其他软件编辑同一批文件。原 CSV 不会更新。"
            : "All pending edits replace the corresponding fields regardless of selection, filters or CSV scope. Avoid editing these files elsewhere. The original CSV stays unchanged.";
        if (counts.species || counts.individual) notice.textContent += zh
            ? " 物种和个体按表中完整列表替换。若源表是子集，请确认没有遗漏标签。"
            : " Species and individual lists are replaced in full. Check for omitted tags if the source table is a subset.";
        blocked.hidden = !skipped.length;
        blocked.replaceChildren();
        if (skipped.length) {
            const title = document.createElement("summary");
            title.textContent = zh ? `${skipped.length} 个文件无法提交，请补全空字段`
                : `${skipped.length} files excluded. Fill in empty fields.`;
            blocked.append(title);
            for (const path of skipped) {
                const row = document.createElement("div");
                row.textContent = path;
                blocked.append(row);
            }
        }
        const waiting = !batch && [...submitted.keys()].some(path => state.results.get(path)?.code === "deferred");
        button.disabled = state.busy || !n;
        button.setAttribute("aria-busy", String(state.busy));
        button.textContent = state.busy
            ? (zh ? "请在 Waxbill 确认并等待写入结果…" : "Confirm in Waxbill and wait for the results…")
            : batch ? (zh ? `写入 XMP（${n} 个文件）` : `Write XMP (${n} files)`)
            : waiting ? (zh ? "继续写入下一批（Waxbill）" : "Continue in Waxbill")
            : (zh ? "写入 XMP（Waxbill）" : "Write XMP in Waxbill");
        renderReceipts(status, state.results, zh);
    };
    state.render = () => { if (button.isConnected && !panel.classList.contains("hidden")) render(); };
    button.onclick = async () => {
        if (state.busy || !button.isConnected || !state.plan?.submitted.size) return;
        const { submitted, fields } = state.plan;
        state.busy = true;
        render();
        let results;
        let rejection;
        try {
            const files = Array.from(submitted.values(), r => r.index);
            const csv = new TextDecoder().decode(session.export(JSON.stringify({ scope: "writeback", files })));
            const response = await fetch(new URL("apply", table.source.base), {
                method: "POST", cache: "no-store", credentials: "omit", redirect: "error",
                headers: { "Content-Type": "application/json", "X-Caracal-View": table.source.writeView },
                body: JSON.stringify({csv, fields}),
            });
            if (!response.ok) {
                const reason = await response.json().catch(() => ({}));
                if ([400, 403, 404, 405, 409, 413].includes(response.status)) rejection = "invalid";
                throw new Error(reason.error || "Waxbill HTTP " + response.status);
            }
            results = receipts(submitted, (await response.json())?.results);
        } catch (error) {
            const failure = { status: "retry", code: rejection ?? "unverified", detail: error.message };
            results = new Map(Array.from(submitted.keys(), path => [path, failure]));
        }
        for (const [path, result] of results) {
            const record = submitted.get(path);
            state.results.set(path, result);
            if (result.status === "applied") state.saved.set(record.index, record);
        }
        state.busy = false;
        state.plan = null;
        state.render();
    };
    section.append(scope, notice, blocked, button, status);
    panel.prepend(section);
    render();
}
