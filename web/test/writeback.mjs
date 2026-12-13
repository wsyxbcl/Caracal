import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const source = await readFile(new URL("../js/review-writeback.js", import.meta.url), "utf8");
const { writeFields, receipts, pendingWrites } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
const before = {rating: null, species: ["狐","鹿"], individuals: ["A"]};
assert.deepEqual(writeFields(before, {...before, rating: 0, species: ["鹿","狐"]}), ["rating"]);
assert.deepEqual(writeFields(before, {...before, species: ["狐"], individuals: ["B"]}), ["species","individual"]);
console.log("ok    writeback compares only editable fields and distinguishes an empty rating from zero");

const original = [before, before, before];
const rows = [
    {...before, index: 0, media: "A", rating: 0},
    {...before, index: 1, media: "B", species: ["鹿"], individuals: ["B"]},
    {...before, index: 2, media: "C", individuals: []},
];
const session = {
    query: () => [0,1,2],
    records_json: () => JSON.stringify(rows),
    original_labels_json: () => JSON.stringify(original),
};
const plan = pendingWrites(session, new Map());
assert.deepEqual({...plan.fields}, {A:["rating"], B:["species","individual"]});
assert.deepEqual(plan.blocked, ["C"]);
assert.deepEqual(plan.counts, {rating:1, species:1, individual:1});
assert.deepEqual({...pendingWrites(session, new Map([[0,rows[0]]])).fields}, {B:["species","individual"]});
console.log("ok    plan excludes empty lists and acknowledged values, counts fields and keeps zero");

const a = {path:"A",status:"applied",code:"written"};
const b = {path:"B",status:"applied",code:"already"};
const parse = results => receipts(plan.submitted, results);
assert.equal(parse([b,a]).get("B").status, "applied");
for (const bad of [[], [a], [a,b,b], [a,{...b,code:"unverified"}], [a,{...b,status:"oops"}],
    [a,b,{...a,path:"unknown"}], [a,b,null], {}]) {
    assert.equal(parse(bad).get("B").code, "unverified");
}
assert.equal(parse([a,b,b]).get("A").status, "applied");
for (const code of ["deferred","cancelled","invalid","missing","failed","unverified"]) {
    assert.equal(parse([a,{path:"B",status:"retry",code}]).get("B").code, code);
}
console.log("ok    malformed, duplicate, missing and unrelated acknowledgements cannot mark files saved");
