/*
 * nws-alert-map-card: active NWS alerts drawn on a map, for Home Assistant.
 * Hover lists every alert under the pointer; click or tap anywhere for their full text and the forecast.
 * A long press or right-click opens the same pop-up with the forecast already open.
 * Data comes straight from api.weather.gov, so no integration is required.
 *
 * type: custom:nws-alert-map-card
 * area: OK,KS,TX      # optional: states to show alerts for. Omit for the state the home point is in.
 * latitude: 35.22     # optional: defaults to the Home Assistant location
 * longitude: -97.44   # optional
 * zoom: 7             # optional: initial zoom (not used with fit: true)
 * fit: true           # optional: true zooms out to fit all alerts instead of staying centered on home
 * basemap: gray       # optional: color (default), gray or dark. Alert colors are not affected.
 * height: 450        # optional: map height in pixels, or "full" to fill the page (use a Panel view)
 * refresh: 120        # optional, seconds (minimum 30)
 * stations: true      # optional: weather station pins once zoomed in; click one for current conditions
 * marine: false       # optional: true adds alerts for the waters off your states
 * warnings: true      # optional: false hides that class; likewise watches, advisories and statements
 */
const VERSION = "2027.1.2.40"; // shown in the status line, to tell which file the browser loaded
/* @leaflet */

const EVENT_COLORS = {
  "Tornado Warning": "#ff0000",
  "Tornado Watch": "#ffff00",
  "Severe Thunderstorm Warning": "#ffa500",
  "Severe Thunderstorm Watch": "#db7093",
  "Flash Flood Warning": "#8b0000",
  "Flood Warning": "#00ff00",
  "Flood Watch": "#2e8b57",
  "Flood Advisory": "#00ff7f",
  "Winter Storm Warning": "#ff69b4",
  "Winter Storm Watch": "#4682b4",
  "Winter Weather Advisory": "#7b68ee",
  "Blizzard Warning": "#ff4500",
  "Ice Storm Warning": "#8b008b",
  "Wind Advisory": "#d2b48c",
  "High Wind Warning": "#daa520",
  "Dense Fog Advisory": "#708090",
  "Red Flag Warning": "#ff1493",
  "Heat Advisory": "#ff7f50",
  "Avalanche Warning": "#1e90ff",
  "Avalanche Watch": "#f4a460",
  "Avalanche Advisory": "#cd853f",
  "Hydrologic Outlook": "#90ee90",
  // Public safety, not weather: NWS relays these without a map color or a severity. All are amber.
  "Child Abduction Emergency": "#ffbf00",
  "Blue Alert": "#ffbf00",
  // Marine
  "Hurricane Force Wind Warning": "#cd5c5c", "Hurricane Force Wind Watch": "#9932cc",
  "Special Marine Warning": "#ffa500", "Storm Warning": "#9400d3", "Storm Watch": "#ffe4b5",
  "Gale Warning": "#dda0dd", "Gale Watch": "#ffc0cb",
  "Small Craft Advisory": "#d8bfd8", "Brisk Wind Advisory": "#d8bfd8",
  "Hazardous Seas Warning": "#d8bfd8", "Hazardous Seas Watch": "#483d8b",
  "Heavy Freezing Spray Warning": "#00bfff", "Heavy Freezing Spray Watch": "#bc8f8f",
  "Freezing Spray Advisory": "#00bfff", "Low Water Advisory": "#a52a2a",
  "Marine Weather Statement": "#ffdab9",
  // Coasts and lakeshores
  "Coastal Flood Warning": "#228b22", "Coastal Flood Watch": "#66cdaa",
  "Coastal Flood Advisory": "#7cfc00", "Coastal Flood Statement": "#6b8e23",
  "Lakeshore Flood Warning": "#228b22", "Lakeshore Flood Watch": "#66cdaa",
  "Lakeshore Flood Advisory": "#7cfc00", "Lakeshore Flood Statement": "#6b8e23",
  "High Surf Warning": "#228b22", "High Surf Advisory": "#ba55d3",
  "Rip Current Statement": "#40e0d0", "Beach Hazards Statement": "#40e0d0",
};
// The NWS marine colors are pale and sink into a light sea: there, a darker edge and more fill.
const AT_SEA = /^(Small Craft|Brisk Wind|Hazardous Seas|Gale|Storm W|Hurricane Force|Heavy Freezing Spray|Freezing Spray|Low Water|Special Marine|Marine Weather)/;
const darker = (hex) => `#${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.55).toString(16).padStart(2, "0")).join("")}`;

const CLASSES = [["warnings", "Warnings"], ["watches", "Watches"], ["advisories", "Advisories"], ["statements", "Statements and other"]];
const classOf = (event) => (/Warning$/.test(event) ? "warnings" : /Watch$/.test(event) ? "watches" : /Advisory$/.test(event) ? "advisories" : "statements");

// The NWS marine areas off each state, as the alert query names them.
const MARINE_AREAS = {
  AK: "PK", AL: "GM", CA: "PZ", CT: "AN", DC: "AN", DE: "AN", FL: "AM,GM", GA: "AM", GU: "PM", HI: "PH", IL: "LM", IN: "LM",
  LA: "GM", MA: "AN", MD: "AN", ME: "AN", MI: "LS,LM,LH,LE,LC", MN: "LS", MP: "PM", MS: "GM", NC: "AM,AN", NH: "AN", NJ: "AN",
  NY: "AN,LE,LO,SL", OH: "LE", OR: "PZ", PA: "LE,AN", PR: "AM", RI: "AN", SC: "AM", TX: "GM", VA: "AN", VI: "AM", WA: "PZ",
  WI: "LS,LM", AS: "PS",
};

// Station pins: airport-style IDs only, as the directory also lists thousands of road-side sensors.
const AIRPORT = /^(K[A-Z0-9]{3}|P[AFGHJKMOPTW][A-Z]{2}|TJ[A-Z]{2}|TI[A-Z]{2}|NSTU)$/;
const PIN_ZOOM = 8;
const STATION_KEY = "nws-alert-map-stations";
const STATION_KEEP_MS = 30 * 86400000; // stations rarely change, and the directory takes many requests
// One state at a time, and never ahead of a forecast: a big state takes twenty requests, and several
// states at once can hold up what someone is waiting for.
const stationLists = new Map(); // state -> promise of [id, name, lat, lon]
let stationQueue = Promise.resolve();
let asking = 0; // forecast and report lookups in flight
const whenQuiet = () => new Promise((resolve) => {
  const check = () => (asking ? setTimeout(check, 250) : resolve());
  check();
});
function keptStations(state) {
  try {
    const kept = JSON.parse(localStorage.getItem(`${STATION_KEY} ${state}`));
    if (kept && Date.now() - kept.at < STATION_KEEP_MS) return kept.list;
  } catch {
    /* storage blocked */
  }
  return null;
}
async function readStations(state) {
  const list = [];
  let url = `https://api.weather.gov/stations?state=${state}&limit=500`;
  for (let page = 0; url && page < 60; page++) {
    await whenQuiet();
    const body = await getJson(url);
    if (!body.features?.length) break; // NWS keeps offering a next page after the last one
    for (const f of body.features) {
      const id = f.properties.stationIdentifier;
      if (!AIRPORT.test(id) || !f.geometry) continue;
      const [lon, lat] = f.geometry.coordinates;
      list.push([id, f.properties.name || id, +lat.toFixed(3), +lon.toFixed(3)]);
    }
    url = body.pagination?.next;
  }
  try {
    localStorage.setItem(`${STATION_KEY} ${state}`, JSON.stringify({ at: Date.now(), list }));
  } catch {
    /* fetched again next time */
  }
  return list;
}
function stationsOf(state) {
  if (!stationLists.has(state)) {
    const kept = keptStations(state);
    const request = kept ? Promise.resolve(kept) : stationQueue.then(() => readStations(state));
    if (!kept) stationQueue = request.catch(() => {});
    request.catch(() => stationLists.delete(state));
    stationLists.set(state, request);
  }
  return stationLists.get(state);
}

const SEVERITY_COLORS = { Extreme: "#d50000", Severe: "#ff6d00", Moderate: "#ffc400", Minor: "#2979ff", Unknown: "#757575" };
const RANK = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1, Unknown: 0 };
// NWS gives avalanche alerts no severity. A Warning is urgent, so it goes just above the severe ones.
// Public safety alerts have none either: list them above watches, below severe warnings.
const OUTLINED = new Set(["Child Abduction Emergency", "Blue Alert"]); // one outlined area, without zone lines
const rankOf = (p) => (p.event === "Avalanche Warning" ? 3.5 : OUTLINED.has(p.event) ? 2.5 : RANK[p.severity] || 0);
// Pop-ups and hover lists run worst first: severity, then warning, watch, advisory. (Drawing order differs.)
const kindOf = (event) => (/Warning$/.test(event) ? 3 : /Watch$/.test(event) ? 2 : /Advisory$/.test(event) ? 1 : 0);
// Filters for the background tiles only; alert shapes are drawn on a separate layer.
const BASEMAPS = { color: "none", gray: "grayscale(1)", dark: "grayscale(1) invert(1) brightness(0.85)" };

// A pulsing halo marks a warning that is news: issued, extended or enlarged in the last half hour, and not
// yet opened in this browser.
const FRESH_MS = 30 * 60000;
const PULSE_MS = 60000; // counted from when it can be seen, then it holds steady
const SEEABLE_PX = 40; // smaller than this on screen is a speck: keep pulsing
const SEEN_KEY = "nws-alert-map-seen";
const VIEW_KEY = "nws-alert-map-view";
const HOME_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" style="vertical-align:middle" aria-hidden="true"><path d="M12 3 2 12h3v8h5v-6h4v6h5v-8h3z"/></svg>`;
function readSeen() {
  try {
    const list = JSON.parse(localStorage.getItem(SEEN_KEY));
    return Array.isArray(list) ? list : [];
  } catch {
    return []; // storage blocked
  }
}
// UPG is left out: it marks the alert being replaced, and its replacement arrives as NEW.
const isNews = (p) => (p.parameters?.VTEC || []).some((v) => /^\/.\.(NEW|EXT|EXA|EXB)\./.test(v));

const CLICK_WAIT_MS = 300; // raise this for slower double-clickers
const PINCH_QUIET_MS = 700; // a pinch often leaves one finger to land or lift on its own, which looks like a tap
const BOX_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:middle" aria-hidden="true"><path d="M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5"/><path d="M12 8v8M8 12h8"/></svg>`;
const zoneCache = new Map(); // zone URL -> promise of geometry

const colorFor = (p) => EVENT_COLORS[p.event] || SEVERITY_COLORS[p.severity] || "#757575";
// Drawn lighter: NWS spring green is close to the Flood Warning lime, and the warning should stand out.
const QUIET = new Set(["Flood Advisory"]);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// The clock where the alert is (NWS stamps each time with its UTC offset), plus the viewer's when it differs.
// A line may break between the two clocks, never inside one.
const together = (text) => text.replace(/ /g, "\u00a0");

function when(s) {
  if (!s) return "unknown";
  const at = new Date(s);
  const clock = { hour: "numeric", minute: "2-digit" };
  const mine = at.toLocaleString([], { weekday: "short", ...clock });
  const m = /([+-])(\d\d):(\d\d)$/.exec(s);
  const offset = m ? (m[1] === "-" ? -1 : 1) * (m[2] * 60 + Number(m[3])) : 0;
  // No US area is on UTC, so a zero offset says nothing about local time.
  if (!offset || offset === -at.getTimezoneOffset()) return together(mine);
  const there = new Date(at.getTime() + offset * 60000);
  const theirs = there.toLocaleString([], { weekday: "short", ...clock, timeZone: "UTC" });
  return `${together(theirs)} ${together(`(${there.getUTCDay() === at.getDay() ? at.toLocaleTimeString([], clock) : mine} your time)`)}`;
}

// Name the start only when it is still ahead, so tomorrow's watch doesn't read as in effect now.
function span(p) {
  const start = p.onset || p.effective;
  const from = Date.parse(start) > Date.now() ? `from ${when(start)} ` : "";
  return `${from}until ${when(p.ends || p.expires)}`;
}

// Every polygon of a shape, whether it is one outline or a collection of zones.
const polygonsOf = (g) =>
  g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : (g.geometries ?? []).flatMap(polygonsOf);

// The outline of several zones taken together, as closed rings. NWS zone shapes share their border
// points exactly: an edge that two zones share is inside the area, an edge used once is on the outline.
function dissolve(polygons) {
  const edges = new Map(); // "a|b" -> [a, b], for edges seen an odd number of times
  for (const rings of polygons) {
    for (const ring of rings) {
      let last;
      for (const [x, y] of ring) {
        const point = `${x.toFixed(4)},${y.toFixed(4)}`;
        if (last && last !== point) {
          const id = last < point ? `${last}|${point}` : `${point}|${last}`;
          if (!edges.delete(id)) edges.set(id, [last, point]);
        }
        last = point;
      }
    }
  }
  const links = new Map(); // point -> ids of the edges that touch it
  for (const [id, ends] of edges) {
    for (const end of ends) {
      if (!links.has(end)) links.set(end, []);
      links.get(end).push(id);
    }
  }
  const outline = [];
  for (const [first, [a, b]] of edges) {
    edges.delete(first);
    const line = [a, b];
    for (let at = b; ; line.push(at)) {
      const id = links.get(at).find((i) => edges.has(i));
      if (!id) break;
      const [p, q] = edges.get(id);
      edges.delete(id);
      at = p === at ? q : p;
    }
    const ring = line.map((point) => point.split(",").map(Number));
    let area = 0;
    let length = 0;
    for (let i = 1; i < ring.length; i++) {
      area += ring[i - 1][0] * ring[i][1] - ring[i][0] * ring[i - 1][1];
      length += Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]);
    }
    // Narrower than about 50 m is a crack where two shapes do not quite match, not an island.
    if (length && Math.abs(area) / length >= 0.0005) outline.push(ring);
  }
  return outline;
}

// Merging a large area takes a moment, and alerts refresh every couple of minutes: do each one once.
const outlines = new Map(); // zones merged -> their outline
function outlineOf(a) {
  if (!a.fromZones) return polygonsOf(a.geometry).flat();
  const key = `${a.geometry.geometries.length} ${a.p.affectedZones.join(" ")}`;
  if (!outlines.has(key)) outlines.set(key, dissolve(polygonsOf(a.geometry)));
  return outlines.get(key);
}

const SPECK_PX = 14; // a ring smaller than this on screen is left out, unless the whole area is that small
const DASH_PX = 60; // smaller than this: a plain band, as the dash-dot pattern would be clutter

// A halo glows outside its alert's area only: stroke every outline, then rub out the inside, which
// also removes the lines between zones.
function haloRenderer(L, pane) {
  const renderer = L.canvas({ pane });
  renderer._fillStroke = (ctx, layer) => {
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineWidth = 12; // wider and softer than the outline, in the alert's own color
    ctx.strokeStyle = ctx.shadowColor = layer.options.haloColor;
    ctx.shadowBlur = L.Browser.retina ? 20 : 10;
    ctx.stroke();
    ctx.shadowColor = "transparent";
    // A thin dark edge round the colored band, so that pale colors such as lime still stand out.
    ctx.lineWidth = 14;
    ctx.strokeStyle = "rgba(0,0,0,.75)";
    ctx.stroke();
    ctx.lineWidth = 12;
    ctx.strokeStyle = layer.options.haloColor;
    ctx.stroke();
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = "#000";
    ctx.fill("nonzero");
    ctx.restore();
  };
  return renderer;
}

// NWS repeats a name when zones share it, such as the California and Nevada halves of the Tahoe
// area. Show it once, naming the states if the copies are in different ones. The codes are listed
// in the same order as the names.
function areaNames(p) {
  const names = String(p.areaDesc ?? "").split("; ");
  const codes = p.geocode?.UGC ?? [];
  const states = new Map(); // name -> the states of its copies
  names.forEach((name, i) => {
    if (!states.has(name)) states.set(name, new Set());
    if (codes.length === names.length) states.get(name).add(codes[i].slice(0, 2));
  });
  return [...states].map(([name, s]) => (s.size > 1 ? `${name} (${[...s].sort().join(", ")})` : name)).join("; ");
}

// NWS hard-wraps its text. Keep blank lines and bullets, join everything else.
const unwrap = (s) => String(s ?? "").replace(/(?<!\n)\n(?![\n*.-])/g, " ");

// The "active" feed still carries notices that an alert was cancelled or replaced (e.g. a watch
// upgraded to a warning). Hide one only if it is marked past AND every VTEC action is CAN or UPG.
function isDead(p) {
  const vtec = p.parameters?.VTEC || [];
  return p.urgency === "Past" && vtec.length > 0 && vtec.every((v) => /^\/.\.(CAN|UPG)\./.test(v));
}

async function getJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/geo+json" } });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

function zoneGeometry(url) {
  if (!zoneCache.has(url)) {
    const request = getJson(url).then((z) => z.geometry);
    request.catch(() => zoneCache.delete(url)); // retry on the next refresh
    zoneCache.set(url, request);
  }
  return zoneCache.get(url);
}

// Scroll a tall pop-up so what was just opened is in view: all of it if it fits, otherwise from its top.
function reveal(content, block) {
  const scroller = content.parentNode;
  if (!scroller) return;
  content.style.paddingBottom = "";
  const view = scroller.getBoundingClientRect();
  const box = block.getBoundingClientRect();
  const above = box.top - view.top;
  const below = box.bottom - view.bottom;
  if (above < 0) scroller.scrollTop += above;
  else if (below > 1) { // a fraction of a pixel is rounding, not overflow
    const over = above - Math.min(below, above); // what would still show above the block
    // A sliver of the line before looks like a stray mark: leave room at the end to scroll it right off.
    if (over > 0 && over < 40) content.style.paddingBottom = `${over}px`;
    scroller.scrollTop += over < 40 ? above : below;
  }
}

// Forecast icons: Material Design Icons 7.4.47 by Pictogrammers, Apache 2.0 (https://pictogrammers.com/docs/general/license/)
const WX_PATHS = {
  sunny: "M12,7A5,5 0 0,1 17,12A5,5 0 0,1 12,17A5,5 0 0,1 7,12A5,5 0 0,1 12,7M12,9A3,3 0 0,0 9,12A3,3 0 0,0 12,15A3,3 0 0,0 15,12A3,3 0 0,0 12,9M12,2L14.39,5.42C13.65,5.15 12.84,5 12,5C11.16,5 10.35,5.15 9.61,5.42L12,2M3.34,7L7.5,6.65C6.9,7.16 6.36,7.78 5.94,8.5C5.5,9.24 5.25,10 5.11,10.79L3.34,7M3.36,17L5.12,13.23C5.26,14 5.53,14.78 5.95,15.5C6.37,16.24 6.91,16.86 7.5,17.37L3.36,17M20.65,7L18.88,10.79C18.74,10 18.47,9.23 18.05,8.5C17.63,7.78 17.1,7.15 16.5,6.64L20.65,7M20.64,17L16.5,17.36C17.09,16.85 17.62,16.22 18.04,15.5C18.46,14.77 18.73,14 18.87,13.21L20.64,17M12,22L9.59,18.56C10.33,18.83 11.14,19 12,19C12.82,19 13.63,18.83 14.37,18.56L12,22Z",
  night: "M17.75,4.09L15.22,6.03L16.13,9.09L13.5,7.28L10.87,9.09L11.78,6.03L9.25,4.09L12.44,4L13.5,1L14.56,4L17.75,4.09M21.25,11L19.61,12.25L20.2,14.23L18.5,13.06L16.8,14.23L17.39,12.25L15.75,11L17.81,10.95L18.5,9L19.19,10.95L21.25,11M18.97,15.95C19.8,15.87 20.69,17.05 20.16,17.8C19.84,18.25 19.5,18.67 19.08,19.07C15.17,23 8.84,23 4.94,19.07C1.03,15.17 1.03,8.83 4.94,4.93C5.34,4.53 5.76,4.17 6.21,3.85C6.96,3.32 8.14,4.21 8.06,5.04C7.79,7.9 8.75,10.87 10.95,13.06C13.14,15.26 16.1,16.22 18.97,15.95M17.33,17.97C14.5,17.81 11.7,16.64 9.53,14.5C7.36,12.31 6.2,9.5 6.04,6.68C3.23,9.82 3.34,14.64 6.35,17.66C9.37,20.67 14.19,20.78 17.33,17.97Z",
  partly: "M12.74,5.47C15.1,6.5 16.35,9.03 15.92,11.46C17.19,12.56 18,14.19 18,16V16.17C18.31,16.06 18.65,16 19,16A3,3 0 0,1 22,19A3,3 0 0,1 19,22H6A4,4 0 0,1 2,18A4,4 0 0,1 6,14H6.27C5,12.45 4.6,10.24 5.5,8.26C6.72,5.5 9.97,4.24 12.74,5.47M11.93,7.3C10.16,6.5 8.09,7.31 7.31,9.07C6.85,10.09 6.93,11.22 7.41,12.13C8.5,10.83 10.16,10 12,10C12.7,10 13.38,10.12 14,10.34C13.94,9.06 13.18,7.86 11.93,7.3M13.55,3.64C13,3.4 12.45,3.23 11.88,3.12L14.37,1.82L15.27,4.71C14.76,4.29 14.19,3.93 13.55,3.64M6.09,4.44C5.6,4.79 5.17,5.19 4.8,5.63L4.91,2.82L7.87,3.5C7.25,3.71 6.65,4.03 6.09,4.44M18,9.71C17.91,9.12 17.78,8.55 17.59,8L19.97,9.5L17.92,11.73C18.03,11.08 18.05,10.4 18,9.71M3.04,11.3C3.11,11.9 3.24,12.47 3.43,13L1.06,11.5L3.1,9.28C3,9.93 2.97,10.61 3.04,11.3M19,18H16V16A4,4 0 0,0 12,12A4,4 0 0,0 8,16H6A2,2 0 0,0 4,18A2,2 0 0,0 6,20H19A1,1 0 0,0 20,19A1,1 0 0,0 19,18Z",
  partlyNight: "M22,10.28C21.74,10.3 21.5,10.31 21.26,10.31C19.32,10.31 17.39,9.57 15.91,8.09C14.25,6.44 13.5,4.19 13.72,2C13.77,1.53 13.22,1 12.71,1C12.57,1 12.44,1.04 12.32,1.12C12,1.36 11.66,1.64 11.36,1.94C9.05,4.24 8.55,7.66 9.84,10.46C8.31,11.11 7.13,12.43 6.69,14.06L6,14A4,4 0 0,0 2,18A4,4 0 0,0 6,22H19A3,3 0 0,0 22,19A3,3 0 0,0 19,16C18.42,16 17.88,16.16 17.42,16.45L17.5,15.5C17.5,15.28 17.5,15.05 17.46,14.83C19.14,14.67 20.77,13.94 22.06,12.64C22.38,12.34 22.64,12 22.88,11.68C23.27,11.13 22.65,10.28 22.04,10.28M19,18A1,1 0 0,1 20,19A1,1 0 0,1 19,20H6A2,2 0 0,1 4,18A2,2 0 0,1 6,16H8.5V15.5C8.5,13.94 9.53,12.64 10.94,12.18C11.1,12.13 11.26,12.09 11.43,12.06C11.61,12.03 11.8,12 12,12C12.23,12 12.45,12.03 12.66,12.07C12.73,12.08 12.8,12.1 12.87,12.13C13,12.16 13.15,12.2 13.28,12.25C13.36,12.28 13.44,12.32 13.5,12.36C13.63,12.41 13.74,12.47 13.84,12.54C13.92,12.59 14,12.64 14.07,12.7C14.17,12.77 14.25,12.84 14.34,12.92C14.41,13 14.5,13.05 14.55,13.12C14.63,13.2 14.69,13.29 14.76,13.37C14.82,13.45 14.89,13.53 14.94,13.62C15,13.71 15.04,13.8 15.09,13.9C15.14,14 15.2,14.08 15.24,14.18C15.41,14.59 15.5,15.03 15.5,15.5V18M16.83,12.86C15.9,11.16 14.08,10 12,10H11.87C11.41,9.19 11.14,8.26 11.14,7.29C11.14,6.31 11.39,5.37 11.86,4.55C12.21,6.41 13.12,8.14 14.5,9.5C15.86,10.88 17.58,11.79 19.45,12.14C18.66,12.6 17.76,12.84 16.83,12.86Z",
  cloudy: "M6,19A5,5 0 0,1 1,14A5,5 0 0,1 6,9C7,6.65 9.3,5 12,5C15.43,5 18.24,7.66 18.5,11.03L19,11A4,4 0 0,1 23,15A4,4 0 0,1 19,19H6M19,13H17V12A5,5 0 0,0 12,7C9.5,7 7.45,8.82 7.06,11.19C6.73,11.07 6.37,11 6,11A3,3 0 0,0 3,14A3,3 0 0,0 6,17H19A2,2 0 0,0 21,15A2,2 0 0,0 19,13Z",
  fog: "M3,15H13A1,1 0 0,1 14,16A1,1 0 0,1 13,17H3A1,1 0 0,1 2,16A1,1 0 0,1 3,15M16,15H21A1,1 0 0,1 22,16A1,1 0 0,1 21,17H16A1,1 0 0,1 15,16A1,1 0 0,1 16,15M1,12A5,5 0 0,1 6,7C7,4.65 9.3,3 12,3C15.43,3 18.24,5.66 18.5,9.03L19,9C21.19,9 22.97,10.76 23,13H21A2,2 0 0,0 19,11H17V10A5,5 0 0,0 12,5C9.5,5 7.45,6.82 7.06,9.19C6.73,9.07 6.37,9 6,9A3,3 0 0,0 3,12C3,12.35 3.06,12.69 3.17,13H1.1L1,12M3,19H5A1,1 0 0,1 6,20A1,1 0 0,1 5,21H3A1,1 0 0,1 2,20A1,1 0 0,1 3,19M8,19H21A1,1 0 0,1 22,20A1,1 0 0,1 21,21H8A1,1 0 0,1 7,20A1,1 0 0,1 8,19Z",
  windy: "M4,10A1,1 0 0,1 3,9A1,1 0 0,1 4,8H12A2,2 0 0,0 14,6A2,2 0 0,0 12,4C11.45,4 10.95,4.22 10.59,4.59C10.2,5 9.56,5 9.17,4.59C8.78,4.2 8.78,3.56 9.17,3.17C9.9,2.45 10.9,2 12,2A4,4 0 0,1 16,6A4,4 0 0,1 12,10H4M19,12A1,1 0 0,0 20,11A1,1 0 0,0 19,10C18.72,10 18.47,10.11 18.29,10.29C17.9,10.68 17.27,10.68 16.88,10.29C16.5,9.9 16.5,9.27 16.88,8.88C17.42,8.34 18.17,8 19,8A3,3 0 0,1 22,11A3,3 0 0,1 19,14H5A1,1 0 0,1 4,13A1,1 0 0,1 5,12H19M18,18H4A1,1 0 0,1 3,17A1,1 0 0,1 4,16H18A3,3 0 0,1 21,19A3,3 0 0,1 18,22C17.17,22 16.42,21.66 15.88,21.12C15.5,20.73 15.5,20.1 15.88,19.71C16.27,19.32 16.9,19.32 17.29,19.71C17.47,19.89 17.72,20 18,20A1,1 0 0,0 19,19A1,1 0 0,0 18,18Z",
  rain: "M6,14.03A1,1 0 0,1 7,15.03C7,15.58 6.55,16.03 6,16.03C3.24,16.03 1,13.79 1,11.03C1,8.27 3.24,6.03 6,6.03C7,3.68 9.3,2.03 12,2.03C15.43,2.03 18.24,4.69 18.5,8.06L19,8.03A4,4 0 0,1 23,12.03C23,14.23 21.21,16.03 19,16.03H18C17.45,16.03 17,15.58 17,15.03C17,14.47 17.45,14.03 18,14.03H19A2,2 0 0,0 21,12.03A2,2 0 0,0 19,10.03H17V9.03C17,6.27 14.76,4.03 12,4.03C9.5,4.03 7.45,5.84 7.06,8.21C6.73,8.09 6.37,8.03 6,8.03A3,3 0 0,0 3,11.03A3,3 0 0,0 6,14.03M12,14.15C12.18,14.39 12.37,14.66 12.56,14.94C13,15.56 14,17.03 14,18C14,19.11 13.1,20 12,20A2,2 0 0,1 10,18C10,17.03 11,15.56 11.44,14.94C11.63,14.66 11.82,14.4 12,14.15M12,11.03L11.5,11.59C11.5,11.59 10.65,12.55 9.79,13.81C8.93,15.06 8,16.56 8,18A4,4 0 0,0 12,22A4,4 0 0,0 16,18C16,16.56 15.07,15.06 14.21,13.81C13.35,12.55 12.5,11.59 12.5,11.59",
  snow: "M6,14A1,1 0 0,1 7,15A1,1 0 0,1 6,16A5,5 0 0,1 1,11A5,5 0 0,1 6,6C7,3.65 9.3,2 12,2C15.43,2 18.24,4.66 18.5,8.03L19,8A4,4 0 0,1 23,12A4,4 0 0,1 19,16H18A1,1 0 0,1 17,15A1,1 0 0,1 18,14H19A2,2 0 0,0 21,12A2,2 0 0,0 19,10H17V9A5,5 0 0,0 12,4C9.5,4 7.45,5.82 7.06,8.19C6.73,8.07 6.37,8 6,8A3,3 0 0,0 3,11A3,3 0 0,0 6,14M7.88,18.07L10.07,17.5L8.46,15.88C8.07,15.5 8.07,14.86 8.46,14.46C8.85,14.07 9.5,14.07 9.88,14.46L11.5,16.07L12.07,13.88C12.21,13.34 12.76,13.03 13.29,13.17C13.83,13.31 14.14,13.86 14,14.4L13.41,16.59L15.6,16C16.14,15.86 16.69,16.17 16.83,16.71C16.97,17.24 16.66,17.79 16.12,17.93L13.93,18.5L15.54,20.12C15.93,20.5 15.93,21.15 15.54,21.54C15.15,21.93 14.5,21.93 14.12,21.54L12.5,19.93L11.93,22.12C11.79,22.66 11.24,22.97 10.71,22.83C10.17,22.69 9.86,22.14 10,21.6L10.59,19.41L8.4,20C7.86,20.14 7.31,19.83 7.17,19.29C7.03,18.76 7.34,18.21 7.88,18.07Z",
  mix: "M18.5,18.67C18.5,19.96 17.5,21 16.25,21C15,21 14,19.96 14,18.67C14,17.12 16.25,14.5 16.25,14.5C16.25,14.5 18.5,17.12 18.5,18.67M4,17.36C3.86,16.82 4.18,16.25 4.73,16.11L7,15.5L5.33,13.86C4.93,13.46 4.93,12.81 5.33,12.4C5.73,12 6.4,12 6.79,12.4L8.45,14.05L9.04,11.8C9.18,11.24 9.75,10.92 10.29,11.07C10.85,11.21 11.17,11.78 11,12.33L10.42,14.58L12.67,14C13.22,13.83 13.79,14.15 13.93,14.71C14.08,15.25 13.76,15.82 13.2,15.96L10.95,16.55L12.6,18.21C13,18.6 13,19.27 12.6,19.67C12.2,20.07 11.54,20.07 11.15,19.67L9.5,18L8.89,20.27C8.75,20.83 8.18,21.14 7.64,21C7.08,20.86 6.77,20.29 6.91,19.74L7.5,17.5L5.26,18.09C4.71,18.23 4.14,17.92 4,17.36M1,11A5,5 0 0,1 6,6C7,3.65 9.3,2 12,2C15.43,2 18.24,4.66 18.5,8.03L19,8A4,4 0 0,1 23,12A4,4 0 0,1 19,16A1,1 0 0,1 18,15A1,1 0 0,1 19,14A2,2 0 0,0 21,12A2,2 0 0,0 19,10H17V9A5,5 0 0,0 12,4C9.5,4 7.45,5.82 7.06,8.19C6.73,8.07 6.37,8 6,8A3,3 0 0,0 3,11C3,11.85 3.35,12.61 3.91,13.16C4.27,13.55 4.26,14.16 3.88,14.54C3.5,14.93 2.85,14.93 2.47,14.54C1.56,13.63 1,12.38 1,11Z",
  storm: "M4.5,13.59C5,13.87 5.14,14.5 4.87,14.96C4.59,15.44 4,15.6 3.5,15.33V15.33C2,14.47 1,12.85 1,11A5,5 0 0,1 6,6C7,3.65 9.3,2 12,2C15.43,2 18.24,4.66 18.5,8.03L19,8A4,4 0 0,1 23,12A4,4 0 0,1 19,16A1,1 0 0,1 18,15A1,1 0 0,1 19,14A2,2 0 0,0 21,12A2,2 0 0,0 19,10H17V9A5,5 0 0,0 12,4C9.5,4 7.45,5.82 7.06,8.19C6.73,8.07 6.37,8 6,8A3,3 0 0,0 3,11C3,12.11 3.6,13.08 4.5,13.6V13.59M9.5,11H12.5L10.5,15H12.5L8.75,22L9.5,17H7L9.5,11M17.5,18.67C17.5,19.96 16.5,21 15.25,21C14,21 13,19.96 13,18.67C13,17.12 15.25,14.5 15.25,14.5C15.25,14.5 17.5,17.12 17.5,18.67Z",
  tornado: "M21,5H3A1,1 0 0,1 2,4A1,1 0 0,1 3,3H21A1,1 0 0,1 22,4A1,1 0 0,1 21,5M20,8A1,1 0 0,0 19,7H5A1,1 0 0,0 4,8A1,1 0 0,0 5,9H19A1,1 0 0,0 20,8M21,12A1,1 0 0,0 20,11H10A1,1 0 0,0 9,12A1,1 0 0,0 10,13H20A1,1 0 0,0 21,12M16,16A1,1 0 0,0 15,15H9A1,1 0 0,0 8,16A1,1 0 0,0 9,17H15A1,1 0 0,0 16,16M13,20A1,1 0 0,0 12,19H10A1,1 0 0,0 9,20A1,1 0 0,0 10,21H12A1,1 0 0,0 13,20Z",
  hurricane: "M15,6.79C16.86,7.86 18,9.85 18,12C18,22 6,22 6,22C7.25,21.06 8.38,19.95 9.34,18.71C9.38,18.66 9.41,18.61 9.44,18.55C9.69,18.06 9.5,17.46 9,17.21C7.14,16.14 6,14.15 6,12C6,2 18,2 18,2C16.75,2.94 15.62,4.05 14.66,5.29C14.62,5.34 14.59,5.39 14.56,5.45C14.31,5.94 14.5,6.54 15,6.79M12,14A2,2 0 0,0 14,12A2,2 0 0,0 12,10A2,2 0 0,0 10,12A2,2 0 0,0 12,14Z",
  frost: "M20.79,13.95L18.46,14.57L16.46,13.44V10.56L18.46,9.43L20.79,10.05L21.31,8.12L19.54,7.65L20,5.88L18.07,5.36L17.45,7.69L15.45,8.82L13,7.38V5.12L14.71,3.41L13.29,2L12,3.29L10.71,2L9.29,3.41L11,5.12V7.38L8.5,8.82L6.5,7.69L5.92,5.36L4,5.88L4.47,7.65L2.7,8.12L3.22,10.05L5.55,9.43L7.55,10.56V13.45L5.55,14.58L3.22,13.96L2.7,15.89L4.47,16.36L4,18.12L5.93,18.64L6.55,16.31L8.55,15.18L11,16.62V18.88L9.29,20.59L10.71,22L12,20.71L13.29,22L14.7,20.59L13,18.88V16.62L15.5,15.17L17.5,16.3L18.12,18.63L20,18.12L19.53,16.35L21.3,15.88L20.79,13.95M9.5,10.56L12,9.11L14.5,10.56V13.44L12,14.89L9.5,13.44V10.56Z",
};
// Tints, deep enough for the white pop-up. Where a cloud drops something, only what falls is colored.
// The number is which piece of that outline is the cloud.
const WX_CLOUD = "#7d88a6";
const WX_UNDER_CLOUD = { rain: 0, snow: 0, storm: 0, mix: 2 };
const WX_TINT = {
  sunny: "#e58e00", night: "#4a5aa8", cloudy: WX_CLOUD, fog: "#8a8f9e", frost: "#1c93c9", windy: "#17877a",
  rain: "#1673d1", snow: "#1c93c9", mix: "#1673d1", storm: "#d99000", tornado: WX_CLOUD, hurricane: "#17877a",
  partly: "radial-gradient(circle at 36% 34%, #e58e00 0 30%, #7d88a6 30%)",
  partlyNight: "radial-gradient(circle at 62% 30%, #4a5aa8 0 28%, #7d88a6 28%)",
};
// The NWS names its pictures in the address, such as land/night/tsra_hi,20/rain,40. Higher rank wins a split period.
function skyFrom(words, night) {
  if (/partly|mostly (sunny|cloudy)/i.test(words)) return night ? "partlyNight" : "partly";
  if (/cloudy|overcast/i.test(words)) return "cloudy";
  return night ? "night" : "sunny";
}
function wxName(period) {
  const [, time, rest] = /\/(day|night)\/([^?]+)/.exec(period.icon || "") || [];
  if (!rest) return null;
  const night = time === "night";
  const codes = rest.split("/").map((c) => c.split(",")[0]);
  const words = (period.shortForecast || "").split(" then ");
  let best = null;
  codes.forEach((code, i) => {
    const said = codes.length === words.length ? words[i] : period.shortForecast || "";
    let found =
      code === "tornado" ? [9, "tornado"] :
      /^(hurricane|tropical)/.test(code) ? [9, "hurricane"] :
      code.startsWith("tsra") ? [8, "storm"] :
      /fzra|sleet|rain_snow/.test(code) ? [7, "mix"] :
      /snow|blizzard/.test(code) ? [6, "snow"] :
      code.startsWith("rain") ? [5, "rain"] :
      code.startsWith("wind") ? [4, "windy"] :
      /fog|haze|smoke|dust/.test(code) ? [3, "fog"] :
      code === "cold" || code === "hot" ? [2, skyFrom(said, night)] : // names the temperature, not the sky
      code === "ovc" ? [2, "cloudy"] :
      code === "sct" || code === "bkn" ? [2, night ? "partlyNight" : "partly"] :
      code === "skc" || code === "few" ? [2, night ? "night" : "sunny"] : null;
    // The NWS shows frost with its fog picture; a snowflake says it better, and any sky picture outranks it.
    if (code === "fog" && /frost|freeze/i.test(said) && !/fog/i.test(said)) found = [1, "frost"];
    if (found && (!best || found[0] > best[0])) best = found;
  });
  return best && best[1];
}
// Lighter shades for the dark basemap's dark pop-ups.
const WX_CLOUD_DARK = "#c3cae4";
const WX_TINT_DARK = {
  sunny: "#ffc21a", night: "#ffe9a8", cloudy: WX_CLOUD_DARK, fog: "#a9b1cc", frost: "#9fe3ff", windy: "#8fe3d0",
  rain: "#4fb3ff", snow: "#9fe3ff", mix: "#4fb3ff", storm: "#ffd21a", tornado: WX_CLOUD_DARK, hurricane: "#8fe3d0",
  partly: "radial-gradient(circle at 36% 34%, #ffc21a 0 30%, #c3cae4 30%)",
  partlyNight: "radial-gradient(circle at 62% 30%, #ffe9a8 0 28%, #c3cae4 28%)",
};
function wxIcon(period, dark) {
  const name = wxName(period);
  if (!name) return "";
  const picture = (paths) => `url('data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${paths}</svg>`)}')`;
  const at = WX_UNDER_CLOUD[name];
  let style;
  if (at === undefined) {
    const url = picture(`<path d="${WX_PATHS[name]}"/>`);
    style = `background:${(dark ? WX_TINT_DARK : WX_TINT)[name]};-webkit-mask-image:${url};mask-image:${url}`;
  } else {
    // Two colors: draw the pieces themselves instead of cutting a mask out of one color.
    const parts = WX_PATHS[name].split(/(?=M)/);
    const [cloud] = parts.splice(at, 1);
    style = `background:${picture(`<path fill="${dark ? WX_CLOUD_DARK : WX_CLOUD}" d="${cloud}"/><path fill="${(dark ? WX_TINT_DARK : WX_TINT)[name]}" d="${parts.join("")}"/>`)} center / 32px no-repeat`;
  }
  return `<span class="wx" aria-hidden="true" style="${style}"></span>`; // the words beside it say the same
}
// NWS now and then sits on a request for many seconds and then fails it, while the same request sent
// again answers at once. So send a second one if the first is slow or breaks, and take whichever answers.
const SECOND_TRY_MS = 3000;
function askTwice(url) {
  return new Promise((resolve, reject) => {
    let sent = 0;
    let waiting = 0;
    let timer;
    const send = () => {
      clearTimeout(timer);
      sent++;
      waiting++;
      getJson(url).then((body) => {
        clearTimeout(timer);
        resolve(body);
      }, (err) => {
        waiting--;
        const broke = !err.status || err.status >= 500; // a 404 is an answer: asking again won't change it
        if (broke && sent < 2) return send();
        if (broke && waiting) return; // the other one may still come through
        clearTimeout(timer);
        reject(err);
      });
    };
    send();
    timer = setTimeout(send, SECOND_TRY_MS);
  });
}

// Forecast lookups, kept briefly so clicking around the same place doesn't ask NWS again.
const recent = new Map(); // URL -> { at, request }
function getProperties(url, keepMs) {
  const hit = recent.get(url);
  if (hit && Date.now() - hit.at < keepMs) return hit.request;
  const request = askTwice(url).then((body) => body.properties);
  asking++;
  const answered = () => asking--;
  request.then(answered, answered);
  request.catch(() => recent.delete(url));
  recent.set(url, { at: Date.now(), request });
  return request;
}

async function pool(items, size, task) {
  const queue = [...items];
  const worker = async () => {
    while (queue.length) await task(queue.shift());
  };
  await Promise.all(Array.from({ length: size }, worker));
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function contains(geometry, x, y) {
  if (!geometry) return false;
  const inPolygon = (rings) => inRing(x, y, rings[0]) && !rings.slice(1).some((hole) => inRing(x, y, hole));
  if (geometry.type === "Polygon") return inPolygon(geometry.coordinates);
  if (geometry.type === "MultiPolygon") return geometry.coordinates.some(inPolygon);
  if (geometry.type === "GeometryCollection") return geometry.geometries.some((g) => contains(g, x, y));
  return false;
}

// NWS gives no point forecast over water, but its raw grid data is there. These turn it into
// periods shaped like the land ones, so both look the same.
const WATER_ZONE = /^(AM|AN|GM|LC|LE|LH|LM|LO|LS|PH|PK|PM|PS|PZ|SL)Z/;
function gridPeriods(grid, timeZone, metric) {
  const hourly = {}; // hours since 1970 -> that hour's values
  for (const key of ["temperature", "windSpeed", "windDirection", "skyCover", "weather", "probabilityOfPrecipitation", "waveHeight"]) {
    for (const { validTime, value } of grid[key]?.values || []) {
      const [start, length] = validTime.split("/");
      const [, days, hours] = /P(?:(\d+)D)?(?:T(?:(\d+)H)?)?/.exec(length);
      const first = Math.floor(Date.parse(start) / 3600000);
      for (let h = 0; h < (Number(days) || 0) * 24 + (Number(hours) || 0); h++) (hourly[first + h] ??= {})[key] = value;
    }
  }
  const clock = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  const local = (h) => {
    const at = Object.fromEntries(clock.formatToParts(h * 3600000).map((x) => [x.type, x.value]));
    return { date: `${at.year}-${at.month}-${at.day}`, hour: Number(at.hour) };
  };
  const isNight = (hour) => hour < 6 || hour >= 18;
  const now = Math.floor(Date.now() / 3600000);
  const ahead = Array.from({ length: 168 }, (_, i) => now + i).filter((h) => hourly[h]?.temperature !== undefined);

  const RANKED = { thunderstorms: [9, "Thunderstorms", "tsra"], freezing_rain: [8, "Freezing Rain", "fzra"], sleet: [7, "Sleet", "sleet"],
    snow: [6, "Snow", "snow"], snow_showers: [6, "Snow Showers", "snow"], rain: [5, "Rain", "rain"], rain_showers: [5, "Rain Showers", "rain_showers"],
    drizzle: [4, "Drizzle", "rain"], fog: [3, "Fog", "fog"], haze: [2, "Haze", "haze"] };
  const COVER = ["patchy", "areas", "isolated", "slight_chance", "scattered", "chance", "numerous", "likely", "widespread", "occasional", "definite"];
  const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

  function period(hours, night) {
    const end = hours[hours.length - 1];
    const morning = night && hours.length > 1 ? [end + 1, end + 2].filter((h) => hourly[h]?.temperature !== undefined) : [];
    const read = (key) => hours.map((h) => hourly[h][key]).filter((v) => v !== null && v !== undefined);
    const temps = read("temperature");
    const speeds = read("windSpeed").map(metric ? Math.round : mph);
    const angles = read("windDirection").map((d) => (d * Math.PI) / 180);
    const angle = (Math.atan2(mean(angles.map(Math.sin)), mean(angles.map(Math.cos))) * 180) / Math.PI;
    const sky = mean(read("skyCover"));
    const chance = Math.round(Math.max(0, ...read("probabilityOfPrecipitation")));
    const waves = read("waveHeight");
    const seen = read("weather").flat().filter((w) => RANKED[w.weather]);
    let worst = seen.sort((a, b) => RANKED[b.weather][0] - RANKED[a.weather][0])[0];
    // A passing hour of fog should not name a half day.
    if (worst && /fog|haze/.test(worst.weather) && seen.length < Math.min(3, hours.length)) worst = undefined;

    const band = sky <= 5 ? 0 : sky <= 25 ? 1 : sky <= 50 ? 2 : sky <= 69 ? 3 : sky <= 87 ? 4 : 5; // NWS wording bands
    let words = (night ? ["Clear", "Mostly Clear", "Partly Cloudy", "Mostly Cloudy", "Mostly Cloudy", "Cloudy"]
      : ["Sunny", "Sunny", "Mostly Sunny", "Partly Sunny", "Mostly Cloudy", "Cloudy"])[band];
    let code = ["skc", "few", "sct", "bkn", "bkn", "ovc"][band];
    if (worst) {
      const showery = worst.weather === "thunderstorms" && seen.some((w) => w.weather === "rain_showers");
      const same = seen.filter((w) => w.weather === worst.weather || (showery && w.weather === "rain_showers"));
      const cover = COVER[Math.max(...same.map((w) => COVER.indexOf(w.coverage)))];
      const light = /^(rain|snow)$/.test(worst.weather) && same.every((w) => w.intensity === "light" || w.intensity === "very_light");
      const name = showery ? "Showers And Thunderstorms" : `${light ? "Light " : ""}${RANKED[worst.weather][1]}`;
      words = cover === "slight_chance" ? `Slight Chance ${name}` : cover === "chance" ? `Chance ${name}`
        : cover === "likely" ? `${name} Likely` : cover === "patchy" ? `Patchy ${name}` : cover === "areas" ? `Areas Of ${name}` : name;
      code = RANKED[worst.weather][2];
    } else if (speeds.length && mean(speeds) >= (metric ? 32 : 20)) code = `wind_${code}`;

    const low = Math.min(...speeds), high = Math.max(...speeds);
    const celsius = night ? Math.min(...temps, ...morning.map((h) => hourly[h].temperature)) : Math.max(...temps);
    const { date, hour } = local(hours[0]);
    return {
      startTime: `${date}T${String(hour).padStart(2, "0")}:00`,
      temperature: Math.round(metric ? celsius : (celsius * 9) / 5 + 32), temperatureUnit: metric ? "C" : "F",
      probabilityOfPrecipitation: { value: chance },
      shortForecast: words,
      windDirection: angles.length ? COMPASS[Math.round(((angle + 360) % 360) / 22.5) % 16] : "",
      windSpeed: !speeds.length ? "" : `${low === high ? low : `${low} to ${high}`} ${metric ? "km/h" : "mph"}`,
      icon: `/${night ? "night" : "day"}/${code}`,
      seas: waves.length ? `${Math.round(Math.max(...waves) * (metric ? 1 : 3.28084))} ${metric ? "m" : "ft"}` : null,
    };
  }

  // Half days, 6 to 6; the small hours belong to the evening before.
  const halves = [];
  for (const h of ahead) {
    const { hour } = local(h);
    const night = isNight(hour);
    const date = local(hour < 6 ? h - 6 : h).date;
    const last = halves[halves.length - 1];
    if (last && last.date === date && last.night === night) last.hours.push(h);
    else halves.push({ date, night, hours: [h] });
  }
  const today = local(now).date;
  const daily = halves.slice(0, 8).map((half, i) => {
    const day = new Date(`${half.date}T12:00`).toLocaleDateString("en-US", { weekday: "long" });
    const early = local(half.hours[0]).hour;
    const name = i === 0 ? (half.night ? (early < 6 ? "Overnight" : "Tonight") : early >= 12 ? "This Afternoon" : "Today")
      : half.night ? (half.date === today ? "Tonight" : `${day} Night`) : day;
    return { name, ...period(half.hours, half.night) };
  });
  return { Daily: daily, Hourly: ahead.slice(0, 24).map((h) => period([h], isNight(local(h).hour))) };
}

// Current conditions for one station, fetched when its pin is clicked.
const known = (measure) => (measure && measure.value !== null && measure.value !== undefined ? measure.value : null);
const fahrenheit = (c) => `${Math.round(c * 9 / 5 + 32)}°F`;
const mph = (kmh) => Math.round(kmh * 0.621371);
const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

// Airport reports carry the coded line (METAR) that NWS decoded them from. The decoded
// copy often drops readings the line has, so the line is read first.
const SKY = { SKC: [0, "Clear", "skc"], CLR: [0, "Clear", "skc"], FEW: [1, "Mostly Clear", "few"], SCT: [2, "Partly Cloudy", "sct"],
  BKN: [3, "Mostly Cloudy", "bkn"], OVC: [4, "Cloudy", "ovc"], VV: [5, "Sky Obscured", "fog"] };
const FALLING = { DZ: "Drizzle", RA: "Rain", SN: "Snow", SG: "Snow", IC: "Ice Crystals", PL: "Sleet", GR: "Hail", GS: "Small Hail", UP: "Precipitation" };
const IN_AIR = { BR: "Mist", FG: "Fog", FU: "Smoke", HZ: "Haze", VA: "Volcanic Ash", DU: "Dust", SA: "Sand", PO: "Dust Whirls", SQ: "Squalls", SS: "Sandstorm", DS: "Dust Storm" };
const WEATHER = /^([-+])?(MI|PR|BC|DR|BL|SH|TS|FZ)?((?:DZ|RA|SN|SG|IC|PL|GR|GS|UP)*)(BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)?$/;

// What the line says is falling or hanging in the air, as words and an NWS picture name.
function readWeather(groups) {
  const words = [];
  const codes = [];
  for (const group of groups) {
    const [whole, strength, kind, falling, other] = WEATHER.exec(group) || [];
    if (!whole || !(kind === "TS" || falling || other)) continue;
    const names = (falling.match(/../g) || []).map((c) => FALLING[c]).join(" and ");
    let said = names;
    if (kind === "SH") said = `${names || "Rain"} Showers`;
    if (kind === "FZ") said = `Freezing ${names || IN_AIR[other]}`;
    if (names && strength) said = `${strength === "-" ? "Light" : "Heavy"} ${said}`;
    if (kind === "TS") said = names ? `Thunderstorms and ${said}` : "Thunderstorms";
    if (other === "FC") said = strength === "+" ? "Tornado" : "Funnel Cloud";
    else if (other && !(kind === "FZ" && !names)) said = [said, IN_AIR[other]].filter(Boolean).join(" and ");
    words.push(said);
    codes.push(other === "FC" ? "tornado" : kind === "TS" ? "tsra" : (kind === "FZ" && names) || /PL/.test(falling) ? "fzra" :
      /SN|SG/.test(falling) ? "snow" : falling ? "rain" : other === "SQ" ? "wind" : "fog");
  }
  const order = ["tornado", "tsra", "fzra", "snow", "rain", "wind", "fog"];
  return words.length ? { words: words.join(", "), code: order.find((c) => codes.includes(c)) } : null;
}

function readMetar(raw) {
  const [body, remarks = ""] = ` ${raw.replace(/=\s*$/, "")} `.split(" RMK ");
  const line = `${body.split(/ (?:BECMG|TEMPO|NOSIG)\b/)[0]} `;
  const read = {};
  let m = / (\d{3}|VRB)P?(\d{2,3})(?:GP?(\d{2,3}))?(KT|MPS) /.exec(line);
  if (m) {
    const kmh = m[4] === "KT" ? 1.852 : 3.6;
    read.windSpeed = m[2] * kmh;
    read.windDirection = m[1] === "VRB" || !Number(m[2]) ? null : Number(m[1]);
    read.windGust = m[3] ? m[3] * kmh : null;
  }
  // The remarks can give tenths of a degree; the main line has whole degrees.
  const tenths = / T([01])(\d{3})([01])(\d{3}) /.exec(` ${remarks} `);
  const whole = (text) => Number(text.replace("M", "-"));
  if (tenths) {
    read.temperature = (tenths[1] === "1" ? -1 : 1) * tenths[2] / 10;
    read.dewpoint = (tenths[3] === "1" ? -1 : 1) * tenths[4] / 10;
  } else if ((m = / (M?\d{2})\/(M?\d{2})? /.exec(line))) {
    read.temperature = whole(m[1]);
    if (m[2]) read.dewpoint = whole(m[2]);
  }
  if ((m = / A(\d{4}) /.exec(line))) read.barometricPressure = m[1] / 100 * 3386.39;
  else if ((m = / Q(\d{4}) /.exec(line))) read.barometricPressure = m[1] * 100;
  if ((m = / [MP]?(?:(\d+) )?(\d+)(?:\/(\d+))?SM /.exec(line))) {
    read.visibility = (Number(m[1] || 0) + m[2] / (m[3] || 1)) * 1609.34;
  }
  const clouds = [...line.matchAll(/ (SKC|CLR|FEW|SCT|BKN|OVC|VV)(?:\d{3}|\/\/\/)?(?:CB|TCU|\/\/\/)?(?= )/g)].map((c) => SKY[c[1]]);
  const top = clouds.sort((a, b) => b[0] - a[0])[0];
  read.sky = readWeather(line.trim().split(" ")) || (top ? { words: top[1], code: top[2] } : null);
  return read;
}

// NWS picks day or night pictures; a sky read from the line needs the same choice.
function sunIsDown(lat, lon, time) {
  const rad = Math.PI / 180;
  const days = time / 86400000 - 10957.5; // since noon UTC, 1 January 2000
  const g = (357.529 + 0.98560028 * days) * rad;
  const sun = (280.459 + 0.98564736 * days + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const tilt = 23.439 * rad;
  const dec = Math.asin(Math.sin(tilt) * Math.sin(sun));
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(sun), Math.cos(sun));
  const hour = (280.46061837 + 360.98564736629 * days + lon) * rad - ascension;
  return Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(hour) < Math.sin(-0.833 * rad);
}

function fillFromLine(o, lat, lon) {
  if (!o.rawMessage) return o;
  const { sky, ...read } = readMetar(o.rawMessage);
  const out = { ...o };
  for (const [key, value] of Object.entries(read)) out[key] = { value };
  if (known(o.relativeHumidity) === null && read.temperature !== undefined && read.dewpoint !== undefined) {
    const vapor = (c) => Math.exp(17.625 * c / (243.04 + c));
    out.relativeHumidity = { value: 100 * vapor(read.dewpoint) / vapor(read.temperature) };
  }
  if (sky) {
    out.textDescription = sky.words;
    out.icon = `/${sunIsDown(lat, lon, Date.parse(o.timestamp)) ? "night" : "day"}/${sky.code}`;
  }
  return out;
}

// The newest report often carries only some of the readings, with a fuller one a little earlier.
const OLD_REPORT_MS = 3 * 3600000; // older than this is history, not current conditions
// NWS also lists interim readings with no METAR. A METAR at most this much older wins over one of those.
const METAR_LAG_MS = 30 * 60000;
const inLastHours = (o) => Date.now() - Date.parse(o.timestamp) < OLD_REPORT_MS;
const hasTemperature = (o) => known(o.temperature) !== null;
const hasAnything = (o) => Boolean(o.textDescription) ||
  ["temperature", "windSpeed", "barometricPressure", "visibility", "relativeHumidity"].some((k) => known(o[k]) !== null);
async function currentReport(id, lat, lon) {
  const base = `https://api.weather.gov/stations/${id}/observations`;
  const latest = fillFromLine(await getProperties(`${base}/latest`, 300000), lat, lon);
  const good = inLastHours(latest) && hasTemperature(latest);
  if (good && latest.rawMessage) return latest;
  let features;
  try {
    ({ features } = await askTwice(`${base}?limit=36`)); // newest first
  } catch (err) {
    if (good) return latest; // an interim reading beats an error
    throw err;
  }
  const reports = features.map((f) => f.properties).filter(inLastHours).map((o) => fillFromLine(o, lat, lon));
  const newest = reports.find(hasTemperature);
  const coded = reports.find((o) => o.rawMessage && hasTemperature(o));
  if (coded && Date.parse(newest.timestamp) - Date.parse(coded.timestamp) <= METAR_LAG_MS) return coded;
  return newest || reports.find(hasAnything) || null;
}

// Fields for Home Assistant's visual card editor. Anything left empty uses the card's default.
const number = (min, max, step = 1) => ({ number: { min, max, step, mode: "box" } });
const EDITOR_FIELDS = [
  { name: "area", selector: { text: {} }, label: "States", helper: "Two-letter codes, e.g. OK or OK,KS,TX. Empty: the state your home is in." },
  { name: "fit", default: false, selector: { boolean: {} }, label: "Zoom to fit all alerts", helper: "Off: the map stays centered on home, at the zoom below." },
  { name: "zoom", default: 7, selector: number(2, 18), label: "Zoom" },
  { name: "latitude", selector: number(-90, 90, "any"), label: "Latitude", helper: "Empty: the Home Assistant location." },
  { name: "longitude", selector: number(-180, 180, "any"), label: "Longitude", helper: "Empty: the Home Assistant location." },
  {
    name: "basemap",
    default: "color",
    selector: { select: { mode: "dropdown", options: Object.keys(BASEMAPS) } },
    label: "Background map",
    helper: "Alert colors are not affected.",
  },
  { name: "height", default: 450, selector: { text: {} }, label: "Map height", helper: 'Pixels, or "full" for a Panel view.' },
  { name: "refresh", default: 120, selector: number(30, 3600), label: "Refresh every (seconds)" },
  { name: "stations", default: true, selector: { boolean: {} }, label: "Weather stations", helper: "Pins appear once zoomed in; click one for current conditions." },
  { name: "marine", default: false, selector: { boolean: {} }, label: "Marine alerts", helper: "Adds alerts for the waters off your states." },
  // Four switches, not one list: the editor shows a switch as on by default, but leaves a list's boxes empty.
  ...CLASSES.map(([name, label]) => ({ name, default: true, selector: { boolean: {} }, label: `Show ${label.toLowerCase()}` })),
  { name: "return_home", selector: number(1, 1440), label: "Return home after (minutes)", helper: "Empty: the map stays where you leave it." },
];

class NwsAlertMapCard extends HTMLElement {
  static getConfigForm() {
    return {
      schema: EDITOR_FIELDS.map(({ label, helper, ...field }) => field),
      computeLabel: (field) => EDITOR_FIELDS.find((f) => f.name === field.name)?.label,
      computeHelper: (field) => EDITOR_FIELDS.find((f) => f.name === field.name)?.helper,
      assertConfig: (config) => {
        // The text box would mangle a YAML list, so leave those to the code editor.
        if (Array.isArray(config.area)) throw new Error("area is a YAML list; edit it as code, or write it as OK,KS");
      },
    };
  }

  setConfig(config) {
    // A YAML list becomes "OK,KS". A comma still being typed at either end is ignored.
    const area = String(config.area || "").replace(/\s/g, "").toUpperCase().replace(/^,|,$/g, "");
    if (area && !/^[A-Z]{2}(,[A-Z]{2})*$/.test(area)) throw new Error("area must be state codes, e.g. OK or OK,KS,TX");
    const height = String(config.height ?? "").trim().toLowerCase();
    if (height && height !== "full" && !(Number(height) > 0)) throw new Error('height must be a number of pixels, or "full"');
    // The visual editor can leave a cleared field behind as "" or null; that must not override a default.
    const given = Object.entries(config).filter(([, v]) => v !== "" && v !== null && v !== undefined);
    this._config = { height: 450, refresh: 120, zoom: 7, ...Object.fromEntries(given), area };
    this._classes = new Set(CLASSES.map(([name]) => name).filter((name) => String(this._config[name] ?? true) !== "false"));
    if (height === "full") this._config.height = "full";
    // Settings changed on a card that is already drawn (the editor preview): draw it again.
    if (this._map || this._starting) this._scheduleRebuild();
  }

  // Waits for typing to pause, so each keystroke doesn't reload the alerts.
  _scheduleRebuild() {
    clearTimeout(this._rebuild);
    this._rebuild = setTimeout(() => {
      if (this._starting) return this._scheduleRebuild(); // let the first draw finish
      this._teardown();
      this._start();
    }, 600);
  }

  _teardown() {
    clearInterval(this._timer);
    this._timer = null;
    clearTimeout(this._click);
    this._resize?.disconnect();
    clearTimeout(this._homing);
    this._boxDone?.();
    this._map?.remove();
    this._map = null;
    this._popupLayer = null;
    this._alerts = [];
    this._fitted = false;
    this._busy = false;
    this._generation = (this._generation || 0) + 1; // a refresh still in flight is now out of date
  }

  set hass(hass) {
    this._hass = hass;
    this._start();
  }

  connectedCallback() {
    // Back on screen: go home if the time allowed ran out while away, or carry on counting.
    if (this._map && this._away) {
      if (this._savedView()) this._homeClock();
      else this._goHome();
    }
    this._start();
  }

  disconnectedCallback() {
    this._boxDone?.(); // an armed box listens on the window: let go of it
    clearInterval(this._timer);
    this._timer = null;
    clearTimeout(this._homing); // a discarded card must not forget the view its successor is using
  }

  getCardSize() {
    return this._config.height === "full" ? 12 : Math.ceil(this._config.height / 50) + 1;
  }

  _home() {
    const c = this._config;
    return [c.latitude ?? this._hass.config.latitude, c.longitude ?? this._hass.config.longitude];
  }

  // Where you moved the map is kept in this browser, so a rebuilt card (Home Assistant can make a new
  // one after a spell in the background) comes back where you left it. Changing the card's home
  // settings starts over.
  _viewKey() {
    const c = this._config;
    return `${VIEW_KEY} ${this._home().join(",")} ${c.zoom} ${c.area} ${c.fit}`;
  }

  _savedView() {
    try {
      const view = JSON.parse(localStorage.getItem(this._viewKey()));
      const limit = Number(this._config.return_home) * 60000;
      if (view && !(limit > 0 && Date.now() - view.at >= limit)) return view;
    } catch {
      /* storage blocked */
    }
    return null;
  }

  // Only after you have used the map: the card's own zooming and resizing is not a choice of yours.
  _keepView() {
    if (!this._touched || !this.isConnected || !this._map.getContainer().offsetWidth) return;
    const { lat, lng } = this._map.getCenter();
    this._away = true;
    this._movedAt = Date.now();
    try {
      localStorage.setItem(this._viewKey(), JSON.stringify({ lat, lng, zoom: this._map.getZoom(), at: this._movedAt }));
    } catch {
      /* not remembered */
    }
    this._homeClock();
  }

  _homeClock() {
    clearTimeout(this._homing);
    const limit = Number(this._config.return_home) * 60000;
    if (limit > 0) this._homing = setTimeout(() => this._goHome(), Math.max(0, this._movedAt + limit - Date.now()));
  }

  _goHome() {
    clearTimeout(this._homing);
    this._touched = this._away = false;
    try {
      localStorage.removeItem(this._viewKey());
    } catch {
      /* nothing was kept */
    }
    this._map.closePopup();
    const bounds = String(this._config.fit) === "true" ? this._alertBounds() : null;
    if (bounds?.isValid()) this._map.fitBounds(bounds, { animate: false });
    else this._map.setView(this._home(), this._config.zoom, { animate: false });
  }

  _shown(a) {
    return this._classes.has(classOf(a.p.event));
  }

  _on(setting, unset) {
    return String(this._config[setting] ?? unset) === "true";
  }

  _alertBounds() {
    return this._L.geoJSON(this._alerts.filter((a) => a.geometry && this._shown(a)).map((a) => a.geometry)).getBounds();
  }

  // The state the home point is in, from its county code (OKC109 is in OK). Empty where NWS has none.
  async _homeState(point) {
    if (this._state?.point !== point) {
      let county = "";
      try {
        county = (await getJson(`https://api.weather.gov/points/${point}`)).properties.county || "";
      } catch (err) {
        if (err.message !== "HTTP 404") throw err; // try again on the next refresh
      }
      this._state = { point, code: county.split("/").pop().slice(0, 2) };
    }
    return this._state.code;
  }

  async _start() {
    if (!this.isConnected || !this._hass || !this._config || this._timer || this._starting) return;
    this._starting = true;
    try {
      if (!this._map) await this._build();
      await this._refresh();
      if (this.isConnected) {
        this._timer = setInterval(() => this._refresh(), Math.max(30, this._config.refresh) * 1000);
      }
    } catch (err) {
      this.textContent = `NWS alert map failed to load: ${err.message}`;
    } finally {
      this._starting = false;
    }
  }

  async _build() {
    const L = Leaflet;
    this._L = L;
    const root = this.shadowRoot || this.attachShadow({ mode: "open" });
    // "full": the card takes the window below the HA header and the map takes what the status bar leaves.
    const full = this._config.height === "full";
    root.innerHTML = `
      <style>${LEAFLET_CSS}</style>
      <style>
        ha-card { display:flex; flex-direction:column; overflow:hidden; ${full ? "height:calc(100vh - var(--header-height, 56px)); height:calc(100dvh - var(--header-height, 56px));" : ""} }
        #map { ${full ? "flex:1; min-height:0;" : `height:${Number(this._config.height)}px;`} isolation:isolate; }
        /* An arrow is easier to aim than the drag hand: use it over alerts, except mid-drag. */
        #map.pick { cursor:default; }
        #map.dragging { cursor:grabbing; }
        .leaflet-tile-pane { filter:${BASEMAPS[this._config.basemap] || "none"}; }
        /* The glow around a new warning. */
        .leaflet-haloPulse-pane { animation:halo 1.6s ease-in-out infinite; }
        @keyframes halo { 50% { opacity:0.15; } }
        @media (prefers-reduced-motion: reduce) { .leaflet-haloPulse-pane { animation:none; } }
        #status { padding:6px 12px; font-size:13px; }
        #status.error { background:#b00020; color:#fff; }
        .leaflet-tooltip, .leaflet-popup-content { color:#111; font-size:13px; }
        .leaflet-tooltip { white-space:normal; width:max-content; max-width:280px; }
        .alert { border-left:6px solid; padding-left:8px; margin:6px 0; }
        .alert pre { white-space:pre-wrap; font:inherit; margin:6px 0 0; }
        /* The one that lit the halo: a wider bar that pulses for a minute, and words for those who can't see it pulse. */
        .alert.news { border-left-width:10px; animation:news 1.6s ease-in-out 38; }
        .alert.news.read { animation:none; } /* its text has been opened: stop blinking beside it */
        .alert .tag { font-weight:bold; }
        @keyframes news { 50% { border-left-color:transparent; } }
        @media (prefers-reduced-motion: reduce) { .alert.news { animation:none; } }
        .outlook { border-top:1px solid #ccc; margin-top:8px; padding-top:6px; }
        .current { display:flex; gap:8px; align-items:center; margin:4px 0; }
        .current .wx { flex:none; display:block; width:40px; height:40px; -webkit-mask-position:center; mask-position:center;
          -webkit-mask-size:32px; mask-size:32px; -webkit-mask-repeat:no-repeat; mask-repeat:no-repeat; }
        .dim { color:#555; }
        .forecast button { font:inherit; cursor:pointer; margin:6px 6px 4px 0; padding:3px 10px; border:1px solid #bbb; border-radius:4px; background:#fff; }
        .forecast button[aria-pressed="true"] { background:#111; border-color:#111; color:#fff; }
        .period { display:flex; gap:8px; align-items:flex-start; border-top:1px solid #ddd; padding:4px 0; }
        .period .wx { flex:none; display:block; width:40px; height:40px; margin-top:2px; -webkit-mask-position:center; mask-position:center;
          -webkit-mask-size:32px; mask-size:32px; -webkit-mask-repeat:no-repeat; mask-repeat:no-repeat; }
        /* The dark basemap is a theme: its pop-ups and controls go dark with it. */
        #map.dark { background:#070a16; }
        #map.dark :is(.leaflet-popup-content-wrapper, .leaflet-popup-tip, .leaflet-tooltip) { background:#222853; color:#e6e8f5; border:1px solid #6f78cc; }
        #map.dark .leaflet-tooltip::before { border-top-color:#6f78cc; }
        #map.dark .leaflet-popup-content { color:#e6e8f5; color-scheme:dark; }
        #map.dark .dim { color:#aab0d4; }
        #map.dark .leaflet-popup-content :is(summary, a) { color:#22e0f0; }
        #map.dark :is(.outlook, .period) { border-top-color:#3d4478; }
        #map.dark .forecast button { background:#101328; border-color:#3d4478; color:#22e0f0; }
        #map.dark .forecast button[aria-pressed="true"] { background:#22e0f0; border-color:#22e0f0; color:#070a16; }
        #map.dark .leaflet-bar a { background:#101328; color:#22e0f0; border-color:#2b2550; }
        #map.dark .leaflet-control-attribution { background:rgba(16,19,40,.92); color:#aab0d4; }
        #map.dark .leaflet-control-attribution a { color:#22e0f0; }
        /* Zoom to a box */
        .boxsheet { position:absolute; inset:0; z-index:750; cursor:crosshair; touch-action:none; }
        .boxshape { position:absolute; border:2px dashed #0a7ea4; background:rgba(34,224,240,.15); }
        #map .leaflet-bar a.armed { background:#111; color:#fff; }
        #map.dark .boxshape { border-color:#22e0f0; }
        #map.dark .leaflet-bar a.armed { background:#22e0f0; color:#070a16; }
        /* Where fingers are the pointer, pinch does the zooming. */
        @media (hover: none) and (pointer: coarse) { .leaflet-top .leaflet-control-zoom, .leaflet-top .boxbar { display:none; } }
      </style>
      <ha-card><div id="map"></div><div id="status">Loading alerts…</div></ha-card>`;

    this._alerts = []; // the pointer can be over the map before the first alerts arrive
    const home = this._home();
    // Quarter steps, so that a zoom box or a fit to the alerts lands close to what was asked for, not a whole step short.
    this._map = L.map(root.getElementById("map"), { zoomSnap: 0.25 }).setView(home, this._config.zoom);
    this._touched = this._away = false;
    const saved = this._savedView();
    if (saved) {
      this._map.setView([saved.lat, saved.lng], saved.zoom, { animate: false });
      this._away = this._fitted = true; // your view wins over fitting to the alerts
      this._movedAt = saved.at;
      this._homeClock();
    }
    for (const type of ["pointerdown", "wheel", "keydown"]) {
      const used = () => {
        this._touched = true;
        if (this._away) this._keepView(); // reading counts as much as moving: restart the clock
      };
      this._map.getContainer().addEventListener(type, used, { capture: true, passive: true });
    }
    this._map.on("moveend", () => this._keepView());
    const HomeButton = L.Control.extend({
      options: { position: "topleft" },
      onAdd: () => {
        const bar = L.DomUtil.create("div", "leaflet-bar");
        const button = L.DomUtil.create("a", "", bar);
        Object.assign(button, { href: "#", title: "Home", innerHTML: HOME_ICON });
        button.setAttribute("role", "button");
        button.setAttribute("aria-label", "Home");
        L.DomEvent.disableClickPropagation(bar);
        L.DomEvent.on(button, "click", (e) => {
          L.DomEvent.preventDefault(e);
          this._goHome();
        });
        return bar;
      },
    });
    new HomeButton().addTo(this._map);
    this._addBoxZoom(L);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      referrerPolicy: "origin", // HA sends no referrer by default and OSM rejects that
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(this._map);
    if (this._config.basemap === "dark") this._map.getContainer().classList.add("dark");
    // Under every alert shape, so a halo never covers one. The pulsing ones share a layer that fades.
    this._haloRenderers = {};
    for (const pane of ["halo", "haloPulse"]) {
      this._map.createPane(pane).style.zIndex = 390;
      this._haloRenderers[pane] = haloRenderer(L, pane);
    }
    this._halos = L.layerGroup().addTo(this._map);
    // Public safety outlines sit under the halos and shapes, out of the way of what is more urgent.
    this._map.createPane("band").style.zIndex = 389;
    this._bandRenderer = L.canvas({ pane: "band" });
    this._bands = L.layerGroup().addTo(this._map);
    this._outlined = []; // { color, rings } for each one shown
    this._map.on("zoomend", () => this._drawBands()); // what a ring gets depends on its size on screen
    this._haloOf = new Map(); // alert id -> its halo on the map
    this._firstShown ??= new Map(); // alert id -> when its halo could first be seen
    this._map.on("moveend", () => this._startClocks());
    this._shapes = L.layerGroup().addTo(this._map);
    L.circleMarker(home, { radius: 6, color: "#000", fillColor: "#fff", fillOpacity: 1, interactive: false }).addTo(this._map);
    this._tooltip = L.tooltip({ direction: "auto", offset: [12, 0] }); // opens toward the middle of the map
    this._map.on("mousemove", (e) => {
      // Over a button a click works the button, so don't offer the alert underneath it.
      if (e.originalEvent.target.closest?.(".leaflet-control")) return this._tooltip.remove();
      if (!this._overPin) this._hover(e.latlng);
    });
    this._map.on("mouseout movestart", () => this._tooltip.remove());
    // Runs before Leaflet closes an open pop-up, so a click that only dismisses one stays a dismissal.
    let dismissing = false;
    this._map.on("preclick", () => { dismissing = Boolean(this._popupLayer && this._map.hasLayer(this._popupLayer)); });
    // A double-click starts out as a click, so wait a moment before answering one.
    const container = this._map.getContainer();
    let pinching = false;
    let pinched = 0; // when the last pinch let go
    for (const type of ["touchstart", "touchend", "touchcancel"]) {
      container.addEventListener(type, (e) => {
        if (e.touches.length > 1) {
          pinching = true;
          clearTimeout(this._click); // the first finger down may already have counted as a tap
        } else if (pinching && !e.touches.length) {
          pinching = false;
          pinched = Date.now();
        }
      }, { capture: true, passive: true });
    }
    this._pinchQuiet = () => pinching || Date.now() - pinched < PINCH_QUIET_MS;
    this._map.createPane("stations").style.zIndex = 450;
    this._pinRenderer = L.canvas({ pane: "stations", tolerance: 6 });
    this._pins = L.layerGroup().addTo(this._map);
    this._map.on("moveend", () => this._drawPins());
    this._map.on("click", (e) => {
      clearTimeout(this._click);
      if (dismissing || this._pinchQuiet()) return;
      this._click = setTimeout(() => this._popup(e.latlng), CLICK_WAIT_MS);
    });
    this._map.on("dblclick", () => clearTimeout(this._click));
    // A long press, or a right-click, is the shortcut to the forecast.
    this._map.on("contextmenu", (e) => {
      if (e.originalEvent.target.closest?.(".leaflet-control")) return;
      L.DomEvent.preventDefault(e.originalEvent); // no browser menu over the map
      clearTimeout(this._click);
      if (!pinching) this._popup(e.latlng, true);
    });
    this._map.on("dragstart", () => {
      clearTimeout(this._click);
      container.classList.add("dragging");
    });
    this._map.on("dragend", () => container.classList.remove("dragging"));
    this._resize = new ResizeObserver(() => this._map?.invalidateSize());
    this._resize.observe(root.getElementById("map"));
  }

  async _refresh() {
    if (this._busy) return;
    this._busy = true;
    const generation = this._generation;
    const status = this.shadowRoot.getElementById("status");
    try {
      const [lat, lon] = this._home();
      const point = `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
      const area = this._config.area || (await this._homeState(point));
      const states = area ? area.split(",") : [];
      const waters = this._on("marine", false) ? states.flatMap((s) => MARINE_AREAS[s]?.split(",") ?? []) : [];
      const query = area ? `area=${[...new Set([...states, ...waters])].join(",")}` : `point=${point}`;
      this._states = states;
      const data = await getJson(`https://api.weather.gov/alerts/active?status=actual&${query}`);

      let missing = 0;
      const alerts = data.features
        .filter((f) => f.properties.messageType !== "Cancel" && !isDead(f.properties))
        .map((f) => ({ p: f.properties, geometry: f.geometry, fromZones: !f.geometry }));

      // Watches and most advisories have no polygon, only a list of zones.
      await pool(alerts.filter((a) => a.fromZones), 5, async (a) => {
        const results = await Promise.allSettled((a.p.affectedZones || []).map(zoneGeometry));
        const geometries = results.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
        if (geometries.length) a.geometry = { type: "GeometryCollection", geometries };
        if (geometries.length < results.length || !results.length) missing++;
      });

      if (generation !== this._generation) return; // the settings changed while this was loading

      // Draw zone shapes first and the most severe polygons last (on top).
      alerts.sort((a, b) => b.fromZones - a.fromZones || rankOf(a.p) - rankOf(b.p));
      this._alerts = alerts;
      this._draw();

      this._drawPins();
      const hidden = alerts.filter((a) => !this._shown(a)).length;
      const count = alerts.length - hidden;
      status.className = missing ? "error" : "";
      status.textContent =
        `${count} active alert${count === 1 ? "" : "s"} ${area ? `in ${area.replaceAll(",", ", ")}` : "at home"}${waters.length ? " and nearby waters" : ""} · checked ${new Date().toLocaleTimeString()}` +
        (hidden ? ` · ${hidden} hidden by your settings` : "") +
        (missing ? ` · ${missing} not fully drawn (zone shape unavailable)` : "") +
        ` · card v${VERSION}`;
    } catch (err) {
      // Keep the last shapes on screen, but say plainly that they may be old.
      status.className = "error";
      status.textContent = `Alert update failed (${err.message}). The map may be out of date.`;
    } finally {
      if (generation === this._generation) this._busy = false;
    }
  }

  _draw() {
    this._shapes.clearLayers();
    this._halos.clearLayers();
    this._outlined = [];
    this._haloOf.clear();
    const seen = readSeen();
    for (const a of this._alerts) {
      if (!a.geometry || !this._shown(a)) continue;
      const color = colorFor(a.p);
      const pale = this._config.basemap !== "dark" && AT_SEA.test(a.p.event);
      const later = Date.parse(a.p.onset || a.p.effective) > Date.now(); // not in effect yet: draw it quieter
      const banded = OUTLINED.has(a.p.event);
      this._L
        .geoJSON(a.geometry, {
          interactive: false,
          style: {
            color: pale ? darker(color) : color, fillColor: color, stroke: !banded, // the outline replaces the zone lines
            weight: pale ? 1.5 : a.fromZones ? 1 : QUIET.has(a.p.event) ? 1.5 : 3, dashArray: a.fromZones ? "4" : null,
            opacity: later ? 0.6 : 1,
            fillOpacity: banded ? 0.08 : later ? (pale ? 0.15 : 0.05) : pale ? 0.45 : a.fromZones || QUIET.has(a.p.event) ? 0.15 : 0.3,
          },
        })
        .addTo(this._shapes);
      if (banded) this._outlined.push({ color, rings: this._L.GeoJSON.coordsToLatLngs(outlineOf(a), 1) });
      if (a.p.event.endsWith("Warning") && isNews(a.p) && Date.now() - Date.parse(a.p.sent) < FRESH_MS && !seen.includes(a.p.id)) {
        this._addHalo(a);
      }
    }
    this._drawBands();
    const bounds = this._alertBounds();
    const fit = String(this._config.fit) === "true"; // accept true or "true"
    if (fit && !this._fitted && bounds.isValid()) {
      this._map.fitBounds(bounds);
      this._fitted = true;
    }
    this._startClocks();
  }

  // A dark casing, a solid band, and a dash-dot line along its middle.
  _drawBands() {
    this._bands.clearLayers();
    for (const { color, rings } of this._outlined) {
      const sized = rings
        .map((ring) => {
          const box = this._L.latLngBounds(ring);
          const size = this._map.project(box.getSouthEast()).subtract(this._map.project(box.getNorthWest()));
          return [ring, Math.max(size.x, size.y)];
        })
        .sort((a, b) => b[1] - a[1]);
      const shown = sized.filter(([, px], i) => i === 0 || px >= SPECK_PX);
      const line = (ring, style) =>
        this._L.polyline(ring, { ...style, smoothFactor: 2.5, renderer: this._bandRenderer, interactive: false }).addTo(this._bands);
      // All casings, then all bands, so islands close together run into one shape instead of stripes.
      for (const [ring, px] of shown) line(ring, { color: "#000", opacity: 0.75, weight: px < DASH_PX ? 5 : 9 });
      for (const [ring, px] of shown) line(ring, { color, opacity: 1, weight: px < DASH_PX ? 3 : 7 });
      for (const [ring, px] of shown) {
        if (px >= DASH_PX) line(ring, { color: "#000", opacity: 1, weight: 2, dashArray: "14 6 2 6", lineCap: "butt" });
      }
    }
  }

  _addHalo(a) {
    const left = PULSE_MS - (Date.now() - (this._firstShown.get(a.p.id) ?? Date.now()));
    const pane = left > 0 ? "haloPulse" : "halo";
    const halo = this._L.polygon(this._L.GeoJSON.coordsToLatLngs(polygonsOf(a.geometry), 2), {
      pane,
      renderer: this._haloRenderers[pane],
      interactive: false,
      haloColor: colorFor(a.p),
      weight: 30, // only sets how far around the shape Leaflet redraws: room for the glow
    }).addTo(this._halos);
    if (this._firstShown.has(a.p.id) && left > 0) this._settle(halo, left);
    this._haloOf.set(a.p.id, halo);
  }

  // Stop the pulse: move the halo to the layer that holds still.
  _settle(halo, after) {
    const halos = this._halos;
    setTimeout(() => {
      if (!halos.hasLayer(halo)) return; // redrawn or opened since
      halos.removeLayer(halo);
      Object.assign(halo.options, { pane: "halo", renderer: this._haloRenderers.halo });
      halos.addLayer(halo);
    }, after);
  }

  // Start the minute for each halo that is now on screen and big enough to notice.
  _startClocks() {
    if (document.hidden) return;
    for (const [id, halo] of this._haloOf) {
      if (this._firstShown.has(id)) continue;
      const box = halo.getBounds();
      if (!box.isValid() || !this._map.getBounds().intersects(box)) continue;
      const size = this._map.latLngToContainerPoint(box.getNorthEast()).subtract(this._map.latLngToContainerPoint(box.getSouthWest()));
      if (Math.max(Math.abs(size.x), Math.abs(size.y)) < SEEABLE_PX) continue;
      this._firstShown.set(id, Date.now());
      this._settle(halo, PULSE_MS);
    }
  }

  // Opening an alert is seeing it. An extension arrives under a new id, so it is news again.
  _markSeen(list) {
    const ids = list.map((a) => a.p.id).filter((id) => this._haloOf.has(id));
    if (!ids.length) return;
    for (const id of ids) {
      this._halos.removeLayer(this._haloOf.get(id));
      this._haloOf.delete(id);
    }
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify([...readSeen(), ...ids].slice(-200)));
    } catch {
      /* not remembered */
    }
  }

  // Every alert whose shape covers the point, most severe first.
  _at({ lat, lng }) {
    return this._alerts.filter((a) => contains(a.geometry, lng, lat)).reverse()
      .sort((a, b) => rankOf(b.p) - rankOf(a.p) || kindOf(b.p.event) - kindOf(a.p.event));
  }

  _hover(latlng) {
    const hits = this._at(latlng).filter((a) => this._shown(a));
    this._map.getContainer().classList.toggle("pick", hits.length > 0);
    const popupOpen = this._popupLayer && this._map.hasLayer(this._popupLayer);
    if (!hits.length || popupOpen) return this._tooltip.remove();
    const html = hits
      .map((a) => `<div class="alert" style="border-color:${colorFor(a.p)}"><b>${esc(a.p.event)}</b><br>${esc(span(a.p))}</div>`)
      .join("");
    this._tooltip.setLatLng(latlng).setContent(html).addTo(this._map);
    // Near the top or bottom edge, slide the box back inside the map.
    const box = this._tooltip.getElement();
    box.style.marginTop = box.style.marginLeft = "";
    const tip = box.getBoundingClientRect();
    const view = this._map.getContainer().getBoundingClientRect();
    const over = tip.bottom - (view.bottom - 4);
    const under = view.top + 4 - tip.top;
    const shift = under > 0 ? under : over > 0 ? -Math.min(over, tip.top - view.top - 4) : 0;
    if (shift) box.style.marginTop = `${shift}px`;
    // The zoom buttons always draw on top of the box, so move it out from under them.
    const zoom = this._map.zoomControl.getContainer().getBoundingClientRect();
    const moved = box.getBoundingClientRect();
    if (moved.left < zoom.right && moved.right > zoom.left && moved.top < zoom.bottom && moved.bottom > zoom.top) {
      const margin = parseFloat(getComputedStyle(box).marginLeft) || 0; // Leaflet's own gap beside the pointer
      box.style.marginLeft = `${margin + zoom.right + 4 - moved.left}px`;
    }
  }

  _popup(latlng, forecastToo) {
    const all = this._at(latlng);
    const hits = all.filter((a) => this._shown(a));
    // Never let a filtered spot look quiet: name what was left out.
    const left = [...new Set(all.filter((a) => !this._shown(a)).map((a) => a.p.event))].join(", ");
    const note = left ? `<div class="dim">Hidden by your settings: ${esc(left)}</div>` : "";
    this._tooltip.remove();
    const news = new Set(hits.filter((a) => this._haloOf.has(a.p.id))); // note them before opening clears the halo
    this._markSeen(hits);
    const html = hits
      .map((a) => {
        const p = a.p;
        const change = (p.parameters?.VTEC || []).some((v) => v.slice(2, 7) === ".NEW.") ? "New" : "Updated";
        const tag = news.has(a) ? `<div class="tag">${change} ${esc(when(p.sent))}</div>` : "";
        return `<div class="alert${news.has(a) ? " news" : ""}" style="border-color:${colorFor(p)}">${tag}
          <b>${esc(p.event)}</b>${p.severity && p.severity !== "Unknown" ? ` (${esc(p.severity)})` : ""}<br>
          ${esc(when(p.onset || p.effective))} to ${esc(when(p.ends || p.expires))}
          <details name="alert-text"><summary>Full text</summary>
          <pre>${esc(p.headline)}</pre><pre>${esc(areaNames(p))}</pre>
          <pre>${esc(unwrap(p.description))}</pre><pre>${esc(unwrap(p.instruction))}</pre></details></div>`;
      })
      .join("");
    this._open(latlng, note + (html || (note ? "" : "<div>No alerts drawn at this spot.</div>")), forecastToo);
  }

  // A pop-up with the given content and the Outlook block under it.
  _open(latlng, html, forecastToo) {
    // Pass an element, not a string: update() would rebuild a string and close the section again.
    const content = document.createElement("div");
    // Same name as the alert texts, so opening one closes the others.
    content.innerHTML = `${html}
      <div class="outlook"><div class="alert" style="border-color:#0aa2c0"><b>Outlook</b><br>
        <span class="dim where">NWS forecast for this spot</span>
        <details name="alert-text"><summary>Forecast</summary><div class="forecast"></div></details></div></div>`;
    // One width whatever is open, so only the height changes. A narrow card leaves room for the buttons on the left.
    const width = Math.min(320, this._map.getSize().x - 104);
    const popup = this._L.popup({
      minWidth: width, maxWidth: width, maxHeight: Math.max(200, this._map.getSize().y - 100),
      autoPanPaddingTopLeft: [52, 5], // pan until it is out from under the zoom and Home buttons
    })
      .setLatLng(latlng)
      .setContent(content)
      .openOn(this._map);
    // Pop-ups grow upward and Leaflet only pans them into view when they open, so fit again
    // when "Full text" is toggled and after a zoom.
    const refit = () => {
      const scroller = content.parentNode;
      const top = scroller.scrollTop;
      popup.options.maxHeight = Math.max(200, this._map.getSize().y - 100);
      popup._autopanning = false; // Leaflet 1.9.4 leaves this set after a pan, which skips the next one
      popup.update();
      scroller.scrollTop = top;
    };
    content.addEventListener("toggle", (e) => {
      refit();
      if (!e.target.open || e.target.dataset.auto) return;
      e.target.closest(".alert")?.classList.add("read");
      // What was opened may be below the fold, or carried off the top as another text closes.
      reveal(content, e.target.closest(".alert") || e.target);
    }, true); // "toggle" does not bubble
    this._map.on("zoomend", refit);
    popup.once("remove", () => this._map.off("zoomend", refit));
    this._popupLayer = popup;
    const outlook = content.querySelector(".outlook details");
    outlook.addEventListener("toggle", () => {
      if (!outlook.open) return delete outlook.dataset.auto;
      // The forecast arrives later and makes the block tall, so bring it into view again then.
      const settle = () => {
        refit();
        if (outlook.open && !outlook.dataset.auto) reveal(content, content.querySelector(".outlook .alert"));
      };
      this._forecast(latlng, content.querySelector(".outlook"), popup, settle);
    });
    if (forecastToo) {
      outlook.dataset.auto = "yes";
      outlook.open = true;
    }
    return { content, refit: () => this._map?.hasLayer(popup) && refit() };
  }

  // Station pins appear once zoomed in, and only for the part of the map on screen.
  async _drawPins() {
    const map = this._map;
    if (!map || !this._pins) return;
    const wanted = () => this._map === map && this._on("stations", true) && map.getZoom() >= PIN_ZOOM;
    this._overPin = false;
    if (!wanted()) return void this._pins.clearLayers();
    const turn = (this._pinTurn = (this._pinTurn || 0) + 1); // a later move or refresh takes over
    const current = () => wanted() && this._pinTurn === turn;
    const [lat, lon] = this._home();
    const home = await this._homeState(`${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`).catch(() => "");
    if (!current()) return;
    this._pins.clearLayers();
    const states = [...(this._states || [])].sort((a, b) => (b === home) - (a === home));
    // Ask for all of them now, home first: they queue up in that order.
    const lists = states.map((state) => stationsOf(state).catch((err) => console.warn("station list unavailable:", state, err)));
    for (const list of lists) {
      const stations = await list;
      if (!current()) return;
      if (stations) this._addPins(stations);
    }
  }

  _addPins(list) {
    const map = this._map;
    const view = map.getBounds().pad(0.2);
    for (const station of list) {
      const at = [station[2], station[3]];
      if (!view.contains(at)) continue;
      const open = (forecastToo) => {
        clearTimeout(this._click);
        if (!this._pinchQuiet()) this._showStation(station, forecastToo);
      };
      this._L.circleMarker(at, {
        renderer: this._pinRenderer, radius: 6, color: "#070a16", weight: 2, fillColor: "#22e0f0", fillOpacity: 1,
        bubblingMouseEvents: false, // a pin click must not also count as a map click
      })
        .on("mouseover", () => {
          this._overPin = true;
          if (this._popupLayer && map.hasLayer(this._popupLayer)) return;
          this._tooltip.setLatLng(at).setContent(esc(station[1])).addTo(map);
        })
        .on("mouseout", () => { this._overPin = false; this._tooltip.remove(); })
        .on("click", () => open(false))
        .on("contextmenu", (e) => { this._L.DomEvent.preventDefault(e.originalEvent); open(true); })
        .addTo(this._pins);
    }
  }
  async _showStation([id, name, lat, lon], forecastToo) {
    this._tooltip.remove();
    const { content, refit } = this._open(this._L.latLng(lat, lon),
      `<b>${esc(name)}</b><div class="dim">${esc(id)}</div><div class="report">Loading…</div>`, forecastToo);
    const body = content.querySelector(".report");
    const outlook = content.querySelector(".outlook details");
    // With nothing current to show, open the forecast so the click still gets an answer.
    const silent = () => {
      body.textContent = "This station isn't reporting conditions right now.";
      if (content.isConnected && !outlook.open) {
        outlook.dataset.auto = "yes";
        outlook.open = true;
      }
    };
    try {
      const o = await currentReport(id, lat, lon);
      if (o) body.innerHTML = this._conditions(o);
      else silent();
    } catch (err) {
      console.warn("observation failed:", err);
      if (err.status === 404) silent();
      else body.textContent = "Could not load the report. Try again.";
    }
    refit();
  }

  _conditions(o) {
    const metric = this._hass.config.unit_system?.temperature === "°C";
    const degrees = (c) => (metric ? `${Math.round(c)}°C` : fahrenheit(c));
    const speed = (kmh) => (metric ? Math.round(kmh) : mph(kmh));
    const unit = metric ? "km/h" : "mph";
    const lines = [];
    const temp = known(o.temperature);
    if (temp === null) lines.push("Temperature not reported");
    const feels = known(o.heatIndex) ?? known(o.windChill);
    if (feels !== null) lines.push(`Feels like ${degrees(feels)}`);
    const wind = known(o.windSpeed);
    if (wind !== null) {
      const from = known(o.windDirection);
      const gust = known(o.windGust);
      lines.push(speed(wind) === 0 ? "Wind calm" :
        `Wind ${from === null ? "" : `${COMPASS[Math.round(from / 22.5) % 16]} `}${speed(wind)} ${unit}` +
        (gust === null ? "" : `, gusting ${speed(gust)}`));
    }
    const humidity = known(o.relativeHumidity);
    const dew = known(o.dewpoint);
    if (humidity !== null) lines.push(`Humidity ${Math.round(humidity)}%${dew === null ? "" : `, dew point ${degrees(dew)}`}`);
    const pressure = known(o.barometricPressure);
    if (pressure !== null) lines.push(metric ? `Pressure ${Math.round(pressure / 100)} hPa` : `Pressure ${(pressure / 3386.39).toFixed(2)} inHg`);
    const visibility = known(o.visibility);
    if (visibility !== null) lines.push(`Visibility ${Math.round(visibility / (metric ? 1000 : 1609.34))} ${metric ? "km" : "mi"}`);
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(o.timestamp)) / 60000));
    return `<div class="current">${wxIcon({ icon: o.icon, shortForecast: o.textDescription }, this._config.basemap === "dark")}
      <b>${temp === null ? "" : degrees(temp)} ${esc(o.textDescription || "")}</b></div>
      ${lines.map((line) => `<div>${esc(line)}</div>`).join("")}
      <div class="dim">Observed ${minutes < 120 ? `${minutes} min ago` : esc(when(o.timestamp))}</div>`;
  }

  // Zoom to a box: one press arms it, one drag zooms, then the map pans again. Escape or a
  // second press gives up.
  _addBoxZoom(L) {
    const map = this._map;
    const control = L.control({ position: "topleft" });
    control.onAdd = () => {
      const bar = L.DomUtil.create("div", "leaflet-bar boxbar");
      const button = L.DomUtil.create("a", "boxzoom", bar);
      Object.assign(button, { href: "#", title: "Zoom to a box", innerHTML: BOX_ICON });
      button.setAttribute("role", "button");
      button.setAttribute("aria-label", "Zoom to a box");
      button.setAttribute("aria-pressed", "false");
      L.DomEvent.disableClickPropagation(bar);
      let sheet = null; // lies over the map while armed, so the drag neither pans it nor opens a pop-up
      let interrupted = null;
      const done = () => {
        sheet?.remove();
        sheet = null;
        button.classList.remove("armed");
        button.setAttribute("aria-pressed", "false");
        document.removeEventListener("keydown", escape);
        window.removeEventListener("blur", interrupted);
      };
      this._boxDone = done;
      const escape = (event) => { if (event.key === "Escape") done(); };
      const arm = () => {
        map.closePopup();
        button.classList.add("armed");
        button.setAttribute("aria-pressed", "true");
        document.addEventListener("keydown", escape);
        sheet = L.DomUtil.create("div", "boxsheet", map.getContainer());
        L.DomEvent.disableClickPropagation(sheet);
        L.DomEvent.on(sheet, "pointerdown contextmenu", L.DomEvent.stopPropagation);
        L.DomEvent.on(sheet, "contextmenu", L.DomEvent.preventDefault);
        let from = null, box = null;
        // A drag cut short, say by a screen snip taking the focus, never sends its release:
        // drop the box and go back to panning, without zooming.
        interrupted = () => { if (from) { from = null; done(); } };
        window.addEventListener("blur", interrupted);
        const at = (event) => map.mouseEventToContainerPoint(event);
        sheet.addEventListener("pointerdown", (event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          sheet.setPointerCapture(event.pointerId);
          from = at(event);
          box = L.DomUtil.create("div", "boxshape", sheet);
        });
        sheet.addEventListener("pointermove", (event) => {
          if (!from) return;
          if (!(event.buttons & 1)) return interrupted(); // let go somewhere we could not see
          const to = at(event);
          box.style.left = `${Math.min(from.x, to.x)}px`;
          box.style.top = `${Math.min(from.y, to.y)}px`;
          box.style.width = `${Math.abs(to.x - from.x)}px`;
          box.style.height = `${Math.abs(to.y - from.y)}px`;
        });
        sheet.addEventListener("pointerup", (event) => {
          if (!from) return;
          const start = from, to = at(event);
          from = null;
          box.remove();
          // A tap or a slip is not a box: stay armed and wait for a real one.
          if (Math.abs(to.x - start.x) < 12 || Math.abs(to.y - start.y) < 12) return;
          const bounds = L.latLngBounds(map.containerPointToLatLng(start), map.containerPointToLatLng(to));
          setTimeout(done); // after the click that follows the release, so the map never sees it
          map.fitBounds(bounds);
        });
        sheet.addEventListener("pointercancel", interrupted);
        sheet.addEventListener("lostpointercapture", interrupted); // after a normal release there is nothing left to drop
      };
      button.addEventListener("click", (event) => {
        event.preventDefault();
        if (sheet) done(); else arm();
      });
      return bar;
    };
    control.addTo(map);
  }

  // The NWS forecast for the clicked spot, daily or hourly, fetched when it is opened.
  async _forecast(latlng, block, popup, refit) {
    const box = block.querySelector(".forecast");
    if (box.dataset.done || box.dataset.busy) return;
    box.dataset.busy = "yes";
    box.textContent = "Loading…";
    const { lat, lng } = latlng.wrap();
    try {
      const point = await getProperties(`https://api.weather.gov/points/${+lat.toFixed(4)},${+lng.toFixed(4)}`, 3600000);
      const near = point.relativeLocation?.properties;
      if (near) block.querySelector(".where").textContent = `near ${near.city}, ${near.state}`;
      box.textContent = "";
      box.dataset.done = "yes";
      const metric = this._hass.config.unit_system?.temperature === "°C";
      const zone = point.forecastZone?.split("/").pop() || "";
      const fromNws = (url) => async () => (await getProperties(url, 900000)).periods;
      const units = metric ? "?units=si" : "";
      let views;
      if (!WATER_ZONE.test(zone)) {
        views = [["Daily", fromNws(point.forecast + units)], ["Hourly", fromNws(point.forecastHourly + units)]];
      } else {
        const fromGrid = (label) => async () => gridPeriods(await getProperties(point.forecastGridData, 900000), point.timeZone, metric)[label];
        views = point.forecastGridData ? [["Daily", fromGrid("Daily")], ["Hourly", fromGrid("Hourly")]] : [];
        // The NWS text for the whole zone. The Great Lakes zones have none.
        if (!/^(L|SL)/.test(zone) || !views.length) views.push(["Marine", fromNws(`${point.forecastZone}/forecast`)]);
      }
      box.innerHTML = `${views.map(([label]) => `<button type="button">${label}</button>`).join("")}<div></div>`;
      const list = box.querySelector("div");
      const buttons = [...box.querySelectorAll("button")];
      let wanted = "";
      const show = async ([label, load]) => {
        wanted = label;
        buttons.forEach((button) => button.setAttribute("aria-pressed", button.textContent === label));
        list.textContent = "Loading…";
        try {
          const periods = await load();
          if (wanted !== label) return; // switched while this was loading
          list.innerHTML = label === "Marine"
            ? `<div class="dim">Zone ${esc(zone)}</div>${periods.slice(0, 8).map((p) => `<div class="period"><div><b>${esc(p.name)}</b><div class="dim">${esc(p.detailedForecast)}</div></div></div>`).join("")}`
            : periods.slice(0, label === "Hourly" ? 24 : 8).map((p) => this._period(p, label === "Hourly")).join("");
        } catch (err) {
          console.warn("forecast failed:", err);
          if (wanted === label) {
            list.textContent = label === "Marine" && err.status === 404
              ? "NWS has no marine text for these waters here. See weather.gov/marine." : "Could not load the forecast. Try again.";
          }
        }
        if (this._map?.hasLayer(popup)) refit();
      };
      buttons.forEach((button, i) => button.addEventListener("click", () => show(views[i])));
      show(views[0]);
    } catch (err) {
      console.warn("forecast failed:", err);
      box.textContent = err.message === "HTTP 404" ? "NWS has no forecast for this spot." : "Could not load the forecast. Close and open it to retry.";
    }
    delete box.dataset.busy;
    if (this._map?.hasLayer(popup)) refit();
  }

  _period(p, hourly) {
    const rain = p.probabilityOfPrecipitation?.value;
    // Hourly times are read straight from the stamp, so they show the forecast point's clock.
    const hour = Number(p.startTime.slice(11, 13));
    const day = new Date(`${p.startTime.slice(0, 10)}T12:00`).toLocaleDateString([], { weekday: "short" });
    const name = hourly ? `${day} ${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}` : p.name;
    return `<div class="period">${wxIcon(p, this._config.basemap === "dark")}<div><b>${esc(name)}</b> ${esc(p.temperature)}°${esc(p.temperatureUnit)}${rain ? `, ${esc(rain)}% precip` : ""}
      <div class="dim">${esc(p.shortForecast)}</div><div class="dim">Wind ${esc(p.windDirection)} ${esc(p.windSpeed)}${p.seas ? `, seas ${esc(p.seas)}` : ""}</div></div></div>`;
  }
}

customElements.define("nws-alert-map-card", NwsAlertMapCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: "nws-alert-map-card", name: "NWS Alert Map", description: "Active NWS alert polygons with hover and pop-up details" });
