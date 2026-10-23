// Match a table a person brings along to the open table: a trap_info sheet or
// Camtrap DP deployments.csv to its deployments, a taglist to its species.
// Pure functions over rows of text cells (see sheet.js), so they can be tested
// without a page.

const norm = (s) => String(s ?? "").trim().toLowerCase();

// Header names by field, lowercased. The first name a sheet has wins, so a
// taglist's classCN is read before its Latin class.
export const DEPLOYMENT_FIELDS = {
    latitude: ["latitude", "纬度", "lat", "decimallatitude"],
    longitude: ["longitude", "经度", "lon", "lng", "decimallongitude"],
    camera_days: ["cameraworkingdays", "camera_days", "cameradays", "相机工作日时长", "相机工作日"],
    start: ["deploymentstart", "开始时间", "start"],
    end: ["deploymentend", "结束时间", "end"],
};
export const TAXON_FIELDS = {
    scientificName: ["mazescientificname", "scientificname", "scientific_name", "学名"],
    classCN: ["classcn", "纲", "class"],
    orderCN: ["ordercn", "目", "order"],
    familyCN: ["familycn", "科", "family"],
    genusCN: ["genuscn", "属", "genus"],
    rank: ["rank", "taxonrank"],
    protectLevelNationalKey: ["protectlevelnationalkey", "国家重点保护级别", "国家重点保护", "保护级别"],
    protectLevelIUCN: ["protectleveliucn", "iucn"],
    protectLevelRCB: ["protectlevelrcb", "中国生物多样性红色名录", "中国红色名录", "rcb"],
    exclude: ["exclude", "excluded", "排除"],
};

// Names of the column that names a deployment or a species, in the order
// they win a tie (see keyColumn); they also help find the header row.
const DEPLOYMENT_KEYS = ["deploymentname", "deploymentid", "deployment", "locationname", "locationid", "相机位点名称", "位点"];
const TAXON_KEYS = ["tag", "tagcn", "species", "mazenamecn", "mazenameen", "物种"];

// The header row: of the first rows, the last that names two known columns
// (a trap_info sheet has a Chinese header row, then an English one).
function findHeader(rows, fields, keys) {
    const known = new Set([...Object.values(fields).flat(), ...keys]);
    let header = -1;
    rows.slice(0, 10).forEach((row, index) => {
        if (row.filter((cell) => known.has(norm(cell))).length >= 2) header = index;
    });
    return header;
}

function fieldColumns(names, fields) {
    const out = {};
    for (const [field, aliases] of Object.entries(fields)) {
        for (const alias of aliases) {
            const index = names.indexOf(alias);
            if (index >= 0) {
                out[field] = index;
                break;
            }
        }
    }
    return out;
}

// The column that names the deployment or the species: only one whose
// header says so (`keys`), never a column of values such as latitude, whose
// numbers can look like deployment names. Of several, the one whose values
// name the most of the open table's (a taglist names a species in tag,
// tagCN or mazeNameEN); on a tie, the first in `keys`. `lookup(value)`
// returns the ones a value names. { index: -1 } when no header names one.
function keyColumn(names, body, lookup, keys) {
    let best = { index: -1, matched: -1, rank: Infinity };
    names.forEach((name, index) => {
        const rank = keys.indexOf(name);
        if (rank < 0) return;
        const matched = body.filter((row) => lookup(row[index]).length).length;
        if (matched > best.matched || (matched === best.matched && rank < best.rank)) best = { index, matched, rank };
    });
    return best;
}

const number = (value) => {
    const text = String(value ?? "").trim();
    if (!text) return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
};

const days = (start, end) => {
    const a = Date.parse(String(start || "").trim().replace(" ", "T"));
    const b = Date.parse(String(end || "").trim().replace(" ", "T"));
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
    return Math.round(((b - a) / 86400000) * 10) / 10;
};

/// Deployment rows → { entries: Map(deployment → {latitude, longitude,
/// camera_days}), rows, matched, unmatched: [names] }. A sheet's name can be
/// the deployment itself (any case), or what comes before its last "_": a
/// Serval folder renamed to "<deployment>_<collection>" still finds "A223".
/// Camera days are the sheet's own, else its end minus its start.
export function matchDeployments(rows, deployments) {
    const header = findHeader(rows, DEPLOYMENT_FIELDS, DEPLOYMENT_KEYS);
    if (header < 0) return { error: "no_header" };
    const names = rows[header].map(norm);
    const body = rows.slice(header + 1);
    const exact = new Map();
    const loose = new Map();
    const add = (map, key, deployment) => {
        if (!key) return;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(deployment);
    };
    for (const deployment of deployments) {
        add(exact, norm(deployment), deployment);
        const cut = deployment.lastIndexOf("_");
        if (cut > 0) add(loose, norm(deployment.slice(0, cut)), deployment);
    }
    const lookup = (value) => exact.get(norm(value)) || loose.get(norm(value)) || [];
    const { index: key, matched: hits } = keyColumn(names, body, lookup, DEPLOYMENT_KEYS);
    if (key < 0) return { error: "no_key", rows: body.length };
    if (!hits) return { error: "no_match", rows: body.length };
    const at = fieldColumns(names, DEPLOYMENT_FIELDS);
    const entries = new Map();
    const unmatched = [];
    let matched = 0;
    for (const row of body) {
        const targets = lookup(row[key]);
        if (!targets.length) {
            if (String(row[key] ?? "").trim()) unmatched.push(String(row[key]).trim());
            continue;
        }
        matched += 1;
        const info = {
            latitude: number(row[at.latitude]),
            longitude: number(row[at.longitude]),
            camera_days: number(row[at.camera_days]) ?? days(row[at.start], row[at.end]),
        };
        for (const deployment of targets) entries.set(deployment, info);
    }
    return { entries, rows: body.length, matched, unmatched, key: rows[header][key] };
}

/// Taglist rows → { entries: Map(species → {scientificName, classCN, orderCN,
/// familyCN, genusCN, rank, the protection levels, exclude}), rows, matched }.
/// `exclude` is true for a species the sheet marks with 1, yes, true, x or 是,
/// false for 0, no, false or 否 (a non-animal counted after all), else null. The species column is whichever
/// names the most of the table's species (a maze taglist: tagCN).
export function matchTaxonomy(rows, species) {
    const header = findHeader(rows, TAXON_FIELDS, TAXON_KEYS);
    if (header < 0) return { error: "no_header" };
    const names = rows[header].map(norm);
    const body = rows.slice(header + 1);
    const index = new Map();
    for (const name of species) index.set(norm(name), name);
    const lookup = (value) => {
        const hit = index.get(norm(value));
        return hit ? [hit] : [];
    };
    const { index: key, matched: hits } = keyColumn(names, body, lookup, TAXON_KEYS);
    if (key < 0) return { error: "no_key", rows: body.length };
    if (!hits) return { error: "no_match", rows: body.length };
    const at = fieldColumns(names, TAXON_FIELDS);
    const text = (row, field) => {
        const value = String(row[at[field]] ?? "").trim();
        return value || null;
    };
    const entries = new Map();
    for (const row of body) {
        const [name] = lookup(row[key]);
        if (!name) continue;
        const values = Object.fromEntries(Object.keys(TAXON_FIELDS).map((f) => [f, text(row, f)]));
        const exclude = norm(values.exclude);
        values.exclude = ["1", "yes", "y", "true", "x", "是"].includes(exclude)
            ? true
            : ["0", "no", "n", "false", "否"].includes(exclude)
              ? false
              : null;
        entries.set(name, values);
    }
    return { entries, rows: body.length, matched: entries.size, key: rows[header][key] };
}
