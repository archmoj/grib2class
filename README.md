# grib2class
grib2 reader for JavaScript and node.js - runs in Node.js and in the
browser. It's a direct port of
[`grib2_solarchvision`](https://github.com/archmoj/grib2_solarchvision)'s
own `GRIB2CLASS` GRIB2 decoder (Processing/Java) to plain JavaScript - see
`grib2class.js`'s own header comment.

See [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) for acknowledgements and
thanks.

# Table of contents

-   [What is GRIB2?](#what-is-grib2)
-   [Installation](#installation)
    -   [As a dependency](#as-a-dependency)
    -   [From source (for development)](#from-source-for-development)
-   [Usage](#usage)
    -   [Browser usage](#browser-usage)
    -   [Options](#options)
    -   [Coordinate lookups (`getLonLat`/`getIxIy`)](#coordinate-lookups-getlonlatgetixiy)
-   [Station sampling (`ringSamples`)](#station-sampling-ringsamples)
    -   [Why `distRing=0`/`1`/`2` instead of a plain nearest point](#why-distring012-instead-of-a-plain-nearest-point)
-   [Bundled third-party code](#bundled-third-party-code)
-   [Supported GRIB2 formats](#supported-grib2-formats)
-   [Example renders](#example-renders)
    -   [Global models](#global-models)
    -   [CMC regional models](#cmc-regional-models)
    -   [NOAA/NCEP regional models](#noaancep-regional-models)
    -   [Great Lakes wave models](#great-lakes-wave-models)
-   [Testing](#testing)

------------------------------------------------------------------------

## What is GRIB2?
GRIB2 referred to the second edition of GRIB which is a file format for the storage and transport of gridded meteorological data, such as Numerical Weather Prediction model output. It is designed to be self-describing, compact and portable across computer architectures. The GRIB standard was designed and is maintained by the World Meteorological Organization.
[More info](https://weather.gc.ca/grib/what_is_GRIB_e.html)

## Installation

### As a dependency

```sh
npm install grib2class
```

### From source (for development)

#### Clone using SSH

```sh
git clone git@github.com:archmoj/grib2class.git
```

or

```sh
git clone git@github.com:archmoj/grib2class.git --depth 1
```

#### Clone using HTTPS

```sh
git clone https://github.com/archmoj/grib2class.git
```

or

```sh
git clone https://github.com/archmoj/grib2class.git --depth 1
```

#### Install dependencies

```sh
npm install
```

#### Lint

```sh
npm run lint
```

#### Run tests

```sh
npm test
```

(No separate build step - this is plain JavaScript, nothing to compile.
See "Testing" below for what `npm test` runs.)

## Usage

```js
var grib2class = require("grib2class");
var fs = require("fs");

var myGrid = new grib2class({
    numMembers: 1, // 1 for a deterministic model, 21+ for an ensemble (see "Options" below)
    log: false     // true to print every decoded GRIB2 section/field to the console
});

myGrid.parse(fs.readFileSync("./some-file.grib2"));

console.log(myGrid.Nx, myGrid.Ny);    // grid dimensions
console.log(myGrid.La1, myGrid.Lo1);  // first grid point's lat/lon
console.log(myGrid.DataValues);       // decoded data values, one array per ensemble member
```

`.parse(bytes)` accepts a `Buffer` (Node.js) or anything else `fileBytes`
can be indexed into like one. The snippet above works as-is for a GRIB2
file that doesn't use JPEG2000 or PNG packing; most of CMC/MSC's own
published grids use one or the other (see "Supported GRIB2 formats"
below) and need the matching decoder option instead. See
[`archmoj/opengrib2`](https://github.com/archmoj/opengrib2) for a
complete, working example - fetching a real `.grib2` file over HTTP,
parsing it with this exact API, and plotting the result with
[plotly.js](https://plotly.com/javascript/).

### Browser usage

`grib2class.js` has no Node-only dependency in its own parsing path -
`.parse(bytes)` already takes anything indexable like a `Buffer`, which
a browser `Uint8Array` satisfies - but it's published as plain
CommonJS (`module.exports = function GRIB2CLASS (...)`, no UMD/global
wrapper), so it needs a bundler (webpack, esbuild, Vite, browserify,
...) to resolve `require`/`import` in a real browser; it isn't a
drop-in `<script src="grib2class.js">`. `archmoj/opengrib2` is exactly
this, bundled and served as a static page - its own `opengrib2.js`
loads this package with a plain `require("grib2class")`, bundled into
`build/bundle.js` at build time.

This fetches a real GDPS file straight from
[CMC's MSC Datamart](https://eccc-msc.github.io/open-data/msc-data/nwp_gdps/readme_gdps-datamart_en/)
(the same URL pattern `test/download_grib2_samples.sh` in
`grib2_solarchvision` uses to pull this project's own GDPS test
fixture) and decodes it client-side:

```js
import grib2class from "grib2class";
import jpeg2000decoder from "grib2class/jpeg2000decoder";

// jpeg2000decoder.js's own Node-style `global.window = global` shim
// expects a `global`, which a bundler doesn't always provide in a
// browser build (unlike Node, where it's already a given) - this is
// the one-line fix, harmless whether or not a bundler already defined
// `global` itself.
window.global = window;

// GDPS publishes a new run at 00Z/12Z; forecast hour 000 of whichever
// just-passed run is used here, same {YYYYMMDD}/WXO-DD/model_gdps/15km/
// {HH}/{hhh}/{YYYYMMDD}T{HH}Z_MSC_GDPS_<param>_LatLon0.15_PT{hhh}H.grib2
// layout as every other CMC domain on Datamart.
function latestGdpsAirTempUrl () {
    var now = new Date();
    var run = now.getUTCHours() >= 12 ? 12 : 0;
    var yyyymmdd = now.toISOString().slice(0, 10).replace(/-/g, "");
    var hh = String(run).padStart(2, "0");
    var file = yyyymmdd + "T" + hh + "Z_MSC_GDPS_AirTemp_AGL-2m_LatLon0.15_PT000H.grib2";
    return "https://dd.weather.gc.ca/" + yyyymmdd + "/WXO-DD/model_gdps/15km/" + hh + "/000/" + file;
}

fetch(latestGdpsAirTempUrl())
    .then(function (response) { return response.arrayBuffer(); })
    .then(function (arrayBuffer) {
        var myGrid = new grib2class({ numMembers: 1, jpeg2000decoder: jpeg2000decoder });
        myGrid.parse(new Uint8Array(arrayBuffer));

        console.log(myGrid.Nx, myGrid.Ny);   // grid dimensions
        console.log(myGrid.getLonLat(0, 0)); // [lon, lat] of grid point (0,0)
    });
```

Two things worth knowing before reaching for this pattern in a real
page:

-   **Datamart doesn't set CORS headers**, so a plain cross-origin
    `fetch()` like the one above fails in a browser unless the page is
    served from `dd.weather.gc.ca` itself. `archmoj/opengrib2`'s own
    "all client-side" demo hits the same wall - it runs a small proxy
    server (`npm run proxy`) in front of Datamart specifically because
    of this.
-   **A run isn't published the instant its clock hour starts** - CMC
    needs real wall-clock time to compute and publish each run, so
    `latestGdpsAirTempUrl()`'s naive "most recent 00Z/12Z" guess can
    404 for a run that hasn't landed yet. A production fetcher needs to
    fall back to the previous run on a miss; see
    [`grib2_solarchvision`'s own "Fetching live forecast data reliably"
    section](https://github.com/archmoj/grib2_solarchvision#fetching-live-forecast-data-reliably)
    for the real retry/fallback logic this project's own Java port
    uses against the same Datamart URLs.

### Options

The object passed to `new grib2class(options)`:

| Option | Default | Meaning |
| --- | --- | --- |
| `numMembers` | `1` | Number of ensemble members to decode. `1` for a deterministic model; an ensemble product (e.g. CMC's GEPS/REPS, 21 members) needs the real member count here, or only the first member is read. |
| `log` | `false` | When `true`, prints every decoded GRIB2 section and field to the console as it's parsed - useful for inspecting an unfamiliar file, noisy for production use. |
| `jpeg2000decoder` | *(none)* | Needed whenever the GRIB2 file uses JPEG2000 compression (Data Representation Template 5.40) - which, in practice, is most of CMC/MSC's own published grids (confirmed directly: every sample file in `opengrib2`'s own `grib2/` folder needs it; `.parse()` throws without it on those). A function taking the raw JPEG2000 image bytes and returning decoded pixel data. This package bundles a ready-to-use one (see "Bundled third-party code" below) built on [OHIF's image-JPEG2000](https://github.com/OHIF/image-JPEG2000), because that decoder is not itself published to npm. |
| `pngdecoder` | *(none)* | Needed whenever the GRIB2 file uses PNG packing (Data Representation Template 5.41) - e.g. CMC's HRDPA/RDPA precipitation-analysis products. A function taking the raw PNG image bytes (Section 7's payload) and returning the decoded pixel data as a flat byte array, 3 bytes (R, G, B) per grid point, same layout as a decoded `BufferedImage`'s raster in `grib2_solarchvision`'s own Java port this was ported from. grib2class.js does not bundle a PNG decoder itself (same division of labor as `jpeg2000decoder` above, and for the same reason - keeping this package's own bundle small); any PNG decoder that returns bytes in that layout works (e.g. Node's `pngjs`, or the browser's own `<canvas>`/`ImageData` for a page already rendering the GRIB2 file's embedded PNG). |

### Coordinate lookups (`getLonLat`/`getIxIy`)

`ringSamples()` (below) is the right tool whenever you want an estimate
*at* an arbitrary coordinate, plus its real supporting grid points. For
a lighter-weight ask - "what's the real lon/lat of grid point (ix,iy)"
or "which grid index is closest to this coordinate," with no
interpolation and no ring machinery - the grid's own coordinate
transform is available directly:

```js
myGrid.parse(fs.readFileSync("./HRRR.grib2"));

console.log(myGrid.getLonLat(0, 0));        // [lon, lat] of grid point (0,0)

var ixIy = myGrid.getIxIy(-79.630833, 43.676667); // [ix, iy] (fractional - not rounded or snapped)
var ix = Math.round(ixIy[0]);
var iy = Math.round(ixIy[1]);
console.log(myGrid.DataValues[0][iy * myGrid.Nx + ix]); // nearest grid point's raw value
```

`getIxIy`'s own input is forgiving regardless of projection - pass
longitude in either -180..180 or native 0-360 and it normalizes
internally (the same `(lon + 180) % 360 + 180`-style domain fix
`grib2_solarchvision`'s own `Grib2Projection.java` uses), which is why
the Toronto example above can pass a plain -79.630833 straight in even
though HRRR's own `Lo1`/`Lo2` are stored in 0-360.

`getLonLat`'s *output* convention is uniform across every projection
type: always -180..180, regardless of what convention a grid's own
`Lo1`/`Lo2` happen to be stored in. Plain Lat/Lon (`TypeOfProjection
0`), Rotated Lat/Lon (`1`), Mercator (`10`), Polar Stereographic
(`20`), and Lambert Conformal (`30`) all end with the same explicit
`lon = (lon + 360) % 360; if (lon > 180) lon -= 360;` fold (plain
Lat/Lon and Rotated Lat/Lon used to differ here - see
`grib2_solarchvision`'s own
[`test/grib2_cross_decoder_agreement.md`](https://github.com/archmoj/grib2_solarchvision/blob/master/test/grib2_cross_decoder_agreement.md)
and
[`Grib2ProjectionTest.java`](https://github.com/archmoj/grib2_solarchvision/blob/master/app/src/test/java/grib2_solarchvision/Grib2ProjectionTest.java)
for why -180..180 was picked as the one convention for both). One
exact-boundary case worth knowing: the fold maps both +180 and -180
input to +180 output, never -180, since `(lon + 360) % 360` sends -180
to 180 and the `lon > 180` test then leaves it there.

## Station sampling (`ringSamples`)

Decoding a grid is step one; most real uses actually want the forecast
*at a named place* - a city, an airport, a project site - not the raw
grid. `ringSamples()` is a direct JSON port of `grib2_solarchvision`'s
own station-sampling export (`App.exportRunSamplesXML` /
`Grib2RingSelection` / `Grib2Geodesy` - see
[`ringSamples.js`](ringSamples.js)'s own header comment for the full
provenance), scoped to one already-parsed grid:

```js
var grib2class = require("grib2class");
var ringSamples = require("grib2class/ringSamples");
var fs = require("fs");

var myGrid = new grib2class({ numMembers: 1 });
myGrid.parse(fs.readFileSync("./HRRR.grib2"));

var result = ringSamples(myGrid, {
    name: "Toronto Pearson",
    lat: 43.676667,
    lon: -79.630833,
    km: -1 // 0 = nearest/interpolated point only; -1 = that plus its
            // 4 real grid-adjacent neighbors; >0 = also a true circle
            // of 8 points at that km radius (deterministic grids only)
});

console.log(result.samples); // [{ lon, lat, distKm, distRing, member, value, ... }, ...]
```

The first argument to `ringSamples()` is an already-parsed grid (just
`myGrid` - no separate `options` object); the second is the station
request, `{ name, lat, lon, km }`. A third, optional `options` argument
takes `{ members: [...] }` to sample only specific ensemble member
indices rather than every member `grid.DataValues` holds - useful for
an ensemble product (GEPS/REPS) when you only want, say, the control
member rather than all 21:

```js
ringSamples(myGrid, { name: "Toronto", lat: 43.676667, lon: -79.630833, km: 0 }, { members: [0] });
```

The full return shape:

```js
{
    name: "Toronto Pearson",
    latitude: 43.676667,
    longitude: -79.630833,
    notes: {
        distAngle: "degrees clockwise from true north (N=0 E=90 S=180 W=270) - bearing from the requested point to this sample",
        distRing: "0 = nearest/interpolated point, 1 = grid-adjacent, 2 = circle around the requested point at the requested km radius"
    },
    samples: [
        { lon: -79.63, lat: 43.68, distKm: 0, distRing: 0, member: 0, value: 276.29 },
        { lon: -79.64, lat: 43.66, distKm: 1.8, distRing: 1, member: 0, value: 275.88, distAngle: 214.3 },
        // ... one entry per ring point actually inside the grid, per requested member
    ]
}
```

`notes` is the JSON analog of `grib2_solarchvision`'s own
self-describing `<field>` elements in its XML output (see that
project's own
[Output format](https://github.com/archmoj/grib2_solarchvision#output-format)
section) - so a consumer of `result.samples` never has to come back to
this README to interpret `distAngle`/`distRing`. `distAngle` is present
only on `distRing > 0` samples (ring0 has no meaningful bearing to
report - it *is* the requested point), and `snapped: true` is present
only on a `distRing: 0` sample that landed exactly on a real vertex
(within `GRID_SNAP_EPSILON_KM`) rather than being bilinearly
interpolated.

### Why `distRing=0`/`1`/`2` instead of a plain nearest point

Point queries against a raw GRIB2 file - `codes_grib_find_nearest` in
eccodes, `gdallocationinfo` in GDAL, `wgrib2 -lon` - all default to a
single nearest-grid-point lookup, not an interpolated estimate. That's
the right default *for them*: a format-agnostic tool has to stay
correct for grids this package never has to worry about (reduced
Gaussian grids, unstructured meshes, dozens of projections), where "the
4 corners surrounding this point" isn't always even well-defined, and
for fields where interpolation is actively wrong - a precipitation-type
code, a land/sea mask, anything with a bitmap marking real gaps in
coverage, where blending a real value into a masked or categorical
neighbor produces a number that was never meaningful. All three *can*
interpolate (eccodes' `npoints=4`, GDAL's `gdalwarp` resampling,
wgrib2's regridding modes) - it's just opt-in, not the default, because
none of them can assume it's correct for whatever grid or field happens
to be at hand.

`ringSamples()` takes the opposite, narrower-is-safer bet, and can:
this package (like the Java decoder it ports) only ever has to get
bilinear-in-index-space interpolation right for the specific small set
of projections `getLonLat`/`getIxIy` implement, so it's always
well-defined for a station coordinate, and `distRing=0` can report it
directly instead of leaving every caller to re-derive it from raw
points themselves - without giving up the honest "real nearest value"
the generic tools default to:

- **`distRing: 0`** - the derived estimate at the requested coordinate:
  the real snapped vertex when the station sits within
  `GRID_SNAP_EPSILON_KM` (1 m) of one, or a bilinear blend of the 4
  surrounding real grid points otherwise - never a blind average across
  a masked/missing neighbor, since those 4 points are the same real,
  in-bounds corners reported at `distRing: 1`.
- **`distRing: 1`** - those same 4 real, un-interpolated corner values
  (`km: -1` stops here) - the provenance for `distRing: 0`'s own
  estimate, and, independently, an unambiguous value any other GRIB2
  decoder can be checked against, since reading one real grid point
  leaves nothing open to interpretation.
- **`distRing: 2`** (deterministic grids only, `km > 0`) - the same idea
  extended outward to the full requested-radius circle, for callers
  wanting the local spread around a point rather than just its center.

One call therefore returns both the number most callers actually want
and the raw data it was built from, rather than forcing a choice
between a single real value with no interpolation or an interpolated
estimate with no record of what fed it. This is checked against
reality, not just asserted: `grib2_solarchvision`'s own
[`test/grib2_cross_decoder_agreement.md`](https://github.com/archmoj/grib2_solarchvision/blob/master/test/grib2_cross_decoder_agreement.md)
runs this exact package (pinned at the version in this repo's own
`package.json`) live against real `HRDPS.grib2`/`HRRR.grib2` files,
confirming every `distRing: 1` corner it reports matches eccodes, GDAL,
and wgrib2 independently decoding the same file, and that its
`distRing: 0` bilinear estimate matches that same Java decoder's own,
separately-written interpolation of those verified corners.

## Bundled third-party code

`jpeg2000decoder.js` - a real, ready-to-use `jpeg2000decoder` option (see
the table above) - is built on
[OHIF's image-JPEG2000](https://github.com/OHIF/image-JPEG2000), a JPX
codec derived from Mozilla's pdf.js. It's vendored unminified at
`vendor/jpeg2000/jpx.js` and published as part of this package (not just
used for this repo's own tests), because that decoder is not itself
published to npm - without it, anyone decoding a real
JPEG2000-packed GRIB2 file would have to go find and vendor a working
decoder themselves, exactly as this package now does for you.

```js
var grib2class = require("grib2class");
var jpeg2000decoder = require("grib2class/jpeg2000decoder");
var fs = require("fs");

var myGrid = new grib2class({ numMembers: 1, jpeg2000decoder: jpeg2000decoder });
myGrid.parse(fs.readFileSync("GDPS.grib2"));
```

`vendor/jpeg2000/jpx.js` is Copyright 2012 Mozilla Foundation, licensed
under the Apache License, Version 2.0 (full text in that file's own
header) - a different license than the MIT license covering the rest of
this package; see `license.md`.

## Supported GRIB2 formats

Verified directly against `grib2class.js`'s own section-decoding code
(not assumed) - the grid types (Section 3) and packing types (Section 5,
"Data Representation Template") it switches on:

| Supported | Not supported |
| --- | --- |
| Grid: Lat/Lon (Template 3.0), Rotated Lat/Lon (3.1), Mercator (3.10), Polar Stereographic (3.20), Lambert Conformal (3.30) | Grid: Gaussian / rotated / stretched Gaussian (3.40-3.42), and any other grid template |
| Packing: Simple (5.0), Complex (5.2), Complex + spatial differencing (5.3), JPEG2000 (5.40, via `jpeg2000decoder`), PNG (5.41, via `pngdecoder`) | Packing: CCSDS recommended lossless compression (5.42), and any other packing template |

`grib2_solarchvision`'s own Java `GRIB2CLASS` additionally has a working
CCSDS (5.42) decode path (via `LibAec`/`AecStream`, a native JNA binding);
that one hasn't been ported here. Whether any specific real-world
producer's files (e.g. ECMWF's IFS) actually need that path to decode is
not confirmed in this repo - no IFS sample file or live-data fetch was
available to check against when this table was written, only the source
code's own supported/unsupported list above.

Mercator (3.10) support is checked three ways. `test/grib2Projection.test.js`'s
`REAL_CORNERS` table includes REFS-HI (321x225) and REFS-PR (544x310),
real downloaded GRIB2 files (`test/download_grib2_samples.sh` in
`grib2_solarchvision`, 2026-12-13 runs) - the same real-geometry corner
check every other supported grid type gets. Mercator also has its own
focused byte-offset unit test (`test/grib2Projection.test.js`, against a
small eccodes-synthesized 10x8 fixture) and a real-world-point check
(`test/grib2MercatorProjection.test.js`, against REFS-HI's own
independently-known grid parameters and a reference point near Hawaii).
That last one caught a real bug an eccodes-only check had missed
(eccodes' Mercator geoiterator ignores scanning-mode flags for
freshly-synthesized grids, so it never exercised REFS-HI's actual
ScanX/ScanY combination): an earlier version of this projection's math
put that same real point 5 degrees of latitude off. It only implements
the `Orientation = 0` case (the grid's i axis running due east-west),
which is what every real Mercator GRIB2 product checked while building
this (regional marine/wave models) actually uses.
`grib2_solarchvision`'s own Java port implements the same Mercator
support, validated the same way.

## Example renders

Real output from `test/imageRenderSamples.test.js` (see "Testing"
below) - each domain's own real sample file in `test/grib2_samples/`,
decoded with this library and plotted with `test-support/basicPlotRender.js`'s
small red/white/blue colorscale, one pixel per grid point, at full
native resolution. Click a thumbnail for the full-size original. Each
one also doubles as a pixel-perfect regression baseline - see
[`test/image/README.md`](test/image/README.md).

### Global models

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GDPS.render.png" width="390"></a><br><sub>GDPS</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GDWPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GDWPS.render.png" width="390"></a><br><sub>GDWPS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GEFS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GEFS.render.png" width="390"></a><br><sub>GEFS</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GEPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GEPS.render.png" width="390"></a><br><sub>GEPS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GFS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GFS.render.png" width="390"></a><br><sub>GFS</sub></td>
<td></td>
</tr>
</table>

### CMC regional models

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRDPA.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRDPA.render.png" width="390"></a><br><sub>HRDPA</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRDPS.render.png" width="390"></a><br><sub>HRDPS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDPA.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDPA.render.png" width="390"></a><br><sub>RDPA</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDPS.render.png" width="390"></a><br><sub>RDPS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDWPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDWPS.render.png" width="390"></a><br><sub>RDWPS</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REPS.render.png" width="390"></a><br><sub>REPS</sub></td>
</tr>
</table>

### NOAA/NCEP regional models

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRRR.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRRR.render.png" width="390"></a><br><sub>HRRR</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RAP.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RAP.render.png" width="390"></a><br><sub>RAP</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REFS-AK.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REFS-AK.render.png" width="390"></a><br><sub>REFS-AK</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REFS-CONUS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REFS-CONUS.render.png" width="390"></a><br><sub>REFS-CONUS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RRFS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RRFS.render.png" width="390"></a><br><sub>RRFS</sub></td>
<td></td>
</tr>
</table>

### Great Lakes wave models

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Erie.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Erie.render.png" width="390"></a><br><sub>Lake Erie</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Huron-Michigan.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Huron-Michigan.render.png" width="390"></a><br><sub>Lake Huron-Michigan</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Ontario.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Ontario.render.png" width="390"></a><br><sub>Lake Ontario</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Superior.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Superior.render.png" width="390"></a><br><sub>Lake Superior</sub></td>
</tr>
</table>

## Testing

```sh
npm test
```

runs the unit test suite (`test/*.test.js`) with Node's own built-in
test runner (`node --test` - no external test framework dependency).
[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs this same
command (plus `npm run lint`) on every push and pull request.
[`.github/workflows/image-tests.yml`](.github/workflows/image-tests.yml)
runs the same suite again and uploads the 21 real-sample renders from
`test/image/baseline/` (see `test/image/README.md`) as a downloadable
`grib2_samples-renders` artifact on the run's own Summary page - and, on
a failure, the mismatched renders and their diffs as a separate
`grib2_samples-diffs` artifact for review.

- `test/numericDecodeHelpers.test.js` covers the small byte/bit-level
  decode helpers (`uNumX2`/`sNumX2`/`uNumX4`/... - the same functions,
  same names, as `grib2_solarchvision`'s own `Grib2NumericCodec.java`) in
  isolation. They're pure and exported separately under `.testHelpers`
  specifically so they can be tested directly, without needing a whole
  GRIB2 file - including a real, previously-undetected bug these tests
  confirm is now fixed (`uNumX8`, used to decode a GRIB2 message's own
  length in Section 0, silently produced the wrong value for any message
  needing more than 32 bits to express its length, as this project
  re-published to npm, before this test's own write-up was added).
- `test/ringSamples.test.js` covers `ringSamples()` (see
  [Station sampling](#station-sampling-ringsamples) above) at three
  levels: the geodesy helpers (`distanceKm`/`destinationPoint`/
  `bearingBetween`), checked against the same independently-known
  reference values `grib2_solarchvision`'s own `Grib2GeodesyTest.java`
  uses rather than re-derived here, so the two stay numerically
  comparable; `ringPointCount`/`wantsRing1`/`wantsRing2` against
  `Grib2RingSelection.java`'s own doc-comment table; and a full
  `ringSamples()` integration run against a real GFS sample file,
  covering both the snapped (station exactly on a vertex) and
  bilinear (station between vertices) branches across all three `km`
  regimes (`0`, `-1`, `>0`).
- `test/parseIntegration.test.js` covers the real public API,
  `new grib2class(options).parse(bytes)`, end to end, against three
  fixtures in `test/resources/`:
  - `simple-packing-ramp-496pts.grib2` - a real GRIB2 message (not
    hand-built), the same fixture `grib2_solarchvision`'s own
    `Grib2DecodeTest.java` uses, generated with ecCodes and
    independently verified against a standalone Python unpacker. This
    is the first test in this repo to decode a real file end to end.
  - `png-template41-synthetic-496pts.grib2` - built from the fixture
    above by flipping only Section 5's packing-template field to PNG
    (5.41) and zeroing its scale/reference fields, everything else
    (grid, bitmap, section lengths) left as the real, valid message it
    came from. Decoded here with a stub `pngdecoder` that returns fixed
    bytes, by design - this isolates the new PNG decode path's own
    wiring (Section 7 extraction, the hand-off to `options.pngdecoder`,
    the 24-bit RGB-to-value assembly - all this project's own code)
    from any particular PNG library's own behavior.
  - `png-template41-real-codec-496pts.grib2` - also derived from the
    simple-packing fixture, but with Section 7 replaced by an *actual*
    PNG file, encoded for real with [`pngjs`](https://www.npmjs.com/package/pngjs)
    (pure JavaScript, a test-only `devDependency`), with Section 7's own
    length field and Section 0's total-message-length field recomputed
    to match, as a real GRIB2 producer's would be. Decoded here with
    `test-support/pngjsDecoder.js`, a real `pngdecoder` implementation -
    so this is a genuine PNG encode -> embed -> decode round trip
    through this project's own code, not a stub.
- `test/imageRender.test.js` renders the fixtures above into an
  actual image (the PNG-template fixtures with both the stub and the
  real `pngjsDecoder`), via the headless [`canvas`](https://www.npmjs.com/package/canvas)
  package (a test-only `devDependency` - never a dependency of
  `grib2class.js` itself) and `test-support/basicPlotRender.js`, adapted
  from [`archmoj/opengrib2`](https://github.com/archmoj/opengrib2)'s own
  `basic_plot.js` (its simpler, non-`plotly.js` rendering example - see
  that repo's `README.md` for both). This is a second, independent check
  on top of `parseIntegration.test.js`'s direct `DataValues` assertions:
  it catches a decode bug (e.g. a transposed grid, or values landing on
  the wrong point) that happened to preserve array length and dtype and
  so would still pass a purely numeric check. Each test also writes its
  rendered PNG into `test/resources/` as a committed reference image, to
  actually look at.

```sh
npm run lint
```

runs ESLint against `.eslintrc`'s own rules (notably `ecmaVersion: 5` -
this codebase intentionally sticks to ES5 syntax: `var`, plain `function`
expressions, no arrow functions/`const`/`let`/template literals).

