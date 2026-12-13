// Mixed Serval inputs through the normal upload, Time, Species and Media views.
import assert from "node:assert/strict";
import WebSocket from "ws";

const [page] = process.argv.slice(2);
const browser = process.env.CARACAL_QUALITY_CDP || "http://127.0.0.1:9223";
const tab = await (await fetch(browser + "/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve) => ws.once("open", resolve));
let sequence = 0;
const pending = new Map();
const exceptions = [];
ws.on("message", (message) => {
    const data = JSON.parse(message);
    if (data.id) {
        pending.get(data.id)?.(data);
        pending.delete(data.id);
    }
    if (data.method === "Runtime.exceptionThrown") exceptions.push(data.params.exceptionDetails);
});
function send(method, params = {}) {
    return new Promise((resolve) => {
        const id = ++sequence;
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
    });
}
async function evaluate(expression) {
    const reply = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception.description);
    return reply.result.result.value;
}
async function until(expression) {
    for (let i = 0; i < 100; i++) {
        if (await evaluate(expression)) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(expression + " — " + await evaluate("document.querySelector('#error')?.textContent") + JSON.stringify(exceptions));
}
async function upload(csv, name, waitForOpen = true) {
    await evaluate(`(() => {
        const source = new DataTransfer();
        source.items.add(new File([${JSON.stringify(csv)}], ${JSON.stringify(name)}));
        const input = document.querySelector("#csv-upload");
        input.files = source.files;
        input.dispatchEvent(new Event("change"));
    })()`);
    if (waitForOpen) await until(`document.querySelector("#current-source-name").textContent === ${JSON.stringify(name)}`);
}
const click = (id) => evaluate(`document.querySelector(${JSON.stringify(id)}).click()`);
try {
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: 'localStorage.setItem("serval_charton.lang", "en")' });
    await send("Page.navigate", { url: page });
    await until('document.querySelector("#intro-lede")?.textContent && document.documentElement.lang === "en"');
    for (const [name, status, species] of [["tags", "read_status", true], ["init", "xmp_status", false], ["old", "", true]]) {
        await click("#mode-time");
        const header = ["path", "deployment", "datetime", "xmp_update_datetime", ...(species ? ["species"] : []), ...(status ? [status, "read_error"] : [])];
        const field = (file, original, update, state, error) =>
            ["A/" + file + ".jpg", "A", original, update, ...(species ? ["Fox"] : []), ...(status ? [state, error] : [])].join(",");
        const success = status === "xmp_status" ? "created" : "succeeded";
        const rows = [
            field("normal", "2001-01-01", "2025-07-04 11:23:34", success, ""),
            field("missing", "", "", success, ""),
            field("invalid", "2025-07-04", "typo", success, ""),
        ];
        if (status) rows.push(field("failed", "", "ignored", "failed", "read error from Serval"));
        await upload([header.join(","), ...rows].join("\n"), name + ".csv");
        await until(`document.querySelector("#metric-rows").textContent === "${rows.length} rows" && document.querySelector("#overview-frame svg")`);
        assert.equal(await evaluate('document.querySelector("#time-participation").textContent'), "1 row used in time analysis");
        assert.match(await evaluate('document.querySelector("#metric-range").textContent'), /2025-07-04/);
        const details = 'document.querySelector("#table-quality")';
        await until(`!${details}.hidden`);
        assert.match(await evaluate(details + '.querySelector("summary").textContent'), new RegExp((status ? "1" : "0") + " failed · 1 missing time · 1 malformed time"));
        await evaluate(details + ".open = true");
        await until(details + '.querySelector("li")');
        const paths = await evaluate(details + '.querySelector("ul").textContent');
        assert.match(paths, /missing\.jpg/);
        assert.match(paths, /invalid\.jpg.*typo/);
        if (status) assert.match(paths, status === "read_status" ? /failed\.jpg.*read error from Serval/ : /failed\.jpg.*Serval log/);
        if (species) {
            await click("#mode-species");
            await until('document.querySelector("#species-table-wrap tr[data-species=Fox]")');
            assert.equal(await evaluate('document.querySelector("#species-table-wrap tr[data-species=Fox]").cells[2].textContent.trim()'), "3");
        }
        await click("#mode-review");
        await until('document.querySelector("#review-summary")?.textContent.includes("3")');
        await click('[data-view="table"]');
        await until('document.querySelectorAll(".rv-name").length === 3');
        assert.deepEqual(await evaluate('[...document.querySelectorAll(".rv-name")].map(e => e.textContent.trim()).sort()'), ["invalid.jpg", "missing.jpg", "normal.jpg"]);
        console.log("ok   " + name + " counts, time precedence, diagnostics and visible media");
    }
    await upload("path,deployment,species\nA/untimed.jpg,A,Fox", "no-time-columns.csv");
    await until('document.querySelector(".rv-name")?.textContent === "untimed.jpg"');
    await click("#mode-time");
    await until('document.querySelector("#overview-frame").textContent.includes("datetime or xmp_update_datetime")');
    console.log("ok   missing columns allow Media and explain the Time limitation");
    await upload("unrelated\noops", "bad-replacement.csv", false);
    await until('document.querySelector("#error").textContent.includes("bad-replacement.csv")');
    assert.equal(await evaluate('document.querySelector("#current-source-name").textContent'), "no-time-columns.csv");
    assert.match(await evaluate('document.querySelector("#overview-frame").textContent'), /datetime or xmp_update_datetime/);
    console.log("ok   failed replacement restores the original missing-column explanation");
    await upload("path,deployment,datetime,read_status\nA/failed.jpg,A,nonsense,failed", "failed-only.csv");
    await until('document.querySelector("#overview-frame").textContent.includes("No rows")');
    assert.match(await evaluate('document.querySelector("#table-quality summary").textContent'), /1 failed · 0 missing time · 0 malformed time/);
    console.log("ok   failed-only input keeps its diagnostic available");
    const choose = (selector, value) => evaluate(`(() => {
        const select = document.querySelector(${JSON.stringify(selector)});
        select.value = ${JSON.stringify(value)};
        select.dispatchEvent(new Event("change"));
    })()`);
    const checkEmptyScope = async () => {
        await until('document.querySelector("#overview-frame").textContent.includes("No rows")');
        await choose("#lang-select", "zh");
        await click("#theme-toggle");
        await until('document.querySelector("#overview-frame").textContent.includes("没有时间有效")');
        assert.equal(await evaluate('document.querySelector("#export-inventory-xlsx").disabled'), true);
        assert.equal(await evaluate('document.querySelectorAll("#inventory-frame tbody tr, #overview-frame svg").length'), 0);
        await choose("#lang-select", "en");
    };
    await upload("path,deployment,datetime,species\nA/good.jpg,A,2025-01-01,Fox\nA/missing.jpg,A,,Hare", "species-scope.csv");
    await until('document.querySelector("#overview-frame svg")');
    await click("#mode-species");
    await until('document.querySelector("#species-table-wrap tr[data-species=Hare]")');
    await click("#species-table-wrap tr[data-species=Hare]");
    await click("#species-open-time");
    await checkEmptyScope();
    console.log("ok   untimed species selection clears charts and inventory across language and theme changes");
    await click("#mode-time");
    const deployments = Array.from({ length: 121 }, (_, i) => ["A/" + i + ".jpg", "A" + i, "", "untimed"].join(","));
    await upload(["path,deployment,datetime,collection", "A/good.jpg,good,2025-01-01,timed", ...deployments].join("\n"), "collection-scope.csv");
    await until('document.querySelector("#time-collection option[value=timed]")');
    await choose("#time-collection", "timed");
    await until('document.querySelector("#overview-frame svg")');
    await choose("#time-collection", "untimed");
    await checkEmptyScope();
    console.log("ok   untimed collection replaces the previous collection's charts and inventory");
    await upload([
        "path,deployment,datetime,species,event_id,latitude,longitude,camera_days",
        "A/a.jpg,A,2025-01-01,Fox,1,34.123,102.123,10",
        "A/b.jpg,A,2025-01-01,Fox,1,34.123,102.123,10",
        "B/c.jpg,B,2025-01-01,Hare,2,34.124,102.123,30",
        "C/d.jpg,C,2025-01-01,Fox,3,39,104,20",
    ].join("\n"), "rai.csv");
    await until('document.querySelector("#overview-frame svg")');
    await evaluate(`(() => {
        const rectangle = L.rectangle;
        window.cells = [];
        L.rectangle = (...args) => {
            const cell = rectangle(...args);
            cells.push(cell);
            return cell;
        };
    })()`);
    await click("#mode-species");
    await until('document.querySelector("#species-table-wrap tr[data-species=Fox]")');
    await click("#species-table-wrap tr[data-species=Fox]");
    await until("cells.length >= 2");
    assert.equal(await evaluate('document.querySelector("#rai-scale")?.value'), "5");
    const bounds = 'cells.find(c => c.getBounds().contains([34.123,102.123]))';
    const initial = await evaluate(bounds + '.getBounds().toBBoxString()');
    const tip = await evaluate(bounds + '.getTooltip().getContent()');
    assert.match(tip, /2\.5\b/);
    assert.match(tip, /40 cam-days/);
    assert.match(tip, /1 of 2/);
    console.log("ok   default RAI pools camera days including zero detections and counts distinct events");
    await evaluate('window.raiMap = cells[0]._map; cells.length = 0');
    await click("#species-deployments .chip");
    await until("!raiMap._animatingZoom");
    await until('cells.length > 0');
    assert.equal(await evaluate(bounds + '.getBounds().toBBoxString()'), initial);
    console.log("ok   deployment filtering keeps the grid fixed");
    await click("#species-deployments .chip");
    await until("!raiMap._animatingZoom");
    await evaluate('void raiMap.setView([34,102], 9, {animate:false})');
    for (const km of [1,2,3,4,5]) {
        await evaluate("cells.length = 0");
        await choose("#rai-scale", String(km));
        const height = await evaluate('cells[0].getBounds().getNorth() - cells[0].getBounds().getSouth()');
        assert.ok(Math.abs(height * 111 - km) < 0.01);
    }
    await choose("#rai-scale", "point");
    assert.equal(await evaluate('Object.values(raiMap._layers).filter(l => l instanceof L.CircleMarker).length'), 3);
    assert.equal(await evaluate('raiMap.getZoom()'), 9);
    assert.ok(await evaluate('raiMap.getCenter().distanceTo([34,102]) < 100'));
    await choose("#lang-select", "zh");
    await until('document.querySelector("#base-map-label")?.textContent === "底图"');
    assert.equal(await evaluate('document.querySelector(".rai-legend > div").textContent'), "RAI");
    assert.match(await evaluate('document.querySelector(".rai-legend .bar").style.background'), /rgb\(255, 255, 255\)/);
    assert.ok(await evaluate('Object.values(raiMap._layers).some(l => l instanceof L.CircleMarker && l.options.fillColor === "rgb(255,255,255)" && l.options.fillOpacity === 1)'));
    assert.match(await evaluate('Object.values(raiMap._layers).find(l => l instanceof L.CircleMarker).getTooltip().getContent()'), /位点/);
    await choose("#lang-select", "en");
    console.log("ok   point and kilometre scales keep the view, zero is white and the legend reads RAI");
    const priorTheme = await evaluate("document.documentElement.dataset.theme");
    const priorMap = await evaluate('document.querySelector("#base-map").value');
    for (const mode of ["light", "dark"]) {
        if (await evaluate('document.documentElement.dataset.theme') !== mode) await click("#theme-toggle");
        assert.ok(await evaluate(`(() => {
            const root = getComputedStyle(document.documentElement);
            const ink = root.getPropertyValue("--ink").trim(), card = root.getPropertyValue("--card").trim();
            const sample = document.createElement("div");
            sample.style.color = ink;
            sample.style.backgroundColor = card;
            document.body.append(sample);
            const reference = getComputedStyle(sample);
            const ok = ["#base-map", "#rai-scale", ".rai-legend", ".leaflet-control-zoom-in"].every(selector => {
                const style = getComputedStyle(document.querySelector(selector));
                return style.color === reference.color && style.backgroundColor === reference.backgroundColor;
            });
            sample.remove();
            return ok;
        })()`));
        assert.equal(await evaluate('getComputedStyle(document.querySelector("#species-map .leaflet-overlay-pane")).filter'), "none");
    }
    await choose("#base-map", "amap");
    assert.match(await evaluate('getComputedStyle(document.querySelector("#species-map .leaflet-tile-pane")).filter'), /invert/);
    await choose("#base-map", "tianditu-img");
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#species-map .leaflet-tile-pane")).filter'), "none");
    await choose("#base-map", priorMap);
    if (priorTheme !== "dark") await click("#theme-toggle");
    console.log("ok   map controls follow both themes and the dark filter excludes imagery and RAI");
    await click("#mode-time");
    const badRows = Array.from({ length: 501 }, (_, i) => `A/file${i}.jpg,A,,Fox`);
    const large = ["path,deployment,datetime,species", "A/valid.jpg,A,2025-01-01,Fox", ...badRows].join("\n");
    for (const mode of ["time", "review"]) {
        await click("#mode-" + mode);
        if (mode === "review") await until('document.querySelector("#review-summary")?.textContent.includes("502")');
        await evaluate(`(async () => {
            const model = ${mode === "time" ? '(await import("./pkg/serval_charton_web.js")).WasmExplorer' : '(await import("./pkg-review/caracal_review.js")).ReviewSession'};
            const preview = model.prototype.issue_preview_json;
            window.previewReads = 0;
            model.prototype.issue_preview_json = function () {
                window.previewReads++;
                return preview.call(this);
            };
        })()`);
        await upload(large, mode + "-large.csv");
        const details = 'document.querySelector("#table-quality")';
        await until('!' + details + '.hidden && ' + details + '.querySelector("summary").textContent.includes("501 missing time") && !' + details + '.open');
        assert.equal(await evaluate('window.previewReads'), 0);
        assert.equal(await evaluate(details + '.querySelectorAll("li").length'), 0);
        await evaluate(details + ".open = true");
        await until(details + '.querySelectorAll("li").length === 200');
        assert.equal(await evaluate('window.previewReads'), 1);
        assert.match(await evaluate(details + '.querySelector("li:last-child").textContent'), /file199.jpg/);
        assert.match(await evaluate(details + '.querySelector("p").textContent'), /301/);
        console.log("ok   " + mode + " large table keeps details lazy and caps the preview at 200 rows");
    }
    assert.deepEqual(exceptions, []);
} finally {
    ws.close();
    await fetch(browser + "/json/close/" + tab.id);
}
