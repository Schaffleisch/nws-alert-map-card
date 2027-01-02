# NWS Alert Map card

A Home Assistant dashboard card that draws active National Weather Service alerts on a map for the Home Assistant home location's state and selected others. Hover to list the alerts covering a spot, click or tap anywhere for the full text or the local forecast.

![Every active alert across California and Nevada, warnings drawn boldly over watches and advisories](images/overview.webp)

<table>
  <tr>
    <th width="33%">Every alert at a spot, worst first</th>
    <th width="33%">The full NWS text</th>
    <th width="33%">The local forecast</th>
  </tr>
  <tr valign="top">
    <td><img src="images/alert-list.webp" alt="Pop-up listing a Flash Flood Warning, two watches and a Flood Advisory, each with its times"></td>
    <td><img src="images/full-text.png" alt="The same pop-up with the Flash Flood Warning text opened"></td>
    <td><img src="images/forecast.png" alt="Daily forecast for the clicked spot, with weather icons"></td>
  </tr>
</table>

Click any picture to enlarge it.

It reads `api.weather.gov` directly, so it needs no integration, account or API key. It covers the United States and its territories.

It updates itself: new, changed and expired alerts appear and disappear without reloading the page, showing only the current version of each.

**Unofficial, and not for life-safety decisions.** Provided as is, with no support promised. MIT license. The forecast icons are from [Material Design Icons](https://pictogrammers.com/library/mdi/) by Pictogrammers, Apache 2.0.

## Install

### With HACS (the Marketplace in newer releases)

1. Open HACS and search for **NWS Alert Map**.
2. Download it, then reload your browser.

**Not in the search results?** Open **⋮ → Custom repositories**, paste this repository's address, choose the type **Dashboard**, and search again.

### By hand

1. Copy `nws-alert-map-card.js` to `/config/www/`.
2. **Settings → Dashboards → ⋮ → Resources → Add resource**: URL `/local/nws-alert-map-card.js?v=1`, type **JavaScript module**.
3. Hard-refresh the browser.

## Add the card

Edit a dashboard, choose **Add card** and pick **NWS Alert Map**. The visual editor covers every option. In YAML:

```yaml
type: custom:nws-alert-map-card
area: OK,TX     # optional: leave out to show the state your home is in
height: 500
```

| Option | Default | Meaning |
|---|---|---|
| `area` | your home's state | State codes, e.g. `OK` or `OK,KS,TX`. Set it to add neighboring states. |
| `fit` | `false` | The map stays centered on home. `true` zooms to fit all alerts instead. |
| `zoom` | `7` | Starting zoom level. |
| `latitude`, `longitude` | your Home Assistant location | Home point. |
| `basemap` | `color` | `color`, `gray` or `dark`. `dark` also darkens the pop-ups and map controls. Alert colors are not affected. |
| `height` | `450` | Pixels, or `full` to fill a Panel view. |
| `refresh` | `120` | Seconds between updates (minimum 30). |
| `stations` | `true` | Weather station pins once you zoom in (level 8 or closer). Click one for current conditions. In the editor: **Weather stations**. |
| `marine` | `false` | Also show alerts for the waters off your states. NWS groups these broadly: the whole West Coast is one area. In the editor: **Marine alerts**. |
| `warnings`, `watches`, `advisories`, `statements` | `true` | `false` hides that class of alert (`statements` covers statements and everything else). The status line counts what is hidden, and the pop-up names it. |
| `return_home` | none | Minutes without a touch before a moved map goes back home. Without it the map stays where you leave it. |

The map remembers where you moved it, even if the dashboard reloads. The house button takes it home. With a mouse, the box button under it zooms to a rectangle you drag. On touch screens the zoom and box buttons are hidden: pinch instead.

## Reading the map

- **Click or tap anywhere:** the alerts there, each with its **Full text**, and an **Outlook**, the daily or hourly NWS forecast for that spot. Open whichever you want. A **long press or right-click** opens the same pop-up with the forecast already open.
- **Over water:** NWS has no point forecast there, so the Outlook is summarized from its raw grid data, with sea height, plus the NWS marine zone text where there is one.
- **Station pins:** zoom in to see them. Click one for current conditions; long press or right-click adds the forecast.
- **Faint fill:** the alert is not in effect yet.
- **Halo:** a warning issued, extended or enlarged in the last 30 minutes that you haven't opened. It glows in the alert's own color, pulses for a minute, and clicking it clears it. The pop-up marks that alert New or Updated, with the time, and blinks its color bar.
- **Solid outline:** a polygon NWS drew for that alert.
- **Dashed outline:** the alert has no polygon, so the card draws the whole forecast or county zones it names. That covers most watches and advisories, and some warnings too. The style shows where the shape came from, not how serious the alert is.
- **Amber outline:** a public safety alert (Child Abduction Emergency, which is an AMBER Alert, or Blue Alert), drawn as one band with a dash-dot line round the whole area, without county lines. It appears only for states in `area`.
- **Red status bar:** an update failed or a shape could not be loaded. Do not treat the map as current.

## Building

`nws-alert-map-card.js` is built from `src/nws-alert-map-card.js` and the Leaflet files in `src/leaflet/`. Edit the source, then run `src/build.ps1` in PowerShell.

## What it contacts

Your browser connects directly to `api.weather.gov` (alerts, zone shapes, the station list, and the forecast or station report for what you click) and `tile.openstreetmap.org` (background map). OpenStreetMap sees the address you use to reach Home Assistant, because it rejects requests that send none. The Leaflet 1.9.4 map library is built into the card (BSD 2-Clause license, included in the file), so no code is loaded from another server.

## Don't rely on this alone

It depends on power, internet, Home Assistant and the NWS service all being up. Keep Wireless Emergency Alerts on and, for overnight tornado warnings, a NOAA Weather Radio.
