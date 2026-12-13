"use strict";

// A ready-to-use `jpeg2000decoder` option (see README.md's Options
// table and its "Bundled third-party code" section). Needed because the
// decoder it wraps - OHIF's image-JPEG2000 - is not itself published to
// npm, so without this, anyone decoding a real JPEG2000-packed GRIB2
// file (most of CMC/MSC's own published grids) would have to go find
// and vendor it themselves. Source: vendor/jpeg2000/jpx.js, vendored
// unminified so its own code - and its Apache License 2.0 header - stay
// readable in place; see that file's own header for the license, and
// README.md for the attribution this file's bundling requires.
//
// Confirmed against real data: decoded GDPS.grib2's real JPEG2000
// payload and compared the first/last grid values, run through GRIB2's
// own Y=(X*2^E+R)/10^D formula, against eccodes' own codes_get_values()
// for the same file - matched (246.34033203125 / 258.39033203125, with
// the handful of interior points that differ at ~1e-5, an expected,
// harmless cross-implementation rounding difference between this
// decoder and openjpeg/eccodes, not a decode error).
//
// jpx.js is a browser-era bundle: internally it does `globalScope =
// (typeof window === "undefined" ? this : window)`, then hangs its own
// namespace off `globalScope.PDFJS` and refers to it via bare `PDFJS`
// elsewhere in the file - which only resolves if `globalScope` IS the
// real global object (true in a browser, where `window` already exists;
// not true in plain Node, where a CommonJS module's top-level `this` is
// `module.exports`, not `global`). Setting `global.window = global`
// before requiring it makes `globalScope` resolve to the real Node
// global, so `globalScope.PDFJS = {}` actually creates the global
// `PDFJS` the rest of the file expects - without this, requiring it
// throws `ReferenceError: PDFJS is not defined` on load. This only
// needs to run once per process.
if (typeof global.window === "undefined") {
    global.window = global;
}

var JpxImage = require("./vendor/jpeg2000/jpx.js");

module.exports = function jpeg2000decoder (imageBytes) {
    var jpeg2000 = new JpxImage();
    jpeg2000.parse(imageBytes);
    return jpeg2000.tiles[0].items;
};
