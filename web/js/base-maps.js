// Base maps for the RAI map. 天地图 (Tianditu) is the official map, with the
// approved boundaries, and reaches readers in mainland China: as a road map,
// as satellite imagery (which also covers the far west, where AMap's has
// none) and as shaded terrain. 高德 (AMap) reaches them too. OpenStreetMap is
// for everyone else; from mainland China it times out. Tianditu and OSM tiles are in
// WGS-84, as the table's coordinates are. AMap's are in GCJ-02, the shifted
// system Chinese maps use, so what is drawn on it is shifted to match.

// A browser key: it is sent with every tile request anyway, and Tianditu's
// console limits it to this site's domains.
const TIANDITU_KEY = "0b5f96aca98470c4163961af4a214252";

const tiandituUrl = (layer) =>
    `https://t{s}.tianditu.gov.cn/${layer}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}` +
    `&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=${TIANDITU_KEY}`;

// A Tianditu map and its Chinese labels, as two layers. `maxNativeZoom`:
// the last zoom with tiles of its own; beyond it Leaflet enlarges them.
const tianditu = (map, labels, maxNativeZoom = 18) =>
    L.layerGroup([
        L.tileLayer(tiandituUrl(map), {
            subdomains: "01234567",
            maxZoom: 18,
            maxNativeZoom,
            attribution: '© <a href="https://www.tianditu.gov.cn/">天地图</a>',
        }),
        L.tileLayer(tiandituUrl(labels), { subdomains: "01234567", maxZoom: 18 }),
    ]);

export const BASE_MAPS = [
    { id: "tianditu", name: "天地图 Tianditu", gcj02: false, layer: () => tianditu("vec", "cva") },
    { id: "tianditu-img", style: "imagery", name: "天地图影像 Tianditu imagery", gcj02: false, layer: () => tianditu("img", "cia") },
    // Its shading has detail to zoom 13; 14 is 13 enlarged, 15 on is blank.
    { id: "tianditu-ter", style: "terrain", name: "天地图地形 Tianditu terrain", gcj02: false, layer: () => tianditu("ter", "cta", 13) },
    {
        id: "amap",
        name: "高德 AMap",
        gcj02: true,
        layer: () =>
            L.tileLayer("https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}", {
                subdomains: "1234",
                maxZoom: 18,
                attribution: '© <a href="https://www.amap.com/">高德地图</a>',
            }),
    },
    {
        id: "osm",
        name: "OpenStreetMap",
        gcj02: false,
        // OpenStreetMap's own tiles: no key (CARTO's now want one); light use
        // with the attribution is within its tile policy.
        layer: () =>
            L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
                maxZoom: 19,
                attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
            }),
    },
];

/// Call `onRefused` once if a base map's first tiles all fail before any
/// loads: its server is unreachable from here, or refuses this address (a
/// Tianditu key answers only the domains it was registered for).
export function whenRefused(layer, onRefused, failures = 4) {
    const tiles = layer instanceof L.TileLayer ? [layer] : layer.getLayers();
    let loaded = 0;
    let failed = 0;
    let told = false;
    for (const tile of tiles) {
        tile.on("tileload", () => loaded++);
        tile.on("tileerror", () => {
            if (++failed >= failures && !loaded && !told) {
                told = true;
                onRefused();
            }
        });
    }
}

const STORAGE_KEY = "caracal.baseMap";

/// The base map last chosen in this browser, else Tianditu for a reader of
/// the Chinese page and OpenStreetMap for others.
export function preferredBaseMap(lang) {
    let saved = null;
    try {
        saved = localStorage.getItem(STORAGE_KEY);
    } catch {
        /* storage may be off */
    }
    if (BASE_MAPS.some((b) => b.id === saved)) return saved;
    return lang === "zh" ? "tianditu" : "osm";
}

export function rememberBaseMap(id) {
    try {
        localStorage.setItem(STORAGE_KEY, id);
    } catch {
        /* storage may be off */
    }
}

/// A WGS-84 point as the base map `id` places it: shifted to GCJ-02 on AMap.
export function onBaseMap(id, lat, lon) {
    return BASE_MAPS.find((b) => b.id === id)?.gcj02 ? wgs84ToGcj02(lat, lon) : [lat, lon];
}

// WGS-84 to GCJ-02, the published approximation every open implementation
// uses (Krasovsky 1940 ellipsoid); within a few metres of the official one.
// Outside China's rough bounding box there is no shift.
const A = 6378245.0;
const EE = 0.00669342162296594323;

export function wgs84ToGcj02(lat, lon) {
    if (lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271) return [lat, lon];
    let dLat = shiftLat(lon - 105.0, lat - 35.0);
    let dLon = shiftLon(lon - 105.0, lat - 35.0);
    const radLat = (lat / 180.0) * Math.PI;
    let magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * Math.PI);
    dLon = (dLon * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * Math.PI);
    return [lat + dLat, lon + dLon];
}

function shiftLat(x, y) {
    let r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    r += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
    r += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
    return r;
}

function shiftLon(x, y) {
    let r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
    r += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
    r += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
    return r;
}
