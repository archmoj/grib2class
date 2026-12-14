"use strict";

// "Image tests": renders a decoded grid to an actual image (via the
// headless "canvas" package and test-support/basicPlotRender.js, adapted
// from archmoj/opengrib2's basic_plot.js - see that file's own header
// comment) and checks real pixel values, not just that DataValues has
// the right shape of numbers. This is a second, independent kind of
// correctness check on top of parseIntegration.test.js's direct
// DataValues assertions: a decode bug that happened to preserve array
// length and dtype but scrambled the spatial layout (e.g. a transposed
// grid, or values written to the wrong points) would still pass the
// numeric tests if they only check aggregate properties, but would be
// visibly wrong here, since this renders point i to pixel i in the
// same row-major order the grid itself is stored in.
//
// Covers simple packing (5.0) and PNG packing (5.41) - the latter both
// with a stub pngdecoder (isolating this project's own decode wiring)
// and with test-support/pngjsDecoder.js, a real PNG codec, against a
// fixture whose Section 7 is an actual PNG file (see
// parseIntegration.test.js's own header comment on both PNG fixtures).
// The expected pixel RGBA values below were read off an actual run of
// this exact code (not hand-derived from the colorscale formula), same
// discipline as every other fixture-based test in this repo.
//
// Each test also writes its rendered PNG into test/resources/ as a
// committed reference image - not asserted on byte-for-byte (PNG/zlib
// output isn't guaranteed stable across canvas/zlib versions, so that
// would be a brittle test), but there to actually look at: open either
// file and the grid's shape should be visibly sane, not noise.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var createCanvas = require("canvas").createCanvas;
var grib2class = require("../grib2class.js");
var basicPlotRender = require("../test-support/basicPlotRender.js");
var pngjsDecoder = require("../test-support/pngjsDecoder.js");

var noopCall = { before: function () {}, after: function () {} };

function loadFixture (name) {
    return fs.readFileSync(path.join(__dirname, "resources", name));
}

function saveRender (canvas, name) {
    fs.writeFileSync(path.join(__dirname, "resources", name), canvas.toBuffer("image/png"));
}

test("image render: simple packing (Template 5.0) - 16x31 canvas, correct pixel colors", function () {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(loadFixture("simple-packing-ramp-496pts.grib2"));

    var canvas = createCanvas(1, 1);
    basicPlotRender(g, canvas, noopCall);

    assert.equal(canvas.width, 16);
    assert.equal(canvas.height, 31);

    var img = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);

    // point 0 (ramp value 0, the grid's own minimum) and point 49 (ramp
    // value 49, the grid's own maximum) both sit at the colorscale's
    // extremes, so both land on (0, 0, 0, 255) - verified by an actual
    // run, not derived from the formula alone.
    assert.deepEqual(Array.from(img.data.slice(0, 4)), [0, 0, 0, 255], "point 0 (ramp value 0)");
    assert.deepEqual(Array.from(img.data.slice(4 * 49, 4 * 49 + 4)), [0, 0, 0, 255], "point 49 (ramp value 49)");
    // point 1 (ramp value 1, near the low end) lands partway up the
    // blue/alpha ramp instead - a real, non-trivial intermediate color.
    assert.deepEqual(Array.from(img.data.slice(4, 8)), [0, 0, 32, 245], "point 1 (ramp value 1)");

    saveRender(canvas, "simple-packing-ramp-496pts.render.png");
});

test("image render: PNG packing (Template 5.41) - decodes through options.pngdecoder and renders correctly", function () {
    var Npts = 496;
    var rgb = Buffer.alloc(Npts * 3);
    for (var q = 0; q < Npts; q++) {
        rgb[q * 3] = q % 256;
        rgb[q * 3 + 1] = Math.floor(q / 256) % 256;
        rgb[q * 3 + 2] = 0;
    }

    var g = new grib2class({
        numMembers: 1,
        log: false,
        pngdecoder: function () {
            return rgb;
        }
    });
    g.parse(loadFixture("png-template41-synthetic-496pts.grib2"));

    assert.equal(g.DataRepresentationTemplateNumber, 41);

    var canvas = createCanvas(1, 1);
    basicPlotRender(g, canvas, noopCall);

    assert.equal(canvas.width, 16);
    assert.equal(canvas.height, 31);

    var img = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);

    assert.deepEqual(Array.from(img.data.slice(0, 4)), [0, 0, 0, 255], "point 0 (the grid's own minimum value)");
    assert.deepEqual(Array.from(img.data.slice(800, 804)), [247, 0, 0, 145], "point 200, a representative mid-grid value");

    saveRender(canvas, "png-template41-synthetic-496pts.render.png");
});

test("image render: PNG packing (Template 5.41) - real codec round trip (pngjs), same picture as the stub version", function () {
    var g = new grib2class({ numMembers: 1, log: false, pngdecoder: pngjsDecoder });
    g.parse(loadFixture("png-template41-real-codec-496pts.grib2"));

    assert.equal(g.DataRepresentationTemplateNumber, 41);

    var canvas = createCanvas(1, 1);
    basicPlotRender(g, canvas, noopCall);

    assert.equal(canvas.width, 16);
    assert.equal(canvas.height, 31);

    var img = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);

    // Same expected colors as the stub-decoder test above - same
    // underlying data, just arrived at through a real PNG encode (when
    // this fixture was built) and a real PNG decode (pngjsDecoder, right
    // here), not a fixed stub return.
    assert.deepEqual(Array.from(img.data.slice(0, 4)), [0, 0, 0, 255], "point 0 (the grid's own minimum value)");
    assert.deepEqual(Array.from(img.data.slice(800, 804)), [247, 0, 0, 145], "point 200, a representative mid-grid value");

    saveRender(canvas, "png-template41-real-codec-496pts.render.png");
});
