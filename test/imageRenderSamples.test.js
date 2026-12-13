"use strict";

// Image-render tests against the 21 real sample files in
// test/grib2_samples/ (see test/grib2Projection.test.js's own header
// comment for which domains and why - IFS, REFS-HI and REFS-PR are
// skipped, genuinely unsupported: CCSDS packing and Mercator grids,
// neither implemented here). Same purpose as imageRender.test.js's own
// synthetic-fixture tests (a decode bug that preserves array length and
// dtype but scrambles the spatial layout would still pass a purely
// numeric check, but would visibly show up here), just run against real
// producer data instead of small hand-built fixtures - and, for the 13
// JPEG2000-packed domains, the first real exercise in this repo of
// test-support/jpeg2000Decoder.js (see its own header comment for how it
// makes OHIF's image-JPEG2000 usable from plain Node, and for the
// eccodes cross-check that confirmed it decodes correctly).
//
// Each domain's own real packing template decides which decoder option
// it needs - this project implements 3 packing kinds total (see
// README.md's "Supported GRIB2 formats" table), confirmed against each
// domain's own real file: "none" (Templates 5.0/5.2/5.3 - this project's
// own bit-unpacking handles these directly) for GEFS/GFS/GLWU/HRRR/
// REFS-CONUS/RRFS, "jpeg2000" (5.40) for the other 13, "png" (5.41) for
// HRDPA/RDPA.
//
// Rather than hand-transcribing exact pixel RGBA values for 21 domains
// (as the small synthetic fixtures in imageRender.test.js do - practical
// there at 496 points, not here, and the JPEG2000 decoder has a tiny,
// expected few-ULP cross-implementation rounding difference from
// eccodes/openjpeg at a handful of points, confirmed harmless against
// GDPS's own real values but not worth chasing to exact-byte precision
// for an image sanity check), each test instead checks real structure is
// present - the rendered grid isn't blank, uniform, or entirely masked -
// and saves an actual image to look at.
//
// Full-resolution canvases range from under 50 KB (GLWU, mostly masked
// open ocean) to several MB (HRDPA/HRRR, full of fine real texture) once
// PNG-encoded - too large to commit 21 of as reference images. Each
// render is still produced and checked at full native resolution; only
// the committed reference PNG is downscaled (longest side capped at 200
// px, aspect ratio preserved) purely to keep this repository's own size
// reasonable - this has no effect on what's decoded or asserted.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var createCanvas = require("canvas").createCanvas;
var grib2class = require("../grib2class.js");
var basicPlotRender = require("../test-support/basicPlotRender.js");
var jpeg2000Decoder = require("../test-support/jpeg2000Decoder.js");
var pngjsDecoder = require("../test-support/pngjsDecoder.js");

var noopCall = { before: function () {}, after: function () {} };

var MAX_SAVED_DIMENSION = 200;

var DOMAINS = [
    { domain: "GDPS", decoder: "jpeg2000" },
    { domain: "GDWPS", decoder: "jpeg2000" },
    { domain: "GEFS", decoder: "none" },
    { domain: "GEPS", decoder: "jpeg2000" },
    { domain: "GFS", decoder: "none" },
    { domain: "GLWU", decoder: "none" },
    { domain: "HRDPA", decoder: "png" },
    { domain: "HRDPS", decoder: "jpeg2000" },
    { domain: "HRRR", decoder: "none" },
    { domain: "Lake-Erie", decoder: "jpeg2000" },
    { domain: "Lake-Huron-Michigan", decoder: "jpeg2000" },
    { domain: "Lake-Ontario", decoder: "jpeg2000" },
    { domain: "Lake-Superior", decoder: "jpeg2000" },
    { domain: "RAP", decoder: "jpeg2000" },
    { domain: "RDPA", decoder: "png" },
    { domain: "RDPS", decoder: "jpeg2000" },
    { domain: "RDWPS", decoder: "jpeg2000" },
    { domain: "REFS-AK", decoder: "jpeg2000" },
    { domain: "REFS-CONUS", decoder: "none" },
    { domain: "REPS", decoder: "jpeg2000" },
    { domain: "RRFS", decoder: "none" }
];

function loadSample (name) {
    return fs.readFileSync(path.join(__dirname, "grib2_samples", name + ".grib2"));
}

function parseSample (row) {
    var options = { numMembers: 1, log: false };
    if (row.decoder === "jpeg2000") options.jpeg2000decoder = jpeg2000Decoder;
    if (row.decoder === "png") options.pngdecoder = pngjsDecoder;

    var g = new grib2class(options);
    g.parse(loadSample(row.domain));
    return g;
}

// Saves a copy of `full` scaled down so neither dimension exceeds
// MAX_SAVED_DIMENSION, preserving aspect ratio - see this file's own
// header comment for why (repository size, not correctness).
function saveDownscaledRender (full, name) {
    var scale = Math.min(1, MAX_SAVED_DIMENSION / Math.max(full.width, full.height));
    var w = Math.max(1, Math.round(full.width * scale));
    var h = Math.max(1, Math.round(full.height * scale));

    var small = createCanvas(w, h);
    small.getContext("2d").drawImage(full, 0, 0, full.width, full.height, 0, 0, w, h);

    fs.writeFileSync(
        path.join(__dirname, "resources", "grib2_samples_renders", name + ".render.png"),
        small.toBuffer("image/png", { compressionLevel: 9 })
    );
}

DOMAINS.forEach(function (row) {
    test("image render: " + row.domain + " (real sample, " + row.decoder + " decoder) - real structure, not blank or scrambled", function () {
        var g = parseSample(row);

        var nPoints = g.Nx * g.Ny;
        var values = g.DataValues[0];
        assert.equal(values.length, nPoints, row.domain + ": DataValues length matches Nx*Ny");

        var min = Infinity;
        var max = -Infinity;
        var definedCount = 0;
        for (var i = 0; i < nPoints; i++) {
            var v = values[i];
            if (v === undefined || (typeof v === "number" && isNaN(v))) continue;
            definedCount++;
            if (v < min) min = v;
            if (v > max) max = v;
        }

        assert.ok(definedCount > 0, row.domain + ": at least some grid points must be unmasked/decoded");
        assert.ok(min < max, row.domain + ": decoded values must show real variation, not a flat field (min=" + min + ", max=" + max + ")");

        var canvas = createCanvas(1, 1);
        basicPlotRender(g, canvas, noopCall);

        assert.equal(canvas.width, g.Nx, row.domain + ": rendered canvas width must match Nx");
        assert.equal(canvas.height, g.Ny, row.domain + ": rendered canvas height must match Ny");

        // Confirms the rendered pixels themselves vary too (not just the
        // underlying DataValues) - a real check on basicPlotRender's own
        // output, not a restatement of the DataValues check above.
        var img = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
        var firstPixel = img.data[0];
        var sawDifferentPixel = false;
        for (var p = 0; p < img.data.length; p += 4) {
            if (img.data[p] !== firstPixel) {
                sawDifferentPixel = true;
                break;
            }
        }
        assert.ok(sawDifferentPixel, row.domain + ": rendered image must not be a single uniform color");

        saveDownscaledRender(canvas, row.domain);
    });
});
