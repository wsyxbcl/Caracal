// The viewer sidebar never scrolls sideways, with tags and an add box open.
//   node viewer-side-e2e.mjs <caracal url> <bridge base> [shotDir]
// on screen, marks the one being read; the back-to-top button.
//   node nav-e2e.mjs <caracal url> <bridge base> [shotDir]
import WebSocket from "ws";
import { writeFileSync } from "node:fs";
const [page, base, shotFile] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tab = await (await fetch("http://127.0.0.1:9223/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => ws.on("open", r));
let id = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.on("message", (m) => { const d = JSON.parse(m); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } if (d.method === "Runtime.exceptionThrown") errs.push(d.params.exceptionDetails.exception?.description?.split("\n")[0]); });
const ev = async (e) => { const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 640, deviceScaleFactor: 1, mobile: false });
let failed = 0;
const check = (name, ok, info = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"}  ${name}${info ? "  — " + info : ""}`); };
const TABLE = new URL("bridge-table.csv", import.meta.url).pathname;
const shots = shotFile; if (shots) (await import("node:fs")).mkdirSync(shots, { recursive: true });
const shot = async (name) => { if (!shots) return; await sleep(500); const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${shots}/${name}.png`, Buffer.from(r.result.data, "base64")); };
await send("Page.navigate", { url: `${page}?t=${Date.now()}` }); await sleep(600);
await ev(`localStorage.clear(); localStorage.setItem("serval_charton.lang", "en"); indexedDB.deleteDatabase("caracal-review")`);
await send("Page.navigate", { url: `${page}?t=${Date.now()}#review&table=${encodeURIComponent(TABLE)}&source=${encodeURIComponent(base)}` }); await sleep(5000);
await ev(`document.querySelector(".rv-tile, [data-pos]")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`); await sleep(2000);
const panels = () => ev(`[...document.querySelectorAll(".rv-panel[open]")].map(p => p.dataset.panel).join(",")`);
check("only notes and keywords start expanded", await panels() === "notes");
await ev(`document.querySelector('[data-panel=notes] summary').click();
    document.querySelector('[data-panel=individuals] summary').click()`);
await sleep(100);
await ev(`document.querySelector('#review-viewer [data-action=next]').click()`);
await sleep(200);
check("viewer panel choices follow navigation", await panels() === "individuals");
await ev(`document.querySelector('#review-viewer [data-action=prev]').click()`);
await sleep(200);
const toolbarFits = () => ev(`(() => {
  const head = document.querySelector(".rv-viewer-head");
  const buttons = [...head.querySelectorAll("button")];
  return buttons.length === 3 && buttons.every(b => b.getAttribute("aria-label") &&
    b.getBoundingClientRect().top === buttons[0].getBoundingClientRect().top) &&
    head.scrollWidth <= head.clientWidth;
})()`);
check("viewer navigation stays on one line with accessible button names", await toolbarFits());
const measure = () => ev(`(() => { const side = document.querySelector(".rv-viewer-side"); const box = side.getBoundingClientRect();
  const wide = [...side.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > box.left + side.clientWidth + 0.5)
    .map((e) => e.tagName.toLowerCase() + "." + [...e.classList].join(".") + " w=" + Math.round(e.getBoundingClientRect().width) + " :" + (e.textContent || e.value || "").trim().slice(0, 30));
  return { name: document.querySelector(".rv-viewer-name")?.textContent, sw: side.scrollWidth, cw: side.clientWidth, ch: side.clientHeight, sh: side.scrollHeight, wide: wide.slice(0, 6) }; })()`);
await ev(`window.confirm = () => true`);
const add = async (field, value) => {
  await ev(`document.querySelector('.rv-viewer-side .rv-add[data-field="${field}"]').click()`); await sleep(300);
  await ev(`(() => { const i = document.querySelector(".rv-viewer-side .rv-add-input"); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`); await sleep(500);
};
await add("species", "Plateau pika 高原鼠兔");
await add("species", "Tibetan fox 藏狐");
let m = await measure();
check("two species: no sideways scroll", m.sw <= m.cw, JSON.stringify(m));
await ev(`document.querySelector('.rv-viewer-side .rv-add[data-field="individual"]').click()`); await sleep(400);
m = await measure();
check("individual box open: no sideways scroll", m.sw <= m.cw, JSON.stringify(m));
check("its species choice sits under the input", await ev(`(() => { const i = document.querySelector(".rv-viewer-side .rv-add-input").getBoundingClientRect(), s = document.querySelector(".rv-viewer-side .rv-add-species").getBoundingClientRect(); return s.top >= i.bottom; })()`));
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 2, mobile: true }); await sleep(600);
m = await measure();
check("phone: no sideways scroll", m.sw <= m.cw, JSON.stringify(m));
check("phone: navigation fits beside the counter", await toolbarFits());
await shot("viewer");
check("no exceptions", errs.length === 0, errs.join(" | "));
console.log(failed ? `${failed} FAILED` : "all passed");
ws.close(); await fetch(`http://127.0.0.1:9223/json/close/${tab.id}`);
