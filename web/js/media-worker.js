// Media Worker for the Review tab: finds the table's media under a picked
// folder and turns them into thumbnails off the main thread, so scrolling the
// grid never waits on a decode. Thumbnails go back as small WebP blobs shown in
// <img> tiles: a <canvas> per tile is a compositor layer each, which freezes
// software compositing (the machines this runs on often have no GPU).
//
// File access has two modes. With a folder handle (File System Access, in
// Chromium) the worker resolves each media's path lazily — walk root -> subdir
// -> file, caching directory handles, listing one parent directory only as a
// case-insensitive fallback. No index of the folder is ever built. Without one
// (a folder upload, in Firefox) the page sends the File itself.
//
// The resolution and alignment code below is from RocksBeGone
// (web/media-worker.js, GPL-3.0-or-later), by the same author, who licenses
// this copy to Caracal under Apache-2.0. Its comments and limits record what
// was measured there on real camera-trap archives.

// ---- File System Access resolution ----------------------------------------
let rootHandle = null;
let stripComponents = 0;            // leading table-path components to drop for the path under root
let rootPrefix = [];                // dirs to descend from the picked folder first (see detectOffset)
// Keyed by prefix + path-under-root, so entries stay valid across probes that
// try different prefixes and offsets. A `null` value is a remembered miss:
// during alignment most lookups fail, and re-walking a directory to re-discover
// the same absence is what made a wrong pick feel like a hang.
const dirCache = new Map();

const splitPath = (p) => p.replace(/\\/g, "/").split("/").filter(Boolean);

// Lowercased listing per directory, built at most once.
//
// Both lookups below fall back to enumeration when the exact name misses, which
// is what makes a table written on Windows resolve on a case-sensitive disk. The
// fallback is also hit by every *failed* probe during alignment, and a camera
// folder holds thousands of files — measured at 79,213 filesystem calls to align
// a correctly-picked folder, because each miss re-listed the same directory.
// Listing once turns that back into the handful of lookups it should be.
const listings = new Map(); // dir key -> Map(lowercased name -> handle)

async function listingOf(handle, key) {
  let listing = listings.get(key);
  if (listing) return listing;
  listing = new Map();
  for await (const [name, h] of handle.entries()) listing.set(name.toLowerCase(), h);
  listings.set(key, listing);
  return listing;
}

// `key` identifies the PARENT directory, so its listing can be reused.
//
// `strict` skips the case-insensitive fallback. The fallback is what makes a
// table written on Windows resolve on a case-sensitive disk, so it must stay for
// real lookups — but during a wide search most lookups are *meant* to miss, and
// paying a directory listing for each one is what made searching from two levels
// up cost tens of thousands of calls.
async function childDir(parent, name, key, strict = false) {
  try { return await parent.getDirectoryHandle(name); }
  catch {
    if (strict) throw new Error("dir not found: " + name);
    const hit = (await listingOf(parent, key)).get(name.toLowerCase());
    if (hit && hit.kind === "directory") return hit;
    throw new Error("dir not found: " + name);
  }
}
async function childFile(parent, name, key, strict = false) {
  try { return await parent.getFileHandle(name); }
  catch {
    if (strict) throw new Error("file not found: " + name);
    const hit = (await listingOf(parent, key)).get(name.toLowerCase());
    if (hit && hit.kind === "file") return hit;
    throw new Error("file not found: " + name);
  }
}

// Resolve a media path (as the table has it) to a File, via the retained handle.
//
// The path walked is `<picked folder>/<prefix>/<table path minus `strip` leading
// components>`. `strip` drops components the picked folder already accounts for;
// `prefix` descends into folders the table path never mentions, which is the case
// when someone picks a level or two above the directory the paths are relative
// to.
async function resolveFile(path, strip = stripComponents, prefix = rootPrefix, strict = false) {
  if (!rootHandle) throw new Error("no folder has been picked yet");
  const parts = [...prefix, ...splitPath(path).slice(strip)];
  const filename = parts.pop();
  let handle = rootHandle, parentKey = "", key = "";
  for (const name of parts) {
    parentKey = key;
    key = key ? key + "/" + name : name;
    if (dirCache.has(key)) {
      const cached = dirCache.get(key);
      if (!cached) throw new Error("dir not found: " + name); // remembered miss
      handle = cached;
      continue;
    }
    let h;
    try { h = await childDir(handle, name, parentKey, strict); }
    catch (err) {
      // A strict miss is "not spelled exactly that", not "not there" — do not
      // let a search shortcut poison the cache for the real lookups later.
      if (!strict) dirCache.set(key, null);
      throw err;
    }
    dirCache.set(key, h);
    handle = h;
  }
  const fh = await childFile(handle, filename, key, strict);
  return fh.getFile();
}

// Find how many leading path components map to the picked folder, by probing
// sample paths (match the folder's own name first, then brute-force small
// offsets), so the user can pick any ancestor folder.
/// How many leading components of a table path the picked folder already covers.
///
/// Serval writes absolute paths from the machine that ran it (`D:\data\…`,
/// `/mnt/nas/…`), while a browser only hands us a folder handle and its name.
///
/// Scored over several samples rather than accepted on the first one. A table
/// can mix path shapes — stills written one way, videos another — and an offset
/// that happens to resolve one sample and nothing else used to be accepted
/// silently, which surfaces as blank thumbnails everywhere rather than as an error.
const MAX_DESCENT_DEPTH = 3;      // how many unmentioned levels a pick may sit above
const MAX_DIRS_PER_LEVEL = 200;   // stop collecting after this many subfolders
const MAX_ENTRIES_SCANNED = 4000; // ...and stop *looking* after this many entries
// The frontier is cumulative, so the per-level cap alone bounds nothing: three
// levels of 200 is eight million folders. This caps the search as a whole.
// Reaching it means the pick was far too high — a home directory rather than a
// media root — and the answer there is to say "not found", not to keep walking.
const MAX_PREFIXES = 3000;

/// Subfolder names directly under `handle`, bounded twice over.
///
/// Capping the folders collected is not enough: a camera folder is thousands of
/// files and no subfolders, and `entries()` yields the files too. Scanning one
/// such folder to learn it has no children cost 31,890 filesystem calls. Both
/// caps are deliberately generous — a media root with more than 200 camera
/// folders, or 4,000 entries before its first subfolder, is not a shape this
/// search needs to serve, and the user can always pick the folder directly.
async function childDirNames(handle) {
  const names = [];
  let scanned = 0;
  for await (const [name, h] of handle.entries()) {
    if (++scanned > MAX_ENTRIES_SCANNED) break;
    if (h.kind !== "directory") continue;
    names.push(name);
    if (names.length >= MAX_DIRS_PER_LEVEL) break;
  }
  return names;
}

async function detectOffset(samplePaths, onProgress = null) {
  const offsets = [];
  for (const p of samplePaths) {
    const comps = splitPath(p);
    const idx = comps.lastIndexOf(rootHandle.name);
    if (idx >= 0 && idx < comps.length - 1) offsets.push(idx + 1);
  }
  for (let o = 0; o < 8; o++) offsets.push(o); // fallback: shallow offsets
  const uniqueOffsets = [...new Set(offsets)];
  const probes = samplePaths.slice(0, 8);

  // Score one (prefix, offset) pair over every probe.
  const score = async (prefix, off) => {
    let hits = 0;
    for (const probe of probes) {
      try { await resolveFile(probe, off, prefix); hits++; } catch { /* not this one */ }
    }
    return hits;
  };

  let best = null;
  const consider = async (prefix, off) => {
    const hits = await score(prefix, off);
    if (hits > (best?.hits ?? 0)) best = { prefix, off, hits };
    return hits === probes.length;
  };

  // Phase 1 — the picked folder is the root the paths are relative to, or an
  // ancestor named in them. Unchanged, and still the only work done when the
  // pick is right.
  for (const off of uniqueOffsets) {
    if (await consider([], off)) return done(best, probes.length);
  }

  // Phase 2 — the pick is ABOVE the root, by folders the table never names.
  // Only reached when nothing above resolved, so the common case never pays for
  // it. Widening one probe at a time keeps a 200-child folder to 200 lookups
  // rather than 200 x 8 x offsets.
  let frontier = [[]];
  let examined = 0;
  for (let depth = 0; depth < MAX_DESCENT_DEPTH; depth++) {
    const next = [];
    for (const prefix of frontier) {
      if (examined + next.length >= MAX_PREFIXES) break;
      let parent = rootHandle;
      try {
        let key = "";
        for (const name of prefix) {
          parent = await childDir(parent, name, key);
          key = key ? key + "/" + name : name;
        }
      }
      catch { continue; }
      for (const name of await childDirNames(parent)) next.push([...prefix, name]);
    }
    if (!next.length) break;
    examined += next.length;
    onProgress?.({ depth: depth + 1, candidates: next.length });

    // Cheap pass: one probe, offset 0 — the shape a correctly-structured
    // archive has once you are standing in the right place.
    const promising = [];
    for (const prefix of next) {
      try { await resolveFile(probes[0], 0, prefix, true); promising.push(prefix); }
      catch { /* not below here */ }
    }
    // Every promising prefix is scored, with no early exit, so a tie is seen
    // rather than resolved by directory order. Two folders that both hold the
    // media is a real shape — an archive kept beside a working copy — and
    // silently choosing one is how a reviewer ends up judging the wrong pixels.
    // `promising` is normally one entry, so this costs nothing in practice.
    const scored = [];
    for (const prefix of promising) {
      let localBest = null;
      for (const off of uniqueOffsets) {
        const hits = await score(prefix, off);
        if (hits > (localBest?.hits ?? 0)) localBest = { prefix, off, hits };
        if (hits === probes.length) break;
      }
      if (localBest?.hits) scored.push(localBest);
    }
    if (scored.length) {
      scored.sort((a, b) => b.hits - a.hits);
      best = scored[0];
      const tied = scored.filter((s) => s.hits === best.hits);
      return done(best, probes.length, tied.length > 1 ? tied.map((t) => t.prefix) : null);
    }
    if (examined >= MAX_PREFIXES) break;
    frontier = next;
  }

  if (!best || best.hits === 0) throw new Error("could not align the folder to the table paths");
  return done(best, probes.length);
}

function done(best, probes, tiedWith = null) {
  return { offset: best.off, prefix: best.prefix, hits: best.hits, probes, tiedWith };
}

async function sourceFile(data) {
  if (data.file) return data.file;
  if (data.url) return remoteFile(data.url, data.name);
  return resolveFile(data.path);
}

// ---- Files from Waxbill -------------------------------------------------------
// A photo is read whole. A video is read in the ranges video-frames.js asks
// for (the bridge answers range requests), so its first frame costs a few
// hundred kilobytes, not the whole clip.
async function get(url, init) {
  let response;
  try {
    response = await fetch(url, { cache: "no-store", ...init });
  } catch {
    throw new Error("unreachable"); // Waxbill closed, or this worker may not reach it
  }
  if (response.status === 404) throw new Error("missing");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

async function remoteFile(url, path) {
  const name = path.split(/[\\/]/).pop();
  if (!VIDEO_RE.test(name)) return new File([await (await get(url)).blob()], name);
  const head = await get(url, { headers: { Range: "bytes=0-0" } });
  const size = Number(head.headers.get("Content-Range")?.split("/")[1]);
  await head.arrayBuffer();
  if (!(size >= 0)) return new File([await (await get(url)).blob()], name);
  return new RangeFile(url, name, size);
}

// Just enough of a File for video-frames.js: name, size, slice().arrayBuffer().
class RangeFile {
  constructor(url, name, size, start = 0, end = size) {
    Object.assign(this, { url, name, size: end - start, start, end });
  }
  slice(a = 0, b = this.size) {
    const from = this.start + Math.max(0, a);
    const to = Math.min(this.end, this.start + b);
    return new RangeFile(this.url, this.name, this.size, from, Math.max(from, to));
  }
  async arrayBuffer() {
    if (this.end <= this.start) return new ArrayBuffer(0);
    const response = await get(this.url, { headers: { Range: `bytes=${this.start}-${this.end - 1}` } });
    const buffer = await response.arrayBuffer();
    // A server that ignored the range sent the whole file.
    return response.status === 206 ? buffer : buffer.slice(this.start, this.end);
  }
}

// ---- Thumbnails ------------------------------------------------------------
// A JPEG decodes at a reduced size far faster than at full size, and the tile
// never needs more; the WebP re-encode keeps a cache of thousands affordable.
const THUMB_TYPE = "image/webp";
const THUMB_QUALITY = 0.8;
const VIDEO_RE = /\.(mp4|mov|avi|m4v|mkv)$/i;

async function thumbnail(file, width) {
  const bitmap = VIDEO_RE.test(file.name)
    ? await videoFrame(file, width)
    : await createImageBitmap(file, {
        imageOrientation: "from-image",
        resizeWidth: width,
        resizeQuality: "medium",
      });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.convertToBlob({ type: THUMB_TYPE, quality: THUMB_QUALITY });
}

// A video's tile shows its first frame, decoded with WebCodecs from only the
// samples needed to reach it (video-frames.js, loaded on the first video).
// AVI cannot be demuxed here and WebCodecs needs a secure context: those keep
// the plain "video" label, as does any clip that fails to decode.
async function videoFrame(file, width) {
  let bitmap = null;
  try {
    const { extractFrames, DEMUXABLE } = await import("./video-frames.js");
    if (DEMUXABLE.test(file.name)) {
      await extractFrames(file, [0], async (_number, frame) => {
        bitmap = await createImageBitmap(frame, { resizeWidth: width, resizeQuality: "medium" });
      });
    }
  } catch { /* labelled instead */ }
  if (!bitmap) throw new Error("video");
  return bitmap;
}

// ---- Which files are there --------------------------------------------------
// Grouped by directory so each directory is opened and listed once: checking
// 25,000 files is then a few hundred directory reads, not 25,000 lookups.
async function check(paths) {
  const byDir = new Map();
  for (const path of paths) {
    const parts = [...rootPrefix, ...splitPath(path).slice(stripComponents)];
    const name = parts.pop();
    const dir = parts.join("/");
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push({ path, name });
  }
  const missing = [];
  for (const [dir, files] of byDir) {
    let listing = null;
    try {
      let handle = rootHandle, key = "", parentKey = "";
      for (const name of dir ? dir.split("/") : []) {
        parentKey = key;
        key = key ? key + "/" + name : name;
        handle = dirCache.get(key) || await childDir(handle, name, parentKey);
        dirCache.set(key, handle);
      }
      listing = await listingOf(handle, key);
    } catch { /* the whole directory is missing */ }
    for (const file of files) {
      const hit = listing?.get(file.name.toLowerCase());
      if (!hit || hit.kind !== "file") missing.push(file.path);
    }
  }
  return { checked: paths.length, missing };
}

self.onmessage = async (event) => {
  const { id, kind } = event.data;
  try {
    if (kind === "setRoot") {
      rootHandle = event.data.rootHandle;
      dirCache.clear();
      listings.clear();
      rootPrefix = [];
      stripComponents = 0;
      // Further workers are handed the alignment the first one found.
      const given = event.data.align;
      const aligned = given
        ? { offset: given.offset, prefix: given.prefix || [], hits: 0, probes: 0 }
        : await detectOffset(event.data.samplePaths, (p) =>
            self.postMessage({ id, progress: true, ...p }));
      stripComponents = aligned.offset;
      rootPrefix = aligned.prefix || [];
      self.postMessage({ id, ok: true, ...aligned });
      return;
    }
    if (kind === "thumb") {
      // Timed in two parts for the benchmark: finding the file under the
      // folder, then reading and decoding it.
      const t0 = performance.now();
      const file = await sourceFile(event.data);
      const t1 = performance.now();
      const blob = await thumbnail(file, event.data.width);
      const timing = { findMs: t1 - t0, decodeMs: performance.now() - t1, bytes: file.size, video: VIDEO_RE.test(file.name) };
      self.postMessage({ id, ok: true, blob, timing });
      return;
    }
    if (kind === "file") {
      self.postMessage({ id, ok: true, file: await sourceFile(event.data) });
      return;
    }
    if (kind === "check") {
      self.postMessage({ id, ok: true, ...(await check(event.data.paths)) });
      return;
    }
    throw new Error(`unknown request ${kind}`);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
