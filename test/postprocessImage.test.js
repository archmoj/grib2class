"use strict";

// Image regression tests for postprocess.js's own globe renderer - see
// test/imageRenderSamples.test.js (the plain flat/grid-indexed render)
// and its own header comment for the pipeline this reuses in full
// (committed baseline/, ignored actual/+diff/+new-baseline/,
// UPDATE_BASELINE=1 to regenerate on purpose, exact pixel-for-pixel
// comparison via pixelmatch) - just keyed by "which domain" among the
// five below, each composited at a fixed 600x600, rather than by all 21
// real sample domains at native resolution.
//
// Each baseline is the globe render (renderGridToGlobeCanvas) with its
// own contour line (drawGlobeContour) composited on top into a single
// image - the same two-canvas-stack the real demo page itself uses
// (#globeCanvas under #globeContour - see demo/index.html's own
// ".plot-contour" CSS comment), just flattened into one PNG here rather
// than kept as two separate <canvas> elements. drawGlobeContour clears
// whatever canvas it's given first (it's written to be its own
// transparent overlay, not painted straight onto the data layer), so it
// has to run on its own canvas and get drawImage'd onto the globe's
// canvas afterward, not called directly on the globe's own canvas.
//
// This is also what actually exercises drawGlobeContour headlessly at
// all - see postprocess.js's own header comment on the `size` parameter
// this needed before a node-canvas Canvas (no getBoundingClientRect())
// could call it.
//
// Five real domains, not all 21 - these are the ECCC (Environment and
// Climate Change Canada) MSC Datamart domains from this project's own
// README ("Want fresher data than the bundled samples?" section) and
// the live-data discussion that preceded this file: GDPS/GEPS (global,
// deterministic/ensemble), RDPS/HRDPS (regional Canada,
// deterministic/high-res), GDWPS (global wave). All five decode with
// the bundled jpeg2000 decoder, same as RAP/GDPS/etc. in
// imageRenderSamples.test.js's own DOMAINS table.
//
// makeGlobeProjector centers pitch=roll=yaw=0 on the grid's own
// lon/lat midpoint (see its own code), so this needs no per-domain
// camera tuning - a regional domain like HRDPS centers on itself
// exactly as cleanly as a global one like GDPS.
//
// A second group below covers renderGridToLocalCanvas's own
// "Local-Range" (fit) mode at a fixed 200km radius centered on Toronto,
// for four of those same five domains (not GDWPS - see that group's own
// comment).

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var createCanvas = require("canvas").createCanvas;
var PNG = require("pngjs").PNG;
var grib2class = require("../grib2class.js");
var jpeg2000Decoder = require("../jpeg2000decoder.js");
var postprocess = require("../postprocess.js");
var countGribMessages = require("../test-support/countGribMessages.js");

var pixelmatchPromise = import("pixelmatch").then(function (m) {
    return m.default;
});

var SIZE = 600;

var DOMAINS = ["GEPS", "GDPS", "RDPS", "HRDPS", "GDWPS"];

function parseDomain (domain) {
    var bytes = fs.readFileSync(path.join(__dirname, "grib2_samples", domain + ".grib2"));
    var g = new grib2class({
        numMembers: countGribMessages(bytes),
        log: false,
        jpeg2000decoder: jpeg2000Decoder
    });
    g.parse(bytes);
    return g;
}

// Same local-copy convention as postprocess.test.js's own
// sawDifferentPixel - not shared/exported, kept private to this file.
function sawDifferentPixel (canvas) {
    var img = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    var first = img.data[0];
    for (var p = 0; p < img.data.length; p += 4) {
        if (img.data[p] !== first) return true;
    }
    return false;
}

// Renders domain's globe at SIZE x SIZE with its own midpoint-threshold
// contour composited on top - see this file's own header comment on why
// drawGlobeContour needs its own separate canvas first.
function renderGlobeWithContour (domain) {
    var g = parseDomain(domain);
    var ratios = postprocess.computeRatios(g);

    var canvas = createCanvas(SIZE, SIZE);
    postprocess.renderGridToGlobeCanvas(g, ratios, canvas, 0, 0, 0, createCanvas);

    var range = postprocess.computeDisplayRange(g);
    var threshold = (range.min + range.max) / 2;
    var contourCanvas = createCanvas(1, 1);
    postprocess.drawGlobeContour(contourCanvas, g, 0, 0, 0, threshold, { width: SIZE, height: SIZE });

    canvas.getContext("2d").drawImage(contourCanvas, 0, 0, SIZE, SIZE);
    return canvas;
}

// `name` is a full "postprocess-" suffix (e.g. "globe-GDPS" or
// "local-range-RDPS") - kept as one opaque string rather than
// dir/kind/domain parts, since compareAgainstBaseline's own messages
// just need a single label, not a structured one.
function imagePath (dir, name) {
    return path.join(__dirname, "image", dir, "postprocess-" + name + ".render.png");
}

// Same helper as imageRenderSamples.test.js's own writeNewBaselineCandidate/
// compareAgainstBaseline - see that file's own header comment for the
// full rationale (UPDATE_BASELINE=1, review-ready new-baseline/
// candidates, exact pixel-for-pixel comparison since this pipeline is
// fully deterministic).
function writeNewBaselineCandidate (canvas, name) {
    var candidatePath = imagePath("new-baseline", name);
    fs.mkdirSync(path.dirname(candidatePath), { recursive: true });
    fs.writeFileSync(candidatePath, canvas.toBuffer("image/png", { compressionLevel: 9 }));
}

async function compareAgainstBaseline (canvas, name) {
    var baselinePath = imagePath("baseline", name);

    if (process.env.UPDATE_BASELINE) {
        fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
        fs.writeFileSync(baselinePath, canvas.toBuffer("image/png", { compressionLevel: 9 }));
        return;
    }

    if (!fs.existsSync(baselinePath)) {
        writeNewBaselineCandidate(canvas, name);
        assert.fail(
            name + ": no baseline at " + baselinePath + " - this render was written to test/image/new-baseline/postprocess-" + name + ".render.png; review it, then copy it into test/image/baseline/ (or run UPDATE_BASELINE=1) and commit it"
        );
    }

    var baseline = PNG.sync.read(fs.readFileSync(baselinePath));
    var width = canvas.width;
    var height = canvas.height;

    assert.equal(baseline.width, width, name + ": baseline width (" + baseline.width + ") no longer matches this render's width (" + width + ") - regenerate with UPDATE_BASELINE=1 if that's expected");
    assert.equal(baseline.height, height, name + ": baseline height (" + baseline.height + ") no longer matches this render's height (" + height + ") - regenerate with UPDATE_BASELINE=1 if that's expected");

    var actual = canvas.getContext("2d").getImageData(0, 0, width, height).data;
    var pixelmatch = await pixelmatchPromise;
    var diff = new PNG({ width: width, height: height });
    var numDiffPixels = pixelmatch(baseline.data, actual, diff.data, width, height, { threshold: 0.1 });

    if (numDiffPixels > 0) {
        fs.mkdirSync(path.dirname(imagePath("actual", name)), { recursive: true });
        fs.mkdirSync(path.dirname(imagePath("diff", name)), { recursive: true });
        fs.writeFileSync(imagePath("actual", name), canvas.toBuffer("image/png", { compressionLevel: 9 }));
        fs.writeFileSync(imagePath("diff", name), PNG.sync.write(diff));
        writeNewBaselineCandidate(canvas, name);
    }

    assert.equal(
        numDiffPixels, 0,
        name + ": " + numDiffPixels + " pixel(s) differ from test/image/baseline/postprocess-" + name + ".render.png - see test/image/actual/, test/image/diff/, and the review-ready candidate at test/image/new-baseline/postprocess-" + name + ".render.png, or test/image/README.md if this change is expected"
    );
}

DOMAINS.forEach(function (domain) {
    test("image render: globe+contour (" + domain + ") - real structure, not blank", function () {
        var canvas = renderGlobeWithContour(domain);
        assert.ok(sawDifferentPixel(canvas), domain + ": the globe render must not be a single uniform color");
    });

    test("image render: globe+contour (" + domain + ") matches its committed baseline", async function () {
        var canvas = renderGlobeWithContour(domain);
        await compareAgainstBaseline(canvas, "globe-" + domain);
    });
});

// Local-Range view (the "fit" mode - see demo/index.html's own panel
// label discussion: "Local-Range" stretches the chosen window's own
// min/max for maximum contrast, as opposed to "Base-Range" which shows
// a half of the file's overall scale with no stretch) at a fixed
// 200km radius, centered on Toronto - well inside all four of these
// domains' own real coverage (RDPS/HRDPS are Canada-regional; GEPS/GDPS
// are global), same center RAP's own local-view coverage used
// previously. Only four domains here, not GDWPS - a wave model's
// temperature-style diverging colorscale isn't a meaningful "local
// view" subject the way a deterministic/ensemble surface field is.
var LOCAL_RANGE_DOMAINS = ["GEPS", "GDPS", "RDPS", "HRDPS"];
var LOCAL_RADIUS_KM = 200;
var TORONTO_LAT = 43.6532;
var TORONTO_LON = -79.3832;

function renderLocalRange (domain) {
    var g = parseDomain(domain);
    var ratios = postprocess.computeRatios(g);
    var canvas = createCanvas(SIZE, SIZE);
    postprocess.renderGridToLocalCanvas(g, ratios, canvas, TORONTO_LAT, TORONTO_LON, LOCAL_RADIUS_KM, "fit");
    return canvas;
}

LOCAL_RANGE_DOMAINS.forEach(function (domain) {
    test("image render: local-range (" + domain + ") - real structure, not blank", function () {
        var canvas = renderLocalRange(domain);
        assert.ok(sawDifferentPixel(canvas), domain + ": the local-range render must not be a single uniform color");
    });

    test("image render: local-range (" + domain + ") matches its committed baseline", async function () {
        var canvas = renderLocalRange(domain);
        await compareAgainstBaseline(canvas, "local-range-" + domain);
    });
});
