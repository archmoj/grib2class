# grib2class
grib2 reader for JavaScript and node.js - runs in Node.js and in the
browser. It's a direct port of
[`grib2_solarchvision`](https://github.com/archmoj/grib2_solarchvision)'s
own `GRIB2CLASS` GRIB2 decoder (Processing/Java) to plain JavaScript - see
`grib2class.js`'s own header comment.

See [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) for acknowledgements and
thanks.

## What is GRIB2?
GRIB2 refered to the second edition of GRIB which is a file format for the storage and transport of gridded meteorological data, such as Numerical Weather Prediction model output. It is designed to be self-describing, compact and portable across computer architectures. The GRIB standard was designed and is maintained by the World Meteorological Organization.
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

### Options

The object passed to `new grib2class(options)`:

| Option | Default | Meaning |
| --- | --- | --- |
| `numMembers` | `1` | Number of ensemble members to decode. `1` for a deterministic model; an ensemble product (e.g. CMC's GEPS/REPS, 21 members) needs the real member count here, or only the first member is read. |
| `log` | `false` | When `true`, prints every decoded GRIB2 section and field to the console as it's parsed - useful for inspecting an unfamiliar file, noisy for production use. |
| `jpeg2000decoder` | *(none)* | Needed whenever the GRIB2 file uses JPEG2000 compression (Data Representation Template 5.40) - which, in practice, is most of CMC/MSC's own published grids (confirmed directly: every sample file in `opengrib2`'s own `grib2/` folder needs it; `.parse()` throws without it on those). A function taking the raw JPEG2000 image bytes and returning decoded pixel data. This package bundles a ready-to-use one (see "Bundled third-party code" below) built on [OHIF's image-JPEG2000](https://github.com/OHIF/image-JPEG2000), because that decoder is not itself published to npm. |
| `pngdecoder` | *(none)* | Needed whenever the GRIB2 file uses PNG packing (Data Representation Template 5.41) - e.g. CMC's HRDPA/RDPA precipitation-analysis products. A function taking the raw PNG image bytes (Section 7's payload) and returning the decoded pixel data as a flat byte array, 3 bytes (R, G, B) per grid point, same layout as a decoded `BufferedImage`'s raster in `grib2_solarchvision`'s own Java port this was ported from. grib2class.js does not bundle a PNG decoder itself (same division of labor as `jpeg2000decoder` above, and for the same reason - keeping this package's own bundle small); any PNG decoder that returns bytes in that layout works (e.g. Node's `pngjs`, or the browser's own `<canvas>`/`ImageData` for a page already rendering the GRIB2 file's embedded PNG). |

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
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GDPS.render.png" width="260"></a><br><sub>GDPS</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GDWPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GDWPS.render.png" width="260"></a><br><sub>GDWPS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GEFS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GEFS.render.png" width="260"></a><br><sub>GEFS</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GEPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GEPS.render.png" width="260"></a><br><sub>GEPS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GFS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GFS.render.png" width="260"></a><br><sub>GFS</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GLWU.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/GLWU.render.png" width="260"></a><br><sub>GLWU</sub></td>
</tr>
</table>

### CMC regional models

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRDPA.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRDPA.render.png" width="260"></a><br><sub>HRDPA</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRDPS.render.png" width="260"></a><br><sub>HRDPS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDPA.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDPA.render.png" width="260"></a><br><sub>RDPA</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDPS.render.png" width="260"></a><br><sub>RDPS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDWPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RDWPS.render.png" width="260"></a><br><sub>RDWPS</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REPS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REPS.render.png" width="260"></a><br><sub>REPS</sub></td>
</tr>
</table>

### NOAA/NCEP regional models

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRRR.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/HRRR.render.png" width="260"></a><br><sub>HRRR</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RAP.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RAP.render.png" width="260"></a><br><sub>RAP</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REFS-AK.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REFS-AK.render.png" width="260"></a><br><sub>REFS-AK</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REFS-CONUS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/REFS-CONUS.render.png" width="260"></a><br><sub>REFS-CONUS</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RRFS.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/RRFS.render.png" width="260"></a><br><sub>RRFS</sub></td>
<td></td>
</tr>
</table>

### Great Lakes wave models

<table>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Erie.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Erie.render.png" width="260"></a><br><sub>Lake Erie</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Huron-Michigan.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Huron-Michigan.render.png" width="260"></a><br><sub>Lake Huron-Michigan</sub></td>
</tr>
<tr>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Ontario.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Ontario.render.png" width="260"></a><br><sub>Lake Ontario</sub></td>
<td align="center"><a href="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Superior.render.png"><img src="https://raw.githubusercontent.com/archmoj/grib2class/refs/heads/master/test/image/baseline/Lake-Superior.render.png" width="260"></a><br><sub>Lake Superior</sub></td>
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

