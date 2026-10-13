// Where the Review tab gets its media. One interface over two sources: a
// picked folder (File System Access, Chromium), whose paths a worker resolves
// on demand, or a folder upload (other browsers), whose files were matched to
// the table up front. A third source (Waxbill serving the files locally) would
// be one more implementation of `fileOf`.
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

let source = null; // { kind: "folder" | "upload", label, files?: Map(path -> File) }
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

// Why an upload has no file for `path`.
const absence = (path) => (source.ambiguous.has(path) ? "ambiguous" : "missing");

/// Which of `paths` the folder has, read a directory at a time.
export async function check(paths) {
    if (source?.kind === "upload") {
        const missing = paths.filter((p) => !source.files.has(p));
        return { checked: paths.length, missing };
    }
    return ask(workers[0], { kind: "check", paths });
}

function request(path) {
    return source.kind === "upload" ? { file: source.files.get(path) ?? null } : { path };
}

/// The media file itself, for the viewer.
export async function fileOf(path) {
    if (!source) throw new Error("no media folder is linked");
    if (source.kind === "upload") {
        const file = source.files.get(path);
        if (!file) throw new Error(absence(path));
        return file;
    }
    return (await ask(anyWorker(), { kind: "file", path })).file;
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
        ask(anyWorker(), { kind: "thumb", width: entry.width, ...request(entry.path) })
            .then(({ blob, timing }) => {
                timings.push(timing);
                store(asked, key, { url: URL.createObjectURL(blob), bytes: blob.size });
            })
            .catch((error) => store(asked, key, { error: error.message === "video" ? "video" : "missing" }))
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
