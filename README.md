# grib2class
grib2 reader for JavaScript and node.js - runs in Node.js and in the
browser. It's a direct port of
[`grib2_solarchvision`](https://github.com/archmoj/grib2_solarchvision)'s
own `GRIB2CLASS` GRIB2 decoder (Processing/Java) to plain JavaScript - see
`grib2class.js`'s own header comment.

**[Live demo](https://archmoj.github.io/grib2class/)** - decodes and
renders a real GRIB2 file entirely client-side, no server or build step;
pick from 21 bundled model domains (including ECMWF's IFS, CCSDS-packed)
or upload your own `.grib2` file. On
an ensemble domain (GEPS, REPS), hovering a point shows 9 representative
values alongside every raw member value - a port
(`computeNormals`, in [`postprocess.js`](postprocess.js)) of
[`solarchvision_bim`](https://github.com/archmoj/solarchvision_bim)'s own
`NORMAL()` (`normal.pde`), the same 9-statistic summary that platform
uses to pick a single representative day from a climate ensemble,
including three rank-weighted statistics of its own invention -
"Leaning Low", "Well-tempered", and "Leaning High" - alongside the usual
min/max/average and percentiles.

[![Screenshot of the live demo: HRDPS temperature rendered as a flat
grid-indexed plot alongside an orthographic globe, with the local
view's own window outlined on the
globe](https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/docs/images/demo-screenshot.png)](https://archmoj.github.io/grib2class/)

Validated two ways rather than trusted on its own: [137 unit and
pixel-level image-regression tests](test/README.md) against real sample
files spanning every supported packing and projection, and - in its
sibling project [`grib2_solarchvision`](https://github.com/archmoj/grib2_solarchvision)
(this decoder's original Java implementation) - cross-checked against
four independent GRIB2 decoders (eccodes, GDAL, wgrib2, Unidata's
netCDF-Java), not just against itself. That discipline has already
caught real bugs, including a GRIB2 Section 1 byte-offset mistake
(`TypeOfData` silently reading the same octet as `ProductionStatusOfData`)
that no amount of staring at plausible-looking output would have found.

See [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) for acknowledgements and
thanks.

# Table of contents

-   [What is GRIB2?](#what-is-grib2)
-   [Installation](#installation)
-   [Usage](#usage)
    -   [Browser usage](#browser-usage)
    -   [Options](#options)
    -   [Coordinate lookups (`getLonLat`/`getIxIy`)](#coordinate-lookups-getlonlatgetixiy)
-   [Example renders](#example-renders)
    -   [Global models](#global-models)
    -   [CMC regional models](#cmc-regional-models)
    -   [NOAA/NCEP regional models](#noaancep-regional-models)
    -   [Great Lakes wave models](#great-lakes-wave-models)
    -   [Ensemble, global, regional and high-resolution forecasts](#ensemble-global-regional-and-high-resolution-forecasts)
    -   [Multiple lakes in one local view](#multiple-lakes-in-one-local-view)
-   [Station sampling (`ringSamples`)](#station-sampling-ringsamples)
    -   [Why `distRing=0`/`1`/`2` instead of a plain nearest point](#why-distring012-instead-of-a-plain-nearest-point)
-   [Post-processing and visualization (`postprocess`)](#post-processing-and-visualization-postprocess)
-   [Describing a decoded grid (`describe`)](#describing-a-decoded-grid-describe)
-   [Deriving wind speed/direction (`windDerive`)](#deriving-wind-speeddirection-windderive)
-   [Bundled third-party code](#bundled-third-party-code)
-   [Supported GRIB2 formats](#supported-grib2-formats)
-   [grib2_solarchvision: the fuller pipeline this was ported from](#grib2_solarchvision-the-fuller-pipeline-this-was-ported-from)
-   [From source (for development)](#from-source-for-development)
-   [Testing](#testing)

------------------------------------------------------------------------

## What is GRIB2?
GRIB2 referred to the second edition of GRIB which is a file format for the storage and transport of gridded meteorological data, such as Numerical Weather Prediction model output. It is designed to be self-describing, compact and portable across computer architectures. The GRIB standard was designed and is maintained by the World Meteorological Organization.
[More info](https://weather.gc.ca/grib/what_is_GRIB_e.html)

## Installation

```sh
npm install grib2class
```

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

This package is published as plain CommonJS, but ES6 `import` works
against it too, with no extra build step - Node's own CommonJS/ESM
interop handles it:

```js
import grib2class from "grib2class";
import fs from "fs";

var myGrid = new grib2class({ numMembers: 1, log: false });
myGrid.parse(fs.readFileSync("./some-file.grib2"));
```

(This applies to every `require(...)` example in this README, `grib2class/ringSamples`/
`grib2class/jpeg2000decoder`/`grib2class/ccsdsDecoder`/`grib2class/postprocess`/
`grib2class/describe`/`grib2class/windDerive`/`grib2class/countGribMessages` included -
swap `require("x")` for `import x from "x"`, or `import { y, z } from "x"` for the named
exports those subpaths publish, e.g. `import { computeRatios } from "grib2class/postprocess"`.)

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
wrapper), so it needs a bundler to resolve `require`/`import`, or a
prebuilt bundle, to run in a real `<script>` tag.

As of v2.0.0, this package ships exactly that prebuilt bundle, built at
publish time with [esbuild](https://esbuild.github.io/) from
`grib2class.js` and its existing `require()` chain - no separate
`<script>` tags for `ringSamples`/`jpeg2000decoder`/`ccsdsDecoder`/their
own dependencies, just one file and one global:

```html
<script src="https://unpkg.com/grib2class@2/dist/grib2class.browser.js"></script>
```

(`dist/grib2class.browser.min.js` alongside it is the minified build.
Pin a specific version, e.g. `grib2class@2.0.0`, for anything other
than local experimentation - `@2` always resolves to the newest 2.x.)

`ringSamples`/`jpeg2000decoder`/`ccsdsDecoder`/`postprocess`/`describe`/
`windDerive`/`countGribMessages` - published as their own
`require("grib2class/ringSamples")`/`require("grib2class/jpeg2000decoder")`/
`require("grib2class/ccsdsDecoder")`/`require("grib2class/postprocess")`/
`require("grib2class/describe")`/`require("grib2class/windDerive")`/
`require("grib2class/countGribMessages")` subpaths for Node, see "Options",
["Why `distRing=0`/`1`/`2`..."](#why-distring012-instead-of-a-plain-nearest-point),
["Post-processing and visualization"](#post-processing-and-visualization-postprocess)
and ["Deriving wind speed/direction"](#deriving-wind-speeddirection-windderive)
below - have no subpath to reach from a single `<script>`-tag global, so
they're attached directly to the constructor instead, the same way in
both environments: `grib2class.ringSamples`/`grib2class.jpeg2000decoder`/
`grib2class.ccsdsDecoder`/`grib2class.postprocess`/`grib2class.describe`/
`grib2class.windDerive`/`grib2class.countGribMessages`.
(Node gets this too, purely additively - `require("grib2class").ringSamples`
works there as well, alongside the existing subpath require, not instead
of it.)

This fetches a real GDPS file straight from
[CMC's MSC Datamart](https://eccc-msc.github.io/open-data/msc-data/nwp_gdps/readme_gdps-datamart_en/)
(the same URL pattern `test/download_grib2_samples.sh` in
`grib2_solarchvision` uses to pull this project's own GDPS test
fixture) and decodes it client-side, script tag only, no bundler, no
build step of your own:

```html
<script src="https://unpkg.com/grib2class@2/dist/grib2class.browser.js"></script>
<script>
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
        var myGrid = new grib2class({ numMembers: 1, jpeg2000decoder: grib2class.jpeg2000decoder });
        myGrid.parse(new Uint8Array(arrayBuffer));

        console.log(myGrid.Nx, myGrid.Ny);   // grid dimensions
        console.log(myGrid.getLonLat(0, 0)); // [lon, lat] of grid point (0,0)

        var samples = grib2class.ringSamples(myGrid, { lat: 43.6766, lon: -79.6306 }, 0);
        console.log(samples);
    });
</script>
```

Already have your own bundler (webpack, esbuild, Vite, browserify, ...)
instead of a plain `<script>` tag? `import`/`require` the package
directly the same way Node does - `grib2class.js` bundles cleanly as
part of your own app (`archmoj/opengrib2` does exactly this: its own
`opengrib2.js` loads this package with a plain `require("grib2class")`,
bundled into `build/bundle.js` at build time) - the prebuilt
`dist/grib2class.browser.js` above is only needed for the no-bundler,
plain-`<script>`-tag case.

Two things worth knowing before reaching for this pattern in a real
page, prebuilt bundle or your own:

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
| `pngdecoder` | *(none)* | Needed whenever the GRIB2 file uses PNG packing (Data Representation Template 5.41) - e.g. CMC's HRDPA/RDPA precipitation-analysis products. A function taking the raw PNG image bytes (Section 7's payload) and returning the decoded pixel data as a flat byte array, 3 bytes (R, G, B) per grid point, same layout as a decoded `BufferedImage`'s raster in `grib2_solarchvision`'s own Java port this was ported from. Unlike `jpeg2000decoder` above, this is deliberately *not* bundled, including in [`dist/grib2class.browser.js`](#browser-usage) - `jpeg2000decoder` exists as a bundled convenience because no browser decodes JPEG2000 natively and [OHIF's image-JPEG2000](https://github.com/OHIF/image-JPEG2000) isn't on npm, so without vendoring it, JPEG2000-packed files would be hard to decode anywhere. PNG has neither problem: every browser already decodes PNG natively (`<canvas>`/`ImageData`), and in Node any PNG decoder that returns bytes in the layout above works, e.g. [`pngjs`](https://www.npmjs.com/package/pngjs) (a normal npm install, and what this project's own tests use). `pngjs` specifically wouldn't even bundle cleanly for a browser target - it requires Node's own `zlib`/`stream`/`util` directly, unlike `jpeg2000decoder`'s vendored decoder, which needs nothing Node-specific once bundled. |
| `ccsdsDecoder` | *(none)* | Needed whenever the GRIB2 file uses CCSDS recommended lossless compression (Data Representation Template 5.42) - e.g. ECMWF's IFS open-data GRIB2 messages. A function taking the raw CCSDS/AEC payload bytes (Section 7's payload) *and* a second `params` object (`{numberOfDataPoints, bitsPerSample, blockSize, rsi, flags}`, all read by `grib2class.js` itself from Section 5) and returning a flat array of decoded raw integer samples, one per grid point - unlike `jpeg2000decoder`/`pngdecoder` above, a bare CCSDS/AEC bitstream doesn't self-describe its own sample count/bit depth/block size the way a JPEG2000 codestream or PNG `IHDR` chunk does, hence the extra argument. This package bundles a ready-to-use one (`ccsdsDecoder.js`, exported the same lazy-`require` way as `jpeg2000decoder`): a from-scratch pure-JS/ES5 port of the CCSDS 121.0-B-3 algorithm (no WebAssembly, no native binding) - see "Supported GRIB2 formats" below for how it's verified. It's a decoder for GRIB2 Template 5.42 specifically, not a general-purpose CCSDS/AEC implementation (no encode path, no streaming API) - `ccsdsDecoder.SCOPE` says so in one sentence, and `ccsdsDecoder.SUPPORTED_FLAGS` documents exactly which of GRIB2 Section 5 octet 22's 6 compression-option bits this decoder actually reads versus which are read but never change its output (the two that only govern libaec's own C-API byte serialization, meaningless to a decoder returning plain JS numbers) - both discoverable at runtime, the same way `fetchLinks.js`'s own `SUPPORTED_DOMAINS`/`SUPPORTED_FIELDS` are, rather than only documented in `ccsdsDecoder.js`'s own header comment. |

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
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/IFS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/IFS.render.png" width="390"></a><br><sub>IFS</sub></td>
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

### Ensemble, global, regional and high-resolution forecasts

Real output from `test/postprocessImage.test.js` (see
[`test/image/README.md`](test/image/README.md)) - `postprocess`'s own
globe and local-view renderers (see
["Post-processing and visualization"](#post-processing-and-visualization-postprocess)
below), run on five of the real sample domains above, side by side to
show what actually differs between an ensemble forecast and a
deterministic one, and between a global, a regional and a
high-resolution model.

**Global vs. regional coverage.** GDPS and GEPS cover the whole globe;
RDPS and HRDPS are both limited-area ("LAM" - Limited Area Model)
forecasts covering only a pan-Canadian region, which is why only a
patch of the globe below is colored rather than the whole disc.

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-globe-GDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-globe-GDPS.render.png" width="390"></a><br><sub>GDPS - global, ~15km</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-globe-RDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-globe-RDPS.render.png" width="390"></a><br><sub>RDPS - regional (pan-Canadian), ~10km</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-globe-GEPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-globe-GEPS.render.png" width="390"></a><br><sub>GEPS - global ensemble, ~25km</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-globe-HRDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-globe-HRDPS.render.png" width="390"></a><br><sub>HRDPS - regional (pan-Canadian), ~2.5km</sub></td>
</tr>
</table>

**Ensemble vs. deterministic.** GEPS runs the same forecast 21 times
from slightly different starting conditions instead of once; GDPS runs
it once. The difference shows up directly in a contour line: GDPS's
threshold crossing is a single clean line, GEPS's is a tangle of 21
individually-traced, nearby-but-different lines - the ensemble's own
spread, drawn exactly as `drawLocalContour` sees it (one trace per
member - see that function's own code).

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-base-range-GEPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-base-range-GEPS.render.png" width="390"></a><br><sub>GEPS - 21-member ensemble spread</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-base-range-GDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-base-range-GDPS.render.png" width="390"></a><br><sub>GDPS - single deterministic member</sub></td>
</tr>
</table>

**Same contrast, a real daily run.** RDPS and REPS cover the same
pan-Canadian region at a similar native resolution, but RDPS is a
single deterministic run while REPS pools across its own 21 ensemble
members - so a side-by-side `drybulb` render at the same valid time
isolates what the ensemble itself adds, with resolution held roughly
fixed. REPS's pooled fill and multi-member contour line read as a
broader, more robust picture of where the cold air actually sits,
rather than one run's own particular noise - which is part of why REPS,
alongside HRDPS for its resolution, is worth keeping an eye on in this
pipeline's own daily output.

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/docs/images/ensemble-example-rdps-flat.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/docs/images/ensemble-example-rdps-flat.png" width="390"></a><br><sub>RDPS - single deterministic run</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/docs/images/ensemble-example-reps-flat.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/docs/images/ensemble-example-reps-flat.png" width="390"></a><br><sub>REPS - 21-member ensemble</sub></td>
</tr>
</table>

**Resolution.** All four zoomed to the exact same 200km window - the
same real patch of sky over Toronto - at each model's own native
resolution. The same real weather looks progressively sharper-grained
as resolution increases, from GEPS's coarse ~25km ensemble mean down to
HRDPS's ~2.5km detail.

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-GEPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-GEPS.render.png" width="390"></a><br><sub>GEPS - global ensemble, ~25km</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-GDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-GDPS.render.png" width="390"></a><br><sub>GDPS - global deterministic, ~15km</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-RDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-RDPS.render.png" width="390"></a><br><sub>RDPS - regional, ~10km</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-HRDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-HRDPS.render.png" width="390"></a><br><sub>HRDPS - high-resolution regional, ~2.5km</sub></td>
</tr>
</table>

### Multiple lakes in one local view

Real output from `test/postprocessImage.test.js` again, but this time
compositing THREE separately-gridded Great Lakes wave domains
(Lake-Erie, Lake-Huron-Michigan, Lake-Ontario) into the same Toronto/
200km local view the HRDPS group above uses - no single `Lake-*.grib2`
file has more than one lake's own water in it (each is its own tight
regional grid, cropped to roughly that one lake's footprint), so showing
more than one means rendering each lake separately and layering the
results, colored against one shared physical wave-height scale so a
given color means the same thing in every lake. Lake-Superior isn't
included - its own window doesn't reach this far north of Toronto at
all. See that test file's own `LAKE_DOMAINS`/`compositeLocalRenders`
comments for the full story, including a real compositing bug
(`mergeLocalLayerOnto`'s own fix) this surfaced along the way: a plain
layer-on-layer overlay let a lake's own "no data here" gray silently
overwrite a different lake's real water wherever their (padded) index
windows happened to overlap.

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-Lakes.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-local-range-Lakes.render.png" width="390"></a><br><sub>Local-Range (fit) - shared full-contrast scale</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-base-range-Lakes.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/postprocess-base-range-Lakes.render.png" width="390"></a><br><sub>Base-Range - one-sided scale + contour</sub></td>
</tr>
</table>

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
(within `GRID_SNAP_EPSILON_KM`) rather than being derived from the 4
surrounding ones (see "Why `distRing=0`/`1`/`2`..." below for the three
ways that derivation can happen).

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
  `GRID_SNAP_EPSILON_KM` (1 m) of one; otherwise one of three blends of
  the 4 surrounding real grid points, chosen automatically from the
  parameter's own name and unit (`ringSamples.isCategoricalVariable`/
  `isCircularDirectionVariable`, also used by the demo's own globe
  hover): an ordinary bilinear blend for a physical field (temperature,
  pressure, ...); for a categorical field (e.g. a precipitation-type
  code table), the raw value at whichever single corner is actually
  closest, since a code number has no meaningful "in-between"; for a
  circular/angular field (e.g. wind direction), the circular mean of the
  4 corners rather than a plain blend of the raw degree numbers, since 0
  and 360 are the same heading and averaging them as plain numbers gives
  the opposite answer. Never a blind average across a masked/missing
  neighbor either way, since those 4 points are the same real, in-bounds
  corners reported at `distRing: 1`.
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

## Post-processing and visualization (`postprocess`)

Decoding a grid is step one; actually *looking* at one - a colored
image, a globe, a zoomed-in local view, a contour line - needs turning
those raw values into ratios, colors and pixels first. `postprocess`
is exactly that: the same rendering logic this project's own
[`demo/`](demo/) page uses, published as its own
`require("grib2class/postprocess")` subpath (`grib2class.postprocess`
from a single `<script>` tag - see "Browser usage" above) instead of
living only inside that one demo page.

Three kinds of function live here:

- **Pure data utilities** - `computeRatios`, `computeDisplayRange`,
  `computeLocalIndexWindow`, `flatRowIsFlipped`, `colorScale`,
  `blendOverColor`, `DEFAULT_NO_DATA_COLOR`, `sampleFlatValues`,
  `sampleGlobeValues`, `pickWindowRatioRange`, `computeNormals` - plain
  numbers/objects in, plain numbers/objects out, no canvas or DOM
  reference anywhere. Useful even if you're not drawing with Canvas 2D
  at all (SVG, WebGL, a terminal, a GeoTIFF export, ...), or just want
  the numbers (e.g. "what range does this field span", "what are this
  ensemble's own min/max/percentiles at this point") without drawing
  anything.
- **Projection math** - `projectToScreen`, `unprojectFromScreen`,
  `makeGlobeProjector`, `makeLocalProjector`, `screenAngleDeg`,
  `flatScreenUpBearingDeg`, `globeTrueNorthScreenAngleDeg`,
  `directionArrowRotationDeg` - pure trig, no canvas/DOM reference
  either, but specifically about where something sits or points on
  screen (grid coordinates, globe projection, true-north/bearing, an
  arrow glyph's own rotation) rather than this field's data itself.
- **Canvas 2D renderers** - `renderGridToCanvas`, `renderGridToGlobeCanvas`,
  `renderGridToLocalCanvas`, `renderColorbar`, `drawGlobeGraticule`,
  `drawLocalCrosshair`, `traceContourCell`, `drawFlatContour`,
  `flatCanvasToColRow`, `drawLocalContour`, `drawGlobeContour` - these
  paint onto a `canvas`/`ctx` object you pass in (`flatCanvasToColRow`
  is the one exception - it reads a canvas's own position/size to go
  the other way, screen point back to grid index), and only ever call
  methods on that object, never reach for a global `document`/`window`
  to find their own canvas. That makes them equally usable with a real
  browser `<canvas>` or a headless one from the
  [`canvas`](https://www.npmjs.com/package/canvas) npm package
  (node-canvas) - this project already depends on exactly that package
  for its own image tests (see `test/imageRender.test.js`'s own header
  comment), so rendering straight to a PNG buffer in Node, no browser
  involved, was already a proven capability here, just not one exposed
  as public API before now:

```js
var grib2class = require("grib2class");
var postprocess = require("grib2class/postprocess");
var createCanvas = require("canvas").createCanvas;
var fs = require("fs");

var myGrid = new grib2class({ numMembers: 1 });
myGrid.parse(fs.readFileSync("./HRRR.grib2"));

var ratios = postprocess.computeRatios(myGrid);
var canvas = createCanvas(myGrid.Nx, myGrid.Ny);
postprocess.renderGridToCanvas(canvas, myGrid, ratios);

fs.writeFileSync("./out.png", canvas.toBuffer("image/png"));
```

`postprocess` is not a hard dependency on `canvas` (node-canvas) itself
- it just accepts anything satisfying the Canvas 2D interface, so a
caller who only wants decoding, or only wants the pure data utilities
above, never pays for node-canvas's own native build requirements.
`renderGridToGlobeCanvas` is the one function that needs an *extra*
canvas of its own internally (an offscreen scratch buffer); in a
browser it defaults to `document.createElement("canvas")`, but outside
one it needs that factory passed in explicitly as its own trailing
argument (`require("canvas").createCanvas` above), or it throws.
`drawLocalContour`/`drawGlobeContour` are fully headless too: both
accept an optional trailing `size` argument (`{ width, height }`) in
place of their own `canvasEl.getBoundingClientRect()` call, which a
node-canvas `Canvas` doesn't implement (it isn't a laid out DOM
element) - pass one outside a browser; a real browser `<canvas>`
defaults to its own `getBoundingClientRect()` when it's omitted, same
pattern as `renderGridToGlobeCanvas`'s own `createCanvas` argument
above.

## Describing a decoded grid (`describe`)

A decoded grid's own metadata - what variable it is, what level it's on,
its run/forecast/valid times, its unit - lives on `grid.meta` as the raw
fields `info.js`'s own lookup tables fill in at decode time (Section 1/4
code-table lookups, e.g. `ParameterNumberByProductDisciplineAndParameterCategory`,
`TypeOfFirstFixedSurface`, `TypeOfData`), not as ready-to-display text.
`describe`, published the same way as `postprocess` above
(`require("grib2class/describe")`/`grib2class.describe`), turns those
raw fields into the human-readable strings a caller building a UI
around this library would otherwise have to re-derive themselves -
originally this project's own `demo/`'s doing, split out once its hover
tooltip and its static info panel both needed the exact same describers
(see `describe.js`'s own header comment):

- `describeVariable(grid)`, `describeLevel(grid)`, `describeType(grid)`,
  `describeUnit(grid)` - e.g. `"Temperature (K)"`, `"Ground or Water
  Surface"`, `"Analysis and forecast products"`, `"K"`.
- `formatRunTime(grid)`, `formatForecastTime(grid)`,
  `formatValidTime(grid)` - e.g. `"2026-03-23 12Z"`, `"+6 Hour"`.
- `roundForDisplay(value)`, `formatValueWithUnit(value, unit)` - small,
  library-wide display-formatting helpers for a plain sampled number
  (e.g. one of `postprocess.sampleFlatValues`'s own results), not tied
  to a grid at all.

Every function here is pure - a grid (or plain value) in, a string (or
`null`, where the underlying field itself isn't set) out - with no
canvas/DOM reference anywhere, the same "Pure data utilities" spirit as
`postprocess`'s own first category above.

```js
var grib2class = require("grib2class");
var describe = require("grib2class/describe");
var fs = require("fs");

var myGrid = new grib2class({ numMembers: 1 });
myGrid.parse(fs.readFileSync("./HRRR.grib2"));

console.log(describe.describeVariable(myGrid)); // e.g. "Temperature (K)"
console.log(describe.formatValidTime(myGrid)); // e.g. "2026-03-23 12Z"
```

## Deriving wind speed/direction (`windDerive`)

A decoded wind field only ever gives you U/V components (`windU`/`windV`)
- eastward/northward, or grid-relative, depending on the message's own
`ResolutionAndComponentFlags`/`Flag_BitNumbers` (see "Options" above) -
never speed/direction directly, matching how CMC/NOAA actually publish
wind: as two component fields grib2class decodes like any other field,
not as a third "windspd"/"winddir" message
([`grib2_solarchvision`](https://github.com/archmoj/grib2_solarchvision)'s
own `App.java` never fetches those as their own GRIB2 message either,
always deriving them the same way below - some domains do also publish
real `WIND`/`WDIR` fields of their own, but deriving stays the one
approach that works the same way across every domain). `windDerive`,
published the same way as `postprocess`/`describe` above
(`require("grib2class/windDerive")`/`grib2class.windDerive`), is that
derivation - ported 1:1 from `App.java`'s own
`windVectorsAreGridRelative()`/`gridRelativeToEarthRelativeWind()` and
its `WIND_SPEED`/`WIND_DIR` formulas:

- `windVectorsAreGridRelative(grid)` - reads a decoded grid's own
  `Flag_BitNumbers` to say whether its U/V components are resolved
  relative to the grid's own x/y axes (need rotating before they mean
  anything in compass terms) or already relative to true east/north.
  Read per message, never assumed from the domain name - the same
  message can publish either convention depending on the producer.
- `gridRelativeToEarthRelativeWind(grid, ix, iy, u, v)` - rotates one
  grid-relative `(u, v)` sample at grid point `(ix, iy)` into
  earth-relative `(u, v)` (east, north). Works for any projection
  `grid.getLonLat()` supports, with no per-projection special-casing: it
  measures the true compass bearing of a tiny step in the grid's own
  local "+y" direction, which is exactly the angle to rotate by at that
  point - using the same `bearingBetween` helper
  ["Station sampling"](#station-sampling-ringsamples) above already
  publishes as `ringSamples.bearingBetween`, reused here rather than
  duplicated.
- `deriveWindSpeedDirection(grid, ix, iy, u, v)` - the one function most
  callers want: rotates only when `windVectorsAreGridRelative` says to,
  then returns `{ speed, direction }` - `speed` in the same units as
  `u`/`v` (m/s for CMC/NOAA's own `UGRD`/`VGRD`), `direction` in degrees
  (0-360, meteorological convention - the direction the wind is blowing
  FROM, clockwise from true north).

Verified against real data, not just self-consistency: CMC's HRDPS
domain turns out to also publish real `WIND`/`WDIR` fields of its own
(alongside `UGRD`/`VGRD`) - decoding those and comparing them
point-for-point against what `deriveWindSpeedDirection` computes from
that same run's `UGRD`/`VGRD` alone, across the full 2540x1290 grid, matches
CMC's own published numbers to within GRIB2 packing precision (see
[`test/windDerive.test.js`](test/windDerive.test.js) and its own real
fixtures in `test/grib2_samples/HRDPS-wind-verify-*.grib2`).

```js
var grib2class = require("grib2class");
var windDerive = require("grib2class/windDerive");
var fs = require("fs");

var windUGrid = new grib2class({ numMembers: 1 });
windUGrid.parse(fs.readFileSync("./HRDPS-UGRD.grib2"));
var windVGrid = new grib2class({ numMembers: 1 });
windVGrid.parse(fs.readFileSync("./HRDPS-VGRD.grib2"));

var ix = 1000, iy = 500;
var result = windDerive.deriveWindSpeedDirection(
    windUGrid, ix, iy,
    windUGrid.DataValues[0][iy * windUGrid.Nx + ix],
    windVGrid.DataValues[0][iy * windUGrid.Nx + ix]
);
console.log(result); // e.g. { speed: 4.2, direction: 231.5 }
```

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

As of this version, `vendor/jpeg2000/jpx.js` is built from
[archmoj/pdf.js](https://github.com/archmoj/pdf.js)'s `jpx-medical`
branch, which fixes >16-bit component truncation in the upstream
decoder.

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
| Packing: Simple (5.0), Complex (5.2), Complex + spatial differencing (5.3), JPEG2000 (5.40, via `jpeg2000decoder`), PNG (5.41, via `pngdecoder`), CCSDS recommended lossless compression (5.42, via `ccsdsDecoder`) | Packing: any other packing template |

`grib2_solarchvision`'s own Java `GRIB2CLASS` has a working CCSDS (5.42)
decode path too (via `LibAec`/`AecStream`, a native JNA binding), but that
one wraps the real C `libaec`; this package's own `ccsdsDecoder.js` is an
independent, from-scratch, pure-JS/ES5 port of the CCSDS 121.0-B-3
(adaptive entropy/Rice coding) algorithm `libaec` itself implements - no
WebAssembly, no native binding, nothing to compile - consistent with this
project having zero npm dependencies even for its other codecs (see
`jpeg2000decoder`/`pngdecoder` above). Verified bit-exact against all 66
official CCSDS 121B2 reference test vectors (a representative subset is
bundled in `test/ccsds_vectors/` - see `test/ccsdsDecoder.test.js`) and
end-to-end against a real ECMWF IFS GRIB2 message
(`test/grib2_samples/IFS.grib2`, Template 5.42, 1,038,240 grid points) -
see `test/parseIntegration.test.js` for the numeric round trip and
`test/imageRenderSamples.test.js` (IFS's own render is in "Example
renders" > "Global models" above) for the same real/pixel-level check
every other supported domain gets.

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

## grib2_solarchvision: the fuller pipeline this was ported from

This package is the decoder half of
[`grib2_solarchvision`](https://github.com/archmoj/grib2_solarchvision),
made to run anywhere JavaScript does rather than on a desktop. The
bigger project is where the two really differ: it's a full,
continuously-running study tool across 11+ forecast domains (plus
wave, precipitation-analysis, seasonal, and river models) that overlays
a whole range of forecast time, ensemble member, and vertical level in
one image instead of one frame at a time - every 6-hourly step across
a multi-day forecast and all 21 ensemble members blended together, say,
rather than flipped through one at a time - and derives its own layers
no GRIB2 message carries at all: sun position, cloud-modulated solar
radiation, wind power, computed at every grid point. Fetch, decode,
derive, render, and export run as one scripted, unattended pipeline on
a schedule, which is how its daily render videos get made without
anyone at a keyboard.

None of that multi-axis overlay or derivation belongs in a decoder
meant to be dropped into someone else's app - `grib2class` stays
focused on parsing a file correctly and handing back plain data,
wherever `npm install grib2class` or a `<script>` tag reaches. Its own
ensemble-hover feature (9 representative values across a small
neighborhood of points, see [Station sampling](#station-sampling-ringsamples))
is a taste of the same ensemble thinking in a much lighter package.

Both projects get checked against the same independent decoders -
eccodes, GDAL, wgrib2, and netCDF-Java - so picking one over the other
comes down to what you're building: a full study pipeline, or a
decoder you can embed anywhere.

## From source (for development)

### Clone using SSH

```sh
git clone git@github.com:archmoj/grib2class.git
```

or

```sh
git clone git@github.com:archmoj/grib2class.git --depth 1
```

### Clone using HTTPS

```sh
git clone https://github.com/archmoj/grib2class.git
```

or

```sh
git clone https://github.com/archmoj/grib2class.git --depth 1
```

### Install dependencies

```sh
npm install
```

### Lint

```sh
npm run lint
```

### Run tests

```sh
npm test
```

See "Testing" below for what `npm test` runs.

### Build the browser bundle

```sh
npm run build
```

Only needed for [`dist/grib2class.browser.js`](#browser-usage) (and its
minified counterpart) - `grib2class.js` itself is still plain JavaScript,
nothing to compile, and this step is run automatically before every
`npm publish` (`prepublishOnly`), so it's optional unless you're testing
a browser-bundle change locally.

Every CI run also builds this and uploads it as a downloadable artifact
(`grib2class-browser-bundle`, see the "Node.js CI" workflow's Summary
page) - a way to QA the actual bundle from any branch or PR before a
release, without a local clone/build or a real `npm publish`. CI then
downloads that same artifact and runs
[`test-support/smokeCheckBundle.js`](test-support/smokeCheckBundle.js)
against it, to catch problems in the upload/download round trip itself
(a wrong path, a corrupted zip) - [`test/browserBundle.test.js`](test/README.md)
already covers the bundle's actual decoding correctness, more
thoroughly, against its own in-memory build.

## Testing

```sh
npm test
```

runs the unit test suite (`test/*.test.js`) with Node's own built-in
test runner (`node --test` - no external test framework dependency), and

```sh
npm run lint
```

runs ESLint against `.eslintrc`'s own rules (notably `ecmaVersion: 5` -
this codebase intentionally sticks to ES5 syntax: `var`, plain `function`
expressions, no arrow functions/`const`/`let`/template literals). See
[`test/README.md`](test/README.md) for what each test file covers, the
three real/synthetic fixtures `parseIntegration.test.js` and
`imageRender.test.js` share, and what CI uploads on a run.
