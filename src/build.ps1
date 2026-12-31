# Builds ..\nws-alert-map-card.js (the file you install) from the source beside this script,
# with Leaflet 1.9.4 from .\leaflet\ inside it so the card loads no code from anywhere else.
# Edit src\nws-alert-map-card.js, never the built file, then run this.
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
function Read-Lf($name) { [IO.File]::ReadAllText((Join-Path $PSScriptRoot $name), $utf8).Replace("`r`n", "`n") }

$marker = '/* @leaflet */'
$card = Read-Lf 'nws-alert-map-card.js'
if (-not $card.Contains($marker)) { throw 'Leaflet marker not found in the source' }

# The card uses none of Leaflet's image-based pieces, so drop the references to image files.
$css = (Read-Lf 'leaflet\leaflet.css') -replace 'url\(images/[^)]*\)', 'none'
$js = (Read-Lf 'leaflet\leaflet.js') -replace '(?m)^//# sourceMappingURL=.*$', ''
$license = (Read-Lf 'leaflet\LICENSE').TrimEnd()

$bundle = @(
  '/*'
  'Leaflet 1.9.4 (https://leafletjs.com) is included below under this license.'
  ''
  $license
  '*/'
  '// Leaflet gets a private "exports" object, and noConflict() puts back any window.L.'
  'const Leaflet = (() => {'
  'const exports = {}, module = { exports };'
  $js.TrimEnd()
  'return exports.noConflict();'
  '})();'
  "const LEAFLET_CSS = $(ConvertTo-Json -InputObject $css -Compress);"
) -join "`n"

$out = Join-Path $PSScriptRoot '..\nws-alert-map-card.js'
[IO.File]::WriteAllText($out, $card.Replace($marker, $bundle.Replace("`r`n", "`n")), $utf8)
