# Testing

```sh
npm test
```

runs the unit test suite (`*.test.js` in this folder) with Node's own
built-in test runner (`node --test` - no external test framework
dependency). [`../.github/workflows/ci.yml`](../.github/workflows/ci.yml)
runs this same command (plus `npm run lint`) on every push and pull
request. [`../.github/workflows/image-tests.yml`](../.github/workflows/image-tests.yml)
runs the same suite again and uploads the 22 real-sample renders from
[`image/baseline/`](image/baseline/) (see [`image/README.md`](image/README.md))
as a downloadable `grib2_samples-renders` artifact on the run's own
Summary page - and, on a failure, the mismatched renders and their diffs
as a separate `grib2_samples-diffs` artifact for review.

- `numericDecodeHelpers.test.js` covers the small byte/bit-level decode
  helpers (`uNumX2`/`sNumX2`/`uNumX4`/... - the same functions, same
  names, as `grib2_solarchvision`'s own `Grib2NumericCodec.java`) in
  isolation. They're pure and exported separately under `.testHelpers`
  specifically so they can be tested directly, without needing a whole
  GRIB2 file - including a real, previously-undetected bug these tests
  confirm is now fixed (`uNumX8`, used to decode a GRIB2 message's own
  length in Section 0, silently produced the wrong value for any message
  needing more than 32 bits to express its length, as this project
  re-published to npm, before this test's own write-up was added).
- `ringSamples.test.js` covers `ringSamples()` (see
  [Station sampling](../README.md#station-sampling-ringsamples) in the
  main README) at three levels: the geodesy helpers (`distanceKm`/
  `destinationPoint`/`bearingBetween`), checked against the same
  independently-known reference values `grib2_solarchvision`'s own
  `Grib2GeodesyTest.java` uses rather than re-derived here, so the two
  stay numerically comparable; `ringPointCount`/`wantsRing1`/
  `wantsRing2` against `Grib2RingSelection.java`'s own doc-comment
  table; and a full `ringSamples()` integration run against a real GFS
  sample file, covering both the snapped (station exactly on a vertex)
  and bilinear (station between vertices) branches across all three
  `km` regimes (`0`, `-1`, `>0`).
- `parseIntegration.test.js` covers the real public API,
  `new grib2class(options).parse(bytes)`, end to end, against three
  fixtures in [`resources/`](resources/), plus a regression test for
  `log: true`: `grib2class.js` destructures `logger.cout` off
  `logger.js`'s exports and calls it bare (`cout(c)`, not
  `logger.cout(c)`), but `cout`'s own body used to read
  `this.printst(c)`, undefined under `"use strict"` once called that
  way - every real `log: true` parse crashed with "Cannot read
  properties of undefined (reading 'printst')" until `logger.js` was
  fixed to call `printst` as a direct function reference instead.
  Nothing else in this suite ever sets `log: true`, which is exactly why
  this went uncaught; `console.log` is stubbed for the test's duration
  (restored in a `finally`) since `log: true` is deliberately verbose
  and this test cares that parsing completes and decodes correctly, not
  what gets printed.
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
    [`../test-support/pngjsDecoder.js`](../test-support/pngjsDecoder.js),
    a real `pngdecoder` implementation - so this is a genuine PNG
    encode -> embed -> decode round trip through this project's own
    code, not a stub.
- `imageRender.test.js` renders the fixtures above into an actual image
  (the PNG-template fixtures with both the stub and the real
  `pngjsDecoder`), via the headless [`canvas`](https://www.npmjs.com/package/canvas)
  package (a test-only `devDependency` - never a dependency of
  `grib2class.js` itself) and
  [`../test-support/basicPlotRender.js`](../test-support/basicPlotRender.js),
  adapted from [`archmoj/opengrib2`](https://github.com/archmoj/opengrib2)'s
  own `basic_plot.js` (its simpler, non-`plotly.js` rendering example -
  see that repo's `README.md` for both). This is a second, independent
  check on top of `parseIntegration.test.js`'s direct `DataValues`
  assertions: it catches a decode bug (e.g. a transposed grid, or values
  landing on the wrong point) that happened to preserve array length and
  dtype and so would still pass a purely numeric check. Each test also
  writes its rendered PNG into [`resources/`](resources/) as a committed
  reference image, to actually look at.
- `browserBundle.test.js` covers
  [`dist/grib2class.browser.js`](../README.md#browser-usage) - the
  esbuild bundle meant for a plain `<script>` tag, built at publish time
  but never otherwise exercised by any test above, since every one of
  them `require("../grib2class.js")`s the unbundled source directly, and
  CI never runs `npm run build` before `npm test`. Builds the same
  bundle esbuild would (via esbuild's own JS API, in memory - no
  dependency on a pre-built `dist/` file existing on disk) for both the
  readable and minified output, loads each into a Node `vm` context
  shaped like a real browser global scope (`window` exists;
  `require`/`module`/`Buffer` deliberately do not - two real,
  previously-undetected bugs this test is written to catch depended on
  exactly those being absent), and checks its real decode of a real
  JPEG2000 file (GDPS), a real CCSDS-packed file (IFS - the exact bundle
  [`demo/render.js`](../demo/render.js) loads, since `ccsdsDecoder.js` is
  bundled the same lazy-`require` way `jpeg2000decoder.js` is), and a
  real `ringSamples()` call against the same inputs decoded by the
  plain, unbundled source - not hardcoded expected numbers, so this
  needs no update if the GDPS/IFS fixtures are ever refreshed.
  `vm.createContext()` gives the bundle its own JS realm (its own
  `Array`/`Float64Array`, distinct from this test file's), so a value
  the bundle returns is never `assert.deepStrictEqual` to the
  same-valued one the unbundled source returns - not a data mismatch,
  just prototype-chain identity `deepStrictEqual` also checks; a
  `JSON.stringify`/`parse` round trip (`realmFree()`) strips that away
  for `getLonLat()`/`ringSamples()` output, and a plain `Array.from()`
  does the same, cheaper, for the 2.88M-/1.04M-element `DataValues`
  arrays. One more, separate test checks the Node-side unification
  itself - `require("grib2class").ringSamples`/`.jpeg2000decoder`/
  `.ccsdsDecoder` are the exact same function objects as the existing
  `require("grib2class/ringSamples")`/`require("grib2class/jpeg2000decoder")`/
  `require("grib2class/ccsdsDecoder")` subpath requires, not a second,
  separately-instantiated copy.

```sh
npm run lint
```

runs ESLint against [`../.eslintrc`](../.eslintrc)'s own rules (notably
`ecmaVersion: 5` - this codebase intentionally sticks to ES5 syntax:
`var`, plain `function` expressions, no arrow functions/`const`/`let`/
template literals).
