import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const source = await readFile(new URL("../js/review-writeback.js", import.meta.url), "utf8");
const { writeFields } = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
const before = {rating: null, species: ["狐","鹿"], individuals: ["A"]};
assert.deepEqual(writeFields(before, {...before, rating: 0, species: ["鹿","狐"]}), ["rating"]);
assert.deepEqual(writeFields(before, {...before, species: ["狐"], individuals: ["B"]}), ["species","individual"]);
console.log("ok    writeback compares only editable fields and distinguishes an empty rating from zero");
