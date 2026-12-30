/*
 * nws-alert-map-card: active NWS alerts drawn on a map, for Home Assistant.
 * Hover lists every alert under the pointer; click or tap anywhere for their full text and the forecast.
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
 */
const VERSION = "22"; // shown in the status line, to tell which file the browser loaded
const LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist/";

const EVENT_COLORS = {
  "Tornado Warning": "#ff0000",
  "Tornado Watch": "#ffff00",
  "Severe Thunderstorm Warning": "#ffa500",
  "Severe Thunderstorm Watch": "#db7093",
  "Flash Flood Warning": "#8b0000",
  "Flood Warning": "#00ff00",
  "Flood Watch": "#2e8b57",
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
};
const SEVERITY_COLORS = { Extreme: "#d50000", Severe: "#ff6d00", Moderate: "#ffc400", Minor: "#2979ff", Unknown: "#757575" };
const RANK = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1, Unknown: 0 };
// Filters for the background tiles only; alert shapes are drawn on a separate layer.
const BASEMAPS = { color: "none", gray: "grayscale(1)", dark: "grayscale(1) invert(1) brightness(0.85)" };

const CLICK_WAIT_MS = 300; // raise this for slower double-clickers
const zoneCache = new Map(); // zone URL -> promise of geometry

const colorFor = (p) => EVENT_COLORS[p.event] || SEVERITY_COLORS[p.severity] || "#757575";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// The clock where the alert is (NWS stamps each time with its UTC offset), plus the viewer's when it differs.
function when(s) {
  if (!s) return "unknown";
  const at = new Date(s);
  const clock = { hour: "numeric", minute: "2-digit" };
  const mine = at.toLocaleString([], { weekday: "short", ...clock });
  const m = /([+-])(\d\d):(\d\d)$/.exec(s);
  const offset = m ? (m[1] === "-" ? -1 : 1) * (m[2] * 60 + Number(m[3])) : 0;
  // No US area is on UTC, so a zero offset says nothing about local time.
  if (!offset || offset === -at.getTimezoneOffset()) return mine;
  const there = new Date(at.getTime() + offset * 60000);
  const theirs = there.toLocaleString([], { weekday: "short", ...clock, timeZone: "UTC" });
  return `${theirs} (${there.getUTCDay() === at.getDay() ? at.toLocaleTimeString([], clock) : mine} your time)`;
}

// Name the start only when it is still ahead, so tomorrow's watch doesn't read as in effect now.
function span(p) {
  const start = p.onset || p.effective;
  const from = Date.parse(start) > Date.now() ? `from ${when(start)} ` : "";
  return `${from}until ${when(p.ends || p.expires)}`;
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
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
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

// Forecast lookups, kept briefly so clicking around the same place doesn't ask NWS again.
const recent = new Map(); // URL -> { at, request }
function getProperties(url, keepMs) {
  const hit = recent.get(url);
  if (hit && Date.now() - hit.at < keepMs) return hit.request;
  const request = getJson(url).then((body) => body.properties);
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
    this._start();
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    this._timer = null;
  }

  getCardSize() {
    return this._config.height === "full" ? 12 : Math.ceil(this._config.height / 50) + 1;
  }

  _home() {
    const c = this._config;
    return [c.latitude ?? this._hass.config.latitude, c.longitude ?? this._hass.config.longitude];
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
    const L = await import(`${LEAFLET}leaflet-src.esm.js`);
    this._L = L;
    const root = this.shadowRoot || this.attachShadow({ mode: "open" });
    // "full": the card takes the window below the HA header and the map takes what the status bar leaves.
    const full = this._config.height === "full";
    root.innerHTML = `
      <style>
        ha-card { display:flex; flex-direction:column; overflow:hidden; ${full ? "height:calc(100vh - var(--header-height, 56px)); height:calc(100dvh - var(--header-height, 56px));" : ""} }
        #map { ${full ? "flex:1; min-height:0;" : `height:${Number(this._config.height)}px;`} isolation:isolate; }
        /* An arrow is easier to aim than the drag hand: use it over alerts, except mid-drag. */
        #map.pick { cursor:default; }
        #map.dragging { cursor:grabbing; }
        .leaflet-tile-pane { filter:${BASEMAPS[this._config.basemap] || "none"}; }
        #status { padding:6px 12px; font-size:13px; }
        #status.error { background:#b00020; color:#fff; }
        .leaflet-tooltip, .leaflet-popup-content { color:#111; font-size:13px; }
        .leaflet-tooltip { white-space:normal; width:max-content; max-width:280px; }
        .alert { border-left:6px solid; padding-left:8px; margin:6px 0; }
        .alert pre { white-space:pre-wrap; font:inherit; margin:6px 0 0; }
        .outlook { border-top:1px solid #ccc; margin-top:8px; padding-top:6px; }
        .dim { color:#555; }
        .forecast button { font:inherit; cursor:pointer; margin:6px 6px 4px 0; padding:3px 10px; border:1px solid #bbb; border-radius:4px; background:#fff; }
        .forecast button[aria-pressed="true"] { background:#111; border-color:#111; color:#fff; }
        .period { border-top:1px solid #ddd; padding:4px 0; }
      </style>
      <ha-card><div id="map"></div><div id="status">Loading alerts…</div></ha-card>`;

    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = `${LEAFLET}leaflet.css`;
    await new Promise((resolve, reject) => {
      css.onload = resolve;
      css.onerror = () => reject(new Error("could not load Leaflet CSS"));
      root.prepend(css);
    });

    const home = this._home();
    this._map = L.map(root.getElementById("map")).setView(home, this._config.zoom);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      referrerPolicy: "origin", // HA sends no referrer by default and OSM rejects that
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(this._map);
    this._shapes = L.layerGroup().addTo(this._map);
    L.circleMarker(home, { radius: 6, color: "#000", fillColor: "#fff", fillOpacity: 1, interactive: false }).addTo(this._map);
    this._tooltip = L.tooltip({ direction: "auto", offset: [12, 0] }); // opens toward the middle of the map
    this._map.on("mousemove", (e) => {
      // Over a button a click works the button, so don't offer the alert underneath it.
      if (e.originalEvent.target.closest?.(".leaflet-control")) return this._tooltip.remove();
      this._hover(e.latlng);
    });
    this._map.on("mouseout movestart", () => this._tooltip.remove());
    // Runs before Leaflet closes an open pop-up, so a click that only dismisses one stays a dismissal.
    let dismissing = false;
    this._map.on("preclick", () => { dismissing = Boolean(this._popupLayer && this._map.hasLayer(this._popupLayer)); });
    // A double-click starts out as a click, so wait a moment before answering one.
    this._map.on("click", (e) => {
      clearTimeout(this._click);
      if (!dismissing) this._click = setTimeout(() => this._popup(e.latlng), CLICK_WAIT_MS);
    });
    this._map.on("dblclick", () => clearTimeout(this._click));
    const container = this._map.getContainer();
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
      const query = area ? `area=${area}` : `point=${point}`;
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
      alerts.sort((a, b) => b.fromZones - a.fromZones || (RANK[a.p.severity] || 0) - (RANK[b.p.severity] || 0));
      this._alerts = alerts;
      this._draw();

      status.className = missing ? "error" : "";
      status.textContent =
        `${alerts.length} active alert${alerts.length === 1 ? "" : "s"} ${area ? `in ${area.replaceAll(",", ", ")}` : "at home"} · checked ${new Date().toLocaleTimeString()}` +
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
    for (const a of this._alerts) {
      if (!a.geometry) continue;
      const color = colorFor(a.p);
      this._L
        .geoJSON(a.geometry, {
          interactive: false,
          style: { color, weight: a.fromZones ? 1 : 3, dashArray: a.fromZones ? "4" : null, fillOpacity: a.fromZones ? 0.15 : 0.3 },
        })
        .addTo(this._shapes);
    }
    const bounds = this._L.geoJSON(this._alerts.filter((a) => a.geometry).map((a) => a.geometry)).getBounds();
    const fit = String(this._config.fit) === "true"; // accept true or "true"
    if (fit && !this._fitted && bounds.isValid()) {
      this._map.fitBounds(bounds);
      this._fitted = true;
    }
  }

  // Every alert whose shape covers the point, most severe first.
  _at({ lat, lng }) {
    return this._alerts.filter((a) => contains(a.geometry, lng, lat)).reverse();
  }

  _hover(latlng) {
    const hits = this._at(latlng);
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

  _popup(latlng) {
    const hits = this._at(latlng);
    this._tooltip.remove();
    const html = hits
      .map((a) => {
        const p = a.p;
        return `<div class="alert" style="border-color:${colorFor(p)}">
          <b>${esc(p.event)}</b> (${esc(p.severity)})<br>
          ${esc(when(p.onset || p.effective))} to ${esc(when(p.ends || p.expires))}<br>
          ${esc(p.headline)}<br><i>${esc(p.areaDesc)}</i>
          <details name="alert-text"><summary>Full text</summary>
          <pre>${esc(unwrap(p.description))}</pre><pre>${esc(unwrap(p.instruction))}</pre></details></div>`;
      })
      .join("");
    // Pass an element, not a string: update() would rebuild a string and close the section again.
    const content = document.createElement("div");
    // Same name as the alert texts, so opening one closes the others.
    content.innerHTML = `${html || "<div>No alerts drawn at this spot.</div>"}
      <div class="outlook"><div class="alert" style="border-color:#0aa2c0"><b>Outlook</b><br>
        <span class="dim where">NWS forecast for this spot</span>
        <details name="alert-text"><summary>Forecast</summary><div class="forecast"></div></details></div></div>`;
    // One width whatever is open, so only the height changes; a narrow card is limited by its own size.
    const width = Math.min(320, this._map.getSize().x - 60);
    const popup = this._L.popup({ minWidth: width, maxWidth: width, maxHeight: Math.max(200, this._map.getSize().y - 100) })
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
      if (!e.target.open) return;
      // Closing a long text above can carry the newly opened one off the top, so bring it back.
      const scroller = content.parentNode;
      const above = scroller.getBoundingClientRect().top - (e.target.closest(".alert") || e.target).getBoundingClientRect().top;
      if (above > 0) scroller.scrollTop -= above;
    }, true); // "toggle" does not bubble
    this._map.on("zoomend", refit);
    popup.once("remove", () => this._map.off("zoomend", refit));
    this._popupLayer = popup;
    const outlook = content.querySelector(".outlook details");
    outlook.addEventListener("toggle", () => {
      if (outlook.open) this._forecast(latlng, content.querySelector(".outlook"), popup, refit);
    });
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
      box.innerHTML = '<button type="button">Daily</button><button type="button">Hourly</button><div></div>';
      box.dataset.done = "yes";
      const list = box.querySelector("div");
      const buttons = [...box.querySelectorAll("button")];
      const metric = this._hass.config.unit_system?.temperature === "°C";
      let wanted = "";
      const show = async (label) => {
        wanted = label;
        buttons.forEach((button) => button.setAttribute("aria-pressed", button.textContent === label));
        list.textContent = "Loading…";
        const hourly = label === "Hourly";
        try {
          const url = hourly ? point.forecastHourly : point.forecast;
          const { periods } = await getProperties(url + (metric ? "?units=si" : ""), 900000);
          if (wanted !== label) return; // switched while this was loading
          list.innerHTML = periods.slice(0, hourly ? 24 : 8).map((p) => this._period(p, hourly)).join("");
        } catch (err) {
          console.warn("forecast failed:", err);
          if (wanted === label) list.textContent = "Could not load the forecast. Try again.";
        }
        if (this._map?.hasLayer(popup)) refit();
      };
      buttons.forEach((button) => button.addEventListener("click", () => show(button.textContent)));
      show("Daily");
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
    return `<div class="period"><b>${esc(name)}</b> ${esc(p.temperature)}°${esc(p.temperatureUnit)}${rain ? `, ${esc(rain)}% precip` : ""}
      <div class="dim">${esc(p.shortForecast)}</div><div class="dim">Wind ${esc(p.windDirection)} ${esc(p.windSpeed)}</div></div>`;
  }
}

customElements.define("nws-alert-map-card", NwsAlertMapCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: "nws-alert-map-card", name: "NWS Alert Map", description: "Active NWS alert polygons with hover and pop-up details" });
