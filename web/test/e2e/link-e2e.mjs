// Waxbill's links: #<mode>&table=<name>.
//   node link-e2e.mjs <baseUrl> <species table.csv>
import WebSocket from "ws";
const [base, csv] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const errors = [];
ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description?.split("\n")[0]); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
let fails = 0; const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "ok  " : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };
let visits = 0;
async function visit(hash, lang = "en") {
  await send("Page.navigate", { url: `${base}/?link=${++visits}` }); await sleep(800);
  await ev(`localStorage.setItem("serval_charton.lang", ${JSON.stringify(lang)}); localStorage.setItem("caracal.review.view", "grid")`);
  await send("Page.navigate", { url: `${base}/?link=${++visits}${hash}` }); await sleep(2000);
}
const note = () => ev(`(() => { const n = document.querySelector("#link-note"); return n.classList.contains("hidden") ? null : n.textContent; })()`);
const mode = () => ev(`[...document.querySelectorAll("#mode-switch .is-active")].map((b) => b.id.replace("mode-", ""))[0] ?? null`);
const upload = async () => {
  const doc = await send("DOM.getDocument");
  const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#csv-upload" });
  await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [csv] });
  await sleep(3500);
};
const name = "tags_地青 xmp.csv";
const enc = encodeURIComponent(name);

await visit(`#species&table=${enc}`);
check("species link: names the table", (await note()) === `Open “${name}”.`, String(await note()));
await upload();
check("  after opening: Species", (await mode()) === "species", String(await mode()));
check("  note gone", (await note()) === null);

// A species link for a table without species: stays in Time, no error.
const noSpecies = new URL("nospecies.csv", import.meta.url).pathname;
await visit(`#species&table=x.csv`);
{
  const doc = await send("DOM.getDocument");
  const node = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "#csv-upload" });
  await send("DOM.setFileInputFiles", { nodeId: node.result.nodeId, files: [noSpecies] });
  await sleep(3500);
  const tabOff = await ev(`document.querySelector("#mode-species").disabled`);
  check("species link, table without species: stays in Time", tabOff && (await mode()) !== "species", `species tab disabled: ${tabOff}, mode ${await mode()}`);
}

await visit(`#review&table=${enc}`);
check("review link: Review at once", (await mode()) === "review", String(await mode()));
check("  names the table", (await note())?.includes(name));
await upload();
check("  after opening: the table is in Review", (await mode()) === "review" && !!(await ev(`document.querySelector("#review-summary")?.textContent`)));
check("  note gone", (await note()) === null);

await visit(`#time&table=${enc}`, "zh");
check("time link, Chinese note", (await note()) === `请打开“${name}”。`, String(await note()));
await upload();
check("  after opening: Time", (await mode()) === "time", String(await mode()));

await visit(`#review`);
check("plain #review still works, no note", (await mode()) === "review" && (await note()) === null);
await visit(``);
check("no link: Time, no note", (await note()) === null);
await visit(`#species&table=%E0%A4`); // broken escape
check("a broken name is shown raw, not a crash", (await note())?.includes("%E0%A4"), String(await note()));

check("no exceptions", !errors.length, errors.join(" | "));
await send("Page.close").catch(() => {}); process.exit(fails ? 1 : 0);
