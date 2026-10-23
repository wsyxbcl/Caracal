// Read a small table a person brings along (a trap_info sheet, a Camtrap DP
// deployments.csv, a taglist) as rows of text cells. CSV (UTF-8), or the
// first sheet of an .xlsx, unzipped with the browser's own inflate.
//
// What an .xlsx gives: the first sheet only; each cell's stored value (a
// formula's last result, as Excel saved it); shared and inline strings; dates
// as "YYYY-MM-DD[ hh:mm:ss]" where the cell's number format is a date. Not
// read: other sheets (never unpacked), merged cells (the value is in the
// first), encrypted workbooks, .xls, and zip64 archives (over 4 GB).

export async function readSheet(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // An .xlsx is a zip: "PK\x03\x04".
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4)
        return readXlsx(bytes);
    let text;
    try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        throw Object.assign(new Error("not UTF-8"), { code: "not_utf8" });
    }
    return parseCsv(text.replace(/^\uFEFF/, ""));
}

// RFC 4180: quoted cells may hold commas, quotes ("") and line breaks.
export function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') {
                cell += '"';
                i++;
            } else if (c === '"') quoted = false;
            else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ",") {
            row.push(cell);
            cell = "";
        } else if (c === "\n" || c === "\r") {
            if (c === "\r" && text[i + 1] === "\n") i++;
            row.push(cell);
            rows.push(row);
            row = [];
            cell = "";
        } else cell += c;
    }
    if (cell !== "" || row.length) {
        row.push(cell);
        rows.push(row);
    }
    return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

async function readXlsx(bytes) {
    const zip = zipEntries(bytes);
    const [workbook, rels] = await Promise.all([zip.text("xl/workbook.xml"), zip.text("xl/_rels/workbook.xml.rels")]);
    const [sharedXml, stylesXml, sheet] = await Promise.all([
        zip.text("xl/sharedStrings.xml"),
        zip.text("xl/styles.xml"),
        zip.text(firstSheetPath(workbook, rels)),
    ]);
    const shared = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(
        // Rich text splits a string into runs; phonetic hints (rPh) are not part of it.
        (m) => [...m[1].replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
            .map((t) => xmlText(t[1]))
            .join(""),
    );
    const dateStyles = dateStyleIndexes(stylesXml);
    const rows = [];
    for (const rowMatch of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const row = [];
        for (const c of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const attrs = c[1];
            const body = c[2] || "";
            const ref = /\br="([A-Z]+)\d+"/.exec(attrs);
            const index = ref ? columnIndex(ref[1]) : row.length;
            const type = /\bt="(\w+)"/.exec(attrs)?.[1];
            const style = Number(/\bs="(\d+)"/.exec(attrs)?.[1] || 0);
            const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
            let value = "";
            if (type === "s") value = shared[Number(v)] ?? "";
            else if (type === "inlineStr")
                value = [...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => xmlText(t[1])).join("");
            else if (type === "b") value = v === "1" ? "TRUE" : "FALSE";
            else if (v != null) {
                value = xmlText(v);
                if (type !== "str" && type !== "e" && dateStyles.has(style) && value !== "")
                    value = excelDate(Number(value));
            }
            while (row.length < index) row.push("");
            row[index] = value;
        }
        rows.push(row);
    }
    return rows.filter((r) => r.some((v) => String(v).trim() !== ""));
}

function firstSheetPath(workbook, rels) {
    const id = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1];
    for (const rel of rels.matchAll(/<Relationship\b[^>]*>/g)) {
        if (id && rel[0].includes(`Id="${id}"`)) {
            const target = /Target="([^"]+)"/.exec(rel[0])[1];
            return target.startsWith("/") ? target.slice(1) : `xl/${target}`;
        }
    }
    return "xl/worksheets/sheet1.xml";
}

// Cell styles whose number format shows a date or time: the built-in ones,
// and custom formats with date letters outside quotes and brackets.
function dateStyleIndexes(styles) {
    const custom = new Map(
        [...styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map((m) => [
            Number(m[1]),
            xmlText(m[2]),
        ]),
    );
    const isDate = (id) => {
        if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58))
            return true;
        const code = custom.get(id);
        return Boolean(code && /[ymdhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "")));
    };
    const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] || "";
    const out = new Set();
    [...xfs.matchAll(/<xf\b[^>]*>/g)].forEach((xf, index) => {
        if (isDate(Number(/numFmtId="(\d+)"/.exec(xf[0])?.[1] || 0))) out.add(index);
    });
    return out;
}

// Excel's day count (1900 system) as "YYYY-MM-DD", with the time when it has one.
function excelDate(serial) {
    if (!Number.isFinite(serial)) return "";
    const ms = Math.round((serial - 25569) * 86400) * 1000;
    const iso = new Date(ms).toISOString();
    const time = iso.slice(11, 19);
    return time === "00:00:00" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

function columnIndex(letters) {
    let n = 0;
    for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
}

function xmlText(s) {
    return s
        .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&");
}

// The entries of a zip, from its central directory. `text(name)` inflates
// that one entry when asked ("" when it is missing or packed some other way),
// so a workbook's other sheets and pictures are never unpacked.
function zipEntries(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = bytes.length - 22;
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw Object.assign(new Error("not a zip"), { code: "not_xlsx" });
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    const entries = new Map();
    for (let i = 0; i < count; i++) {
        const method = view.getUint16(at + 10, true);
        const size = view.getUint32(at + 20, true);
        const nameLength = view.getUint16(at + 28, true);
        const extraLength = view.getUint16(at + 30, true);
        const commentLength = view.getUint16(at + 32, true);
        const local = view.getUint32(at + 42, true);
        const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
        entries.set(name, { method, size, local });
        at += 46 + nameLength + extraLength + commentLength;
    }
    return {
        async text(name) {
            const entry = entries.get(name);
            if (!entry || (entry.method !== 0 && entry.method !== 8)) return "";
            const { method, size, local } = entry;
            const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
            const data = bytes.subarray(start, start + size);
            const raw =
                method === 0
                    ? data
                    : new Uint8Array(
                          await new Response(
                              new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")),
                          ).arrayBuffer(),
                      );
            return new TextDecoder().decode(raw);
        },
    };
}
