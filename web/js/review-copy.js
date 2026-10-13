// Copying Review's files into one folder, each named by its tags
// (`copy_name.rs`). The bytes are streamed from the media source into the
// folder the person picked; nothing is decoded, and the files themselves are
// not changed. A name already in the folder is never replaced: an identical
// file there is counted as already copied, a different one moves this copy to
// "_1", "_2"… as `serval extract` does.

import * as media from "./media.js";

const COMPARE_BYTES = 64 * 1024;

/// Copy `entries` ([{ media, name }]) into `dir`, one at a time. `onProgress`
/// gets `{ done, total, copied, already, failed }` after each file. Resolves to
/// `{ copied, already, failed: [{ media, name, why }], cancelled }`.
export async function copyFiles(dir, entries, { signal, onProgress }) {
    const existing = new Map(); // lowercased name -> handle: Windows names ignore case
    for await (const [name, handle] of dir.entries()) existing.set(name.toLowerCase(), handle);
    const claimed = new Set(); // names taken by this copy
    const result = { copied: 0, already: 0, failed: [], cancelled: false };
    for (const [i, entry] of entries.entries()) {
        if (signal.aborted) {
            result.cancelled = true;
            break;
        }
        try {
            const outcome = await copyOne(dir, entry, existing, claimed, signal);
            result[outcome]++;
        } catch (error) {
            if (signal.aborted) {
                result.cancelled = true;
                break;
            }
            result.failed.push({ media: entry.media, name: entry.name, why: error?.message || String(error) });
        }
        onProgress?.({ done: i + 1, total: entries.length, ...result, failed: result.failed.length });
    }
    return result;
}

// "name.JPG", "name_1.JPG", "name_2.JPG"… (Serval's `numbered`).
function numbered(name, n) {
    if (!n) return name;
    const dot = name.lastIndexOf(".");
    return dot > 0 ? `${name.slice(0, dot)}_${n}${name.slice(dot)}` : `${name}_${n}`;
}

async function copyOne(dir, entry, existing, claimed, signal) {
    const source = await media.streamOf(entry.media);
    let name;
    for (let n = 0; ; n++) {
        name = numbered(entry.name, n);
        const key = name.toLowerCase();
        if (claimed.has(key)) continue;
        const there = existing.get(key);
        if (!there) break;
        if (there.kind === "file" && (await sameFile(there, entry.media, source.size))) {
            claimed.add(key);
            await source.stream.cancel();
            return "already";
        }
    }
    claimed.add(name.toLowerCase());
    const handle = await dir.getFileHandle(name, { create: true });
    existing.set(name.toLowerCase(), handle);
    try {
        const writable = await handle.createWritable();
        await source.stream.pipeTo(writable, { signal });
    } catch (error) {
        // Nothing half-written is left behind: the browser discards an
        // unfinished write, and the empty file it made goes too.
        existing.delete(name.toLowerCase());
        await dir.removeEntry(name).catch(() => {});
        throw error;
    }
    return "copied";
}

// The same size and the same first and last bytes: a file copied before.
async function sameFile(handle, path, size) {
    const there = await handle.getFile();
    if (size === null || there.size !== size) return false;
    if (size === 0) return true;
    const tail = Math.max(0, size - COMPARE_BYTES);
    const [a, b, c, d] = await Promise.all([
        there.slice(0, COMPARE_BYTES).arrayBuffer(),
        media.bytesOf(path, 0, Math.min(size, COMPARE_BYTES)),
        there.slice(tail).arrayBuffer(),
        media.bytesOf(path, tail, size),
    ]);
    return equalBytes(a, b) && equalBytes(c, d);
}

function equalBytes(a, b) {
    if (a.byteLength !== b.byteLength) return false;
    const x = new Uint8Array(a);
    const y = new Uint8Array(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
}
