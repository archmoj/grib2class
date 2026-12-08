# grib2class
grib2 reader for JavaScript and node.js - runs in Node.js and in the
browser. It's a direct port of
[`grib2_solarchvision`](https://github.com/archmoj/grib2_solarchvision)'s
own `GRIB2CLASS` GRIB2 decoder (Processing/Java) to plain JavaScript - see
`grib2class.js`'s own header comment.

## What is GRIB2?
GRIB2 refered to the second edition of GRIB which is a file format for the storage and transport of gridded meteorological data, such as Numerical Weather Prediction model output. It is designed to be self-describing, compact and portable across computer architectures. The GRIB standard was designed and is maintained by the World Meteorological Organization.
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

`.parse(bytes)` accepts a `Buffer` (Node.js) or anything else `fileBytes`
can be indexed into like one. The snippet above works as-is for a GRIB2
file that doesn't use JPEG2000 packing; most of CMC/MSC's own published
grids do, and need the `jpeg2000decoder` option below instead. See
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
| `jpeg2000decoder` | *(none)* | Needed whenever the GRIB2 file uses JPEG2000 compression - which, in practice, is most of CMC/MSC's own published grids (confirmed directly: every sample file in `opengrib2`'s own `grib2/` folder needs it; `.parse()` throws without it on those). A function taking the raw JPEG2000 image bytes and returning decoded pixel data. `opengrib2`'s `opengrib2.js` wires one up with [`@OHIF/image-JPEG2000`](https://github.com/OHIF/image-JPEG2000)'s `jpx.min.js` (browser-oriented - built for a `browserify`/bundled context, not a bare `require()` in plain Node); that's the proven way to supply one. Only a GRIB2 producer whose files use a different packing (simple, complex, or CCSDS) can skip this option.

## Testing

```sh
npm test
```

runs the unit test suite (`test/*.test.js`) with Node's own built-in
test runner (`node --test` - no external test framework dependency).
Most of this decoder is reachable only by feeding it a real `.grib2`
file end to end, but its small byte/bit-level decode helpers
(`uNumX2`/`sNumX2`/`uNumX4`/... - the same functions, same names, as
`grib2_solarchvision`'s own `Grib2NumericCodec.java`) are pure and are
exported separately, under `.testHelpers`, specifically so they can be
tested directly - see `test/numericDecodeHelpers.test.js` for what each
one covers, including a real, previously-undetected bug these tests
confirm is now fixed (`uNumX8`, used to decode a GRIB2 message's own
length in Section 0, silently produced the wrong value - for any message
needing more than 32 bits to express its length - as this project
re-published to npm, before this test's own write-up was added).

```sh
npm run lint
```

runs ESLint against `.eslintrc`'s own rules (notably `ecmaVersion: 5` -
this codebase intentionally sticks to ES5 syntax: `var`, plain `function`
expressions, no arrow functions/`const`/`let`/template literals).

