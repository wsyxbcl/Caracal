// Where the Review tab gets its media. One interface over three sources: a
// picked folder (File System Access, Chromium), whose paths a worker resolves
// on demand; a folder upload (other browsers), whose files were matched to the
// table up front; or Waxbill on this computer, which serves the files its
// table lists (Waxbill's caracal-bridge.md).
//
// Thumbnails are decoded in a small pool of workers, only for what the grid
// asks for, newest request first, and kept in an LRU of object URLs bounded by
// bytes.

const VIDEO_RE = /\.(mp4|mov|avi|m4v|mkv)$/i;
const PLAYABLE_RE = /\.(mp4|m4v|mov)$/i;
export const isVideo = (path) => VIDEO_RE.test(path);
// What a <video> element can usually play; AVI cannot be.
export const playable = (path) => PLAYABLE_RE.test(path);

// Sized from the device, as RocksBeGone does: deviceMemory is in GB and
// reported coarsely (Chrome caps it at 8).
const CACHE_BYTES = Math.max(48, Math.min(256, (navigator.deviceMemory || 4) * 24)) * 1024 * 1024;
// ?bench&workers=N overrides the pool size, to compare on one machine.
const WORKERS = (() => {
    const asked = Number(new URLSearchParams(location.search).get("workers"));
    if (asked >= 1 && asked <= 16) return Math.floor(asked);
    return Math.min(4, Math.max(2, (navigator.hardwareConcurrency || 4) >> 1));
})();
const PER_WORKER = 2; // decodes in flight per worker
export const decodersInFlight = () => ({ workers: WORKERS, perWorker: PER_WORKER });

let source = null; // { kind: "folder" | "upload" | "remote", label, files?: Map(path -> File), base? }
let workers = [];
let nextId = 1;
const replies = new Map(); // request id -> { resolve, reject, progress }

const cache = new Map(); // key -> { url, bytes } | { error }, in use order
let cacheBytes = 0;
let queue = []; // keys waiting, most wanted first
const waiting = new Map(); // key -> { path, width, listeners: [] }
let active = 0;
// Bumped whenever the source changes, so a decode still running for the old
// folder is thrown away instead of filling the new folder's cache.
let generation = 0;
// What each thumbnail cost, for the benchmark (?bench).
let timings = [];
export const thumbTimings = () => timings;
export const resetThumbTimings = () => {
    timings = [];
};

export const linked = () => source !== null;
export const sourceKind = () => source?.kind ?? null;

function startWorkers() {
    for (const worker of workers) worker.terminate();
    workers = [];
    // Requests to the workers just stopped will never be answered: settle them
    // now, or their decode slots stay taken and their callers wait forever.
    for (const handler of replies.values()) handler.reject(new Error("replaced"));
    replies.clear();
    for (let i = 0; i < WORKERS; i++) {
        const worker = new Worker(new URL("./media-worker.js", import.meta.url), { type: "module" });
        worker.onmessage = (event) => {
            const reply = event.data;
            const handler = replies.get(reply.id);
            if (!handler) return;
            if (reply.progress) {
                handler.progress?.(reply);
                return;
            }
            replies.delete(reply.id);
            if (reply.ok) handler.resolve(reply);
            else handler.reject(new Error(reply.error));
        };
        workers.push(worker);
    }
}

function ask(worker, message, progress) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
        replies.set(id, { resolve, reject, progress });
        worker.postMessage({ id, ...message });
    });
}

let turn = 0;
const anyWorker = () => workers[turn++ % workers.length];

/// Use a picked folder. The first worker works out where the table's paths
/// sit under it (from `samplePaths`) and the others are handed the answer.
export async function linkFolder(rootHandle, samplePaths, onProgress) {
    forget();
    startWorkers();
    const aligned = await ask(workers[0], { kind: "setRoot", rootHandle, samplePaths }, onProgress);
    const align = { offset: aligned.offset, prefix: aligned.prefix };
    await Promise.all(workers.slice(1).map((w) => ask(w, { kind: "setRoot", rootHandle, align })));
    source = { kind: "folder", label: rootHandle.name };
    return aligned;
}

/// Use a folder upload: `files` maps each table media path to its File, and
/// `ambiguous` holds the paths several uploaded files could be.
export function linkFiles(files, label, ambiguous = new Set()) {
    forget();
    startWorkers();
    source = { kind: "upload", label, files, ambiguous };
}

/// Use Waxbill's bridge at `base`. `onLost` is called when Waxbill stops
/// answering (it has closed).
export function linkRemote(base, label, onLost) {
    forget();
    startWorkers();
    source = { kind: "remote", label, base, viaPage: false, onLost, lost: false };
}

/// Where Waxbill serves `path`, or null for the other sources. A <video> can
/// play from it directly: the bridge answers range requests, so only what is
/// watched is read.
export function urlOf(path) {
    return source?.kind === "remote" ? `${source.base}media?path=${encodeURIComponent(path)}` : null;
}

// A file from Waxbill, read by the page.
async function fetchRemote(path, init = {}) {
    const from = source;
    let response;
    try {
        response = await fetch(urlOf(path), { cache: "no-store", ...init });
    } catch {
        if (from === source && !from.lost) {
            from.lost = true;
            from.onLost?.();
        }
        throw new Error("unreachable");
    }
    if (response.status === 404) throw new Error("missing");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
}

/// Whether Waxbill has `path`, without reading it (for a video, which plays
/// from its URL and so says nothing when it is missing).
export async function probe(path) {
    if (source?.kind !== "remote") return;
    await fetchRemote(path, { headers: { Range: "bytes=0-0" } });
}

// Why an upload has no file for `path`.
const absence = (path) => (source.ambiguous.has(path) ? "ambiguous" : "missing");

/// Which of `paths` the folder has, read a directory at a time.
export async function check(paths) {
    if (source?.kind === "upload") {
        const missing = paths.filter((p) => !source.files.has(p));
        return { checked: paths.length, missing };
    }
    if (source?.kind === "remote") {
        // Waxbill checks its own disk; one that cannot says nothing, and each
        // missing file shows on its own tile instead.
        const response = await fetch(`${source.base}missing`, { cache: "no-store" });
        if (!response.ok) return { checked: 0, missing: null };
        const listed = new Set((await response.json()).missing || []);
        return { checked: paths.length, missing: paths.filter((p) => listed.has(p)) };
    }
    return ask(workers[0], { kind: "check", paths });
}

// A thumbnail from a worker. Waxbill's files are fetched by the worker itself,
// unless the browser lets only the page reach this computer: then the page
// fetches them and hands the worker the bytes.
async function askThumb(path, width) {
    if (source.kind === "upload") return ask(anyWorker(), { kind: "thumb", width, file: source.files.get(path) ?? null });
    if (source.kind !== "remote") return ask(anyWorker(), { kind: "thumb", width, path });
    const from = source;
    if (!from.viaPage) {
        try {
            return await ask(anyWorker(), { kind: "thumb", width, url: urlOf(path), name: path });
        } catch (error) {
            if (error.message !== "unreachable") throw error;
        }
    }
    const file = await fileOf(path);
    from.viaPage = true;
    return ask(anyWorker(), { kind: "thumb", width, file });
}

/// The media file itself, for the viewer.
export async function fileOf(path) {
    if (!source) throw new Error("no media folder is linked");
    if (source.kind === "upload") {
        const file = source.files.get(path);
        if (!file) throw new Error(absence(path));
        return file;
    }
    if (source.kind === "remote") {
        const blob = await (await fetchRemote(path)).blob();
        return new File([blob], path.split(/[\\/]/).pop(), { type: blob.type });
    }
    try {
        return (await ask(anyWorker(), { kind: "file", path })).file;
    } catch (error) {
        // The folder has no such file or folder: said the same way for every source.
        throw /^(file|dir) not found/.test(error.message) ? new Error("missing") : error;
    }
}

/// The media file as a stream, for copying it: `{ stream, size }`. From
/// Waxbill it is written as it arrives instead of being held in memory first.
export async function streamOf(path) {
    if (source?.kind === "remote") {
        const response = await fetchRemote(path);
        return { stream: response.body, size: Number(response.headers.get("Content-Length")) || null };
    }
    const file = await fileOf(path);
    return { stream: file.stream(), size: file.size };
}

/// Bytes `start` to `end` of the media file (a range request from Waxbill).
export async function bytesOf(path, start, end) {
    if (source?.kind === "remote") {
        const response = await fetchRemote(path, { headers: { Range: `bytes=${start}-${end - 1}` } });
        const buffer = await response.arrayBuffer();
        return response.status === 206 ? buffer : buffer.slice(start, end);
    }
    return (await fileOf(path)).slice(start, end).arrayBuffer();
}

// ---- thumbnails ---------------------------------------------------------------

const keyOf = (path, width) => `${width}|${path}`;

/// A cached thumbnail: `{ url }`, `{ error }`, or undefined when not made yet.
export function cachedThumb(path, width) {
    const key = keyOf(path, width);
    const hit = cache.get(key);
    if (hit) {
        cache.delete(key); // refresh its place in the LRU
        cache.set(key, hit);
    }
    return hit;
}

/// Ask for thumbnails: `paths` in priority order (on screen first). Anything
/// queued earlier and not in this list is dropped before it costs a read, so
/// fast scrolling does not leave a backlog behind it.
export function want(paths, width, onReady) {
    if (!source) return;
    const keys = [];
    for (const path of paths) {
        const key = keyOf(path, width);
        if (cache.has(key)) continue;
        let entry = waiting.get(key);
        if (!entry) {
            entry = { path, width, listeners: [], started: false };
            waiting.set(key, entry);
        }
        if (!entry.listeners.includes(onReady)) entry.listeners.push(onReady);
        if (!entry.started) keys.push(key);
    }
    const wanted = new Set(keys);
    for (const key of queue) if (!wanted.has(key) && !waiting.get(key)?.started) waiting.delete(key);
    queue = keys;
    pump();
}

function pump() {
    while (active < workers.length * PER_WORKER && queue.length) {
        const key = queue.shift();
        const entry = waiting.get(key);
        if (!entry || entry.started) continue;
        // An upload without this file: nothing for a worker to try.
        if (source.kind === "upload" && !source.files.has(entry.path)) {
            store(generation, key, { error: absence(entry.path) });
            waiting.delete(key);
            for (const listener of entry.listeners) listener(entry.path);
            continue;
        }
        entry.started = true;
        active++;
        const asked = generation;
        askThumb(entry.path, entry.width)
            .then(({ blob, timing }) => {
                timings.push(timing);
                store(asked, key, { url: URL.createObjectURL(blob), bytes: blob.size });
            })
            .catch((error) => {
                const why = ["video", "unreachable"].includes(error.message) ? error.message : "missing";
                store(asked, key, { error: why });
            })
            .finally(() => {
                active--;
                // Only the request this decode served: after a reset the same
                // picture may be waiting again, for a decode of its own.
                if (waiting.get(key) === entry) {
                    waiting.delete(key);
                    for (const listener of entry.listeners) listener(entry.path);
                }
                pump();
            });
    }
}

function store(asked, key, value) {
    if (asked !== generation) {
        if (value.url) URL.revokeObjectURL(value.url);
        return;
    }
    cache.set(key, value);
    cacheBytes += value.bytes || 0;
    for (const [oldKey, old] of cache) {
        if (cacheBytes <= CACHE_BYTES) break;
        if (!old.url) continue;
        URL.revokeObjectURL(old.url);
        cacheBytes -= old.bytes;
        cache.delete(oldKey);
    }
}

/// Drop every cached thumbnail but keep the source (for the benchmark, to time
/// thumbnails from cold).
export function clearThumbs() {
    generation++;
    queue = [];
    waiting.clear();
    for (const entry of cache.values()) if (entry.url) URL.revokeObjectURL(entry.url);
    cache.clear();
    cacheBytes = 0;
}

/// Drop the source, the queue and every cached thumbnail.
export function forget() {
    generation++;
    source = null;
    queue = [];
    waiting.clear();
    for (const entry of cache.values()) if (entry.url) URL.revokeObjectURL(entry.url);
    cache.clear();
    cacheBytes = 0;
}

// ---- the folder linked last time --------------------------------------------------
// Chrome and Edge can keep a folder handle in IndexedDB, so the next visit asks
// once (or not at all, after "allow on every visit") instead of making the
// person find the folder again.
const DB_NAME = "caracal-review";
const DB_STORE = "kv";
const FOLDER_KEY = "mediaFolder";

function openDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function stored(mode, run) {
    const db = await openDb();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(DB_STORE, mode);
            const request = run(tx.objectStore(DB_STORE));
            tx.oncomplete = () => resolve(request.result);
            tx.onerror = tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

export async function rememberFolder(handle) {
    try {
        await stored("readwrite", (store) => store.put(handle, FOLDER_KEY));
    } catch {
        /* not kept: the folder is picked again next time */
    }
}

export async function rememberedFolder() {
    try {
        const handle = await stored("readonly", (store) => store.get(FOLDER_KEY));
        return handle?.kind === "directory" ? handle : null;
    } catch {
        return null;
    }
}
