"use strict";

// A real `jpeg2000decoder` option (see README.md's Options table), built
// on OHIF's image-JPEG2000 (a pdf.js-derived JPX decoder, Apache-2.0,
// vendored into test-support/jpeg2000/jpx.min.js - test-only, excluded
// from the published npm package by package.json's own "files" list, the
// same treatment test-support/pngjsDecoder.js and the "canvas"/"pngjs"
// devDependencies get). Copied from archmoj/opengrib2's own
// jpeg2000/jpx.min.js, which README.md's own Options table already
// points to as "the proven way to supply one" for this exact option -
// opengrib2 wires it up the same way (see its opengrib2.js), but only
// inside a browser bundle; this file makes the same decoder usable from
// plain Node, confirmed against a real sample (GDPS.grib2): the decoded
// raw values at grid point 0 and the last grid point, run through
// GRIB2's own Y=(X*2^E+R)/10^D formula, matched eccodes' own
// codes_get_values() for that file exactly (246.34033203125 and
// 258.39033203125).
//
// jpx.min.js is a browser-era UMD-style bundle: internally it does
// `globalScope = (typeof window === "undefined" ? this : window)`, then
// hangs its own namespace off `globalScope.PDFJS` and refers to it via
// bare `PDFJS` elsewhere in the file - which only resolves if
// `globalScope` IS the real global object (true in a browser, where
// `window` already exists; not true in plain Node, where a CommonJS
// module's top-level `this` is `module.exports`, not `global`). Setting
// `global.window = global` before requiring it makes `globalScope`
// resolve to the real Node global, so `globalScope.PDFJS = {}` actually
// creates the global `PDFJS` the rest of the bundle expects - without
// this, `require()`-ing it throws `ReferenceError: PDFJS is not defined`
// on load. This only needs to run once per process.
if (typeof global.window === "undefined") {
    global.window = global;
}

var JpxImage = require("./jpeg2000/jpx.min.js");

module.exports = function jpeg2000Decoder (imageBytes) {
    var jpeg2000 = new JpxImage();
    jpeg2000.parse(imageBytes);
    return jpeg2000.tiles[0].items;
};
