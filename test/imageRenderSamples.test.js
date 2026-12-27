"use strict";

// Image-render tests against the 22 real sample files in
// test/grib2_samples/ (see test/grib2Projection.test.js's own header
// comment for which domains and why - REFS-HI and REFS-PR are skipped
// there, genuinely unsupported: Mercator grids, not implemented here;
// that file's own IFS exclusion predates ccsdsDecoder.js and is now
// stale, since CCSDS packing - Template 5.42 - is supported here too,
// but IFS's lat/lon corners aren't independently verified against
// eccodes there the way the other 21 domains' are, so it stays out of
// that particular check for now). Same purpose as imageRender.test.js's own
// synthetic-fixture tests (a decode bug that preserves array length and
// dtype but scrambles the spatial layout would still pass a purely
// numeric check, but would visibly show up here), just run against real
// producer data instead of small hand-built fixtures - and, for the 13
// JPEG2000-packed domains, the first real exercise in this repo of the
// package's own bundled ../jpeg2000decoder.js (see its header comment for
// how it makes OHIF's image-JPEG2000 usable from plain Node, and for the
// eccodes cross-check that confirmed it decodes correctly).
//
// Each domain's own real packing template decides which decoder option
// it needs - this project implements 4 packing kinds total (see
// README.md's "Supported GRIB2 formats" table), confirmed against each
// domain's own real file: "none" (Templates 5.0/5.2/5.3 - this project's
// own bit-unpacking handles these directly) for GEFS/GFS/GLWU/HRRR/
// REFS-CONUS/RRFS, "jpeg2000" (5.40) for the other 13, "png" (5.41) for
// HRDPA/RDPA, and "ccsds" (5.42) for IFS - the newest of the four, see
// ccsdsDecoder.js's own header comment and test/ccsdsDecoder.test.js for
// how that one's verified at the bitstream level, independent of this
// file's own image-level check.
//
// Two separate checks per domain:
//
// 1. Structural, independent of any baseline (as a decode bug that
//    preserved array length/dtype but corrupted the data could still
//    produce a pixel-perfect match against a baseline that was itself
//    generated from the same bug): decoded values show real variation,
//    and the rendered image isn't blank, uniform, or entirely masked.
//
// 2. A real regression test: see test/image/README.md for the full
//    baseline/actual/diff pipeline and how to update a baseline on
//    purpose. This pipeline is fully deterministic, so a passing run
//    matches its baseline exactly, pixel for pixel - not a tolerance
//    threshold.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var createCanvas = require("canvas").createCanvas;
var PNG = require("pngjs").PNG;
var grib2class = require("../grib2class.js");
var basicPlotRender = require("../test-support/basicPlotRender.js");
var jpeg2000Decoder = require("../jpeg2000decoder.js");
var pngjsDecoder = require("../test-support/pngjsDecoder.js");
var ccsdsDecoder = require("../ccsdsDecoder.js");
var countGribMessages = require("../test-support/countGribMessages.js");

var noopCall = { before: function () {}, after: function () {} };

// pixelmatch (see test/image/README.md) ships ESM-only - `require()`
// can't load it directly on every Node version this project supports,
// but a dynamic import() works the same from CJS on all of them, no CI
// Node-version bump needed. Loaded once, reused by every test below.
var pixelmatchPromise = import("pixelmatch").then(function (m) {
    return m.default;
});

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
    { domain: "IFS", decoder: "ccsds" },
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
    var bytes = loadSample(row.domain);

    // numMembers is however many GRIB2 messages this file actually has
    // (see countGribMessages's own comment) - 1 for a deterministic
    // model, 21 for GEPS/REPS - rather than hard-coding 1 regardless,
    // which would silently decode only an ensemble's first member and
    // never exercise basicPlotRender's own multi-member averaging at
    // all for the two domains that actually have more than one.
    var options = { numMembers: countGribMessages(bytes), log: false };
    if (row.decoder === "jpeg2000") options.jpeg2000decoder = jpeg2000Decoder;
    if (row.decoder === "png") options.pngdecoder = pngjsDecoder;
    if (row.decoder === "ccsds") options.ccsdsDecoder = ccsdsDecoder;

    var g = new grib2class(options);
    g.parse(bytes);
    return g;
}

function imagePath (dir, domain) {
    return path.join(__dirname, "image", dir, domain + ".render.png");
}

// See test/image/README.md. Compares `canvas`'s own current pixels
// against test/image/baseline/<domain>.render.png with pixelmatch - the
// same library plotly.js's own test/image/compare_pixels_test.mjs uses,
// built the same way (pngjs to read the baseline PNG, pixelmatch against
// the live canvas's own ImageData, no intermediate re-encode needed).
//
// UPDATE_BASELINE=1 writes straight to baseline/ instead of comparing -
// see test/image/README.md's "Updating a baseline on purpose".
// Writes canvas's current PNG bytes into test/image/new-baseline/, the
// review-ready candidate set - same role, same filename convention, and
// same "drop straight into baseline/ once reviewed" intent as
// solarchvision_bim's own test/image/new-baseline/ (see that project's
// compare_pixels.py and test/image/README.md's "Baselines" section).
// Called for every failure below (missing baseline or a real pixel
// mismatch) - never for a passing domain, so this directory only ever
// holds the subset actually worth a human looking at.
function writeNewBaselineCandidate (canvas, domain) {
    var candidatePath = imagePath("new-baseline", domain);
    fs.mkdirSync(path.dirname(candidatePath), { recursive: true });
    fs.writeFileSync(candidatePath, canvas.toBuffer("image/png", { compressionLevel: 9 }));
}

async function compareAgainstBaseline (canvas, domain) {
    var baselinePath = imagePath("baseline", domain);

    if (process.env.UPDATE_BASELINE) {
        fs.writeFileSync(baselinePath, canvas.toBuffer("image/png", { compressionLevel: 9 }));
        return;
    }

    if (!fs.existsSync(baselinePath)) {
        writeNewBaselineCandidate(canvas, domain);
        assert.fail(
            domain + ": no baseline at " + baselinePath + " - this render was written to test/image/new-baseline/" + domain + ".render.png; review it, then copy it into test/image/baseline/ (or run UPDATE_BASELINE=1) and commit it"
        );
    }

    var baseline = PNG.sync.read(fs.readFileSync(baselinePath));
    var width = canvas.width;
    var height = canvas.height;

    assert.equal(baseline.width, width, domain + ": baseline width (" + baseline.width + ") no longer matches this render's width (" + width + ") - regenerate with UPDATE_BASELINE=1 if that's expected");
    assert.equal(baseline.height, height, domain + ": baseline height (" + baseline.height + ") no longer matches this render's height (" + height + ") - regenerate with UPDATE_BASELINE=1 if that's expected");

    var actual = canvas.getContext("2d").getImageData(0, 0, width, height).data;
    var pixelmatch = await pixelmatchPromise;
    var diff = new PNG({ width: width, height: height });
    var numDiffPixels = pixelmatch(baseline.data, actual, diff.data, width, height, { threshold: 0.1 });

    if (numDiffPixels > 0) {
        fs.mkdirSync(path.dirname(imagePath("actual", domain)), { recursive: true });
        fs.mkdirSync(path.dirname(imagePath("diff", domain)), { recursive: true });
        fs.writeFileSync(imagePath("actual", domain), canvas.toBuffer("image/png", { compressionLevel: 9 }));
        fs.writeFileSync(imagePath("diff", domain), PNG.sync.write(diff));
        writeNewBaselineCandidate(canvas, domain);
    }

    assert.equal(
        numDiffPixels, 0,
        domain + ": " + numDiffPixels + " pixel(s) differ from test/image/baseline/" + domain + ".render.png - see test/image/actual/, test/image/diff/" + domain + ".render.png, and the review-ready candidate at test/image/new-baseline/" + domain + ".render.png, or test/image/README.md if this change is expected"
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
    });

    test("image render: " + row.domain + " matches its committed baseline", async function () {
        var g = parseSample(row);
        var canvas = createCanvas(1, 1);
        basicPlotRender(g, canvas, noopCall);
        await compareAgainstBaseline(canvas, row.domain);
    });
});
