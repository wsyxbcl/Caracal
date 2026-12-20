// Synthetic, opt-in benchmark. Run against a release build of pkg-review.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const asset = name => readFileSync(new URL("../pkg-review/caracal_review" + name, import.meta.url));
const { initSync, ReviewSession } = await import("data:text/javascript;base64," + asset(".js").toString("base64"));
const { memory } = initSync({ module: asset("_bg.wasm") });
const files = Array.from({length: 50000}, (_, i) => "/survey/deployment/2026/" + i + ".jpg");
const csv = ["path,species,keywords,description", ...files.map((file, i) =>
    file + ",Fox,rock|den,Survey note " + i + " #winter #camera" + i % 20)].join("\n");
const bytes = new TextEncoder().encode(csv);
function measure(label, fn, n = 1) {
    const start = performance.now();
    for (let i = 0; i < n; i++) fn(i);
    console.log(label, ((performance.now() - start) / n).toFixed(2), "ms");
}
let session, saved;
measure("open", () => { session = new ReviewSession(bytes); });
measure("first counts", () => session.counts_json("{}"));
measure("warm counts", () => session.counts_json("{}"), 12);
measure("keyword query", () => assert.equal(session.query('{"keywords":["camera5"]}', "name").length, 2500), 10);
measure("single edit + serialize history", i => {
    session.apply(JSON.stringify({op:"rating", files:[files[i]], rating:4}));
    saved = session.edits_json();
}, 1000);
measure("1000-file paste", i => {
    session.apply(JSON.stringify({op:"paste", files:files.slice(i*1000,i*1000+1000),
        snapshot:{rows:[], fields:["description"], description:"new note #den"}}));
    saved = session.edits_json();
}, 5);
console.log("history UTF-8 bytes", Buffer.byteLength(saved), "wasm heap bytes", memory.buffer.byteLength);
measure("undo", () => assert.ok(session.undo()));
session.free();
session = new ReviewSession(bytes);
measure("restore", () => assert.equal(session.replay_json(saved), 0));
assert.equal(session.changed_count(), 5000);
session.free();
