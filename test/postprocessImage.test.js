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
// comment). A third group covers that same view's other panel,
// "Base-Range" (windowed mode), on the same four domains, this time with
// its own drawLocalContour composited on top too (see that group's own
// comment).
//
// Every baseline here also has a colorbar composited below the render
// itself (see appendColorbar) - the gradient from renderColorbar,
// stretched to the image's full width, with min/mid/max value labels
// drawn via ctx.fillText() underneath. In the real demo those labels are
// plain DOM <span>s, not canvas-drawn and not SVG (see demo/index.html's
// own #colorbarMin/Mid/Max) - but a flattened, DOM-less test PNG has
// nothing to put a <span> in, so Canvas 2D's own native text support
// stands in for them here instead.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var createCanvas = require("canvas").createCanvas;
var registerFont = require("canvas").registerFont;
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

// Local copies of demo/render.js's own describeUnit/roundForDisplay/
// formatHoverValue - small, display-only formatting helpers that stayed
// in the demo rather than postprocess.js (same reasoning as
// countGribMessages staying there: a decode/display-labeling concern,
// not a post-processing one), reproduced here just closely enough to
// label a colorbar the same way the real demo's own #colorbarMin/Mid/Max
// spans do, down to the exact 3-decimal rounding.
function describeUnit (grid) {
    var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
    if (!nameAndUnit || typeof nameAndUnit !== "string") return null;
    var match = nameAndUnit.match(/\(([^()]*)\)$/);
    return match ? match[1] : null;
}

function roundForDisplay (value) {
    return (Math.round(value * 1000) / 1000).toString();
}

function formatHoverValue (value, unit) {
    var text = roundForDisplay(value);
    return unit ? text + " " + unit : text;
}

// A colorbar strip - the gradient (renderColorbar) stretched across the
// full width, plus min/mid/max value labels - composited below
// `renderCanvas` into one taller canvas. This is the headless, flattened
// equivalent of the real demo's own colorbar: there, the gradient is a
// <canvas> stretched by CSS and the three labels are plain DOM
// <span>s (#colorbarMin/Mid/Max - see demo/index.html) set via
// .textContent, not SVG and not canvas-drawn - but a flattened test PNG
// has no DOM at all to put spans in, so ctx.fillText() (Canvas 2D's own
// native text support, confirmed working headlessly with node-canvas,
// no new dependency) stands in for them instead.
var COLORBAR_GRADIENT_HEIGHT = 30;
var COLORBAR_LABEL_HEIGHT = 30;
var COLORBAR_HEIGHT = COLORBAR_GRADIENT_HEIGHT + COLORBAR_LABEL_HEIGHT;

// A plain ctx.font = "...sans-serif" would resolve through whatever
// fontconfig default this particular machine happens to have - here
// that's "Inter" (confirmed via `fc-match sans-serif`), which almost
// certainly isn't installed on a fresh CI runner, so the exact
// glyph/anti-aliasing pixels (and therefore this exact-match
// baseline-diff test) would differ there even with nothing actually
// wrong. registerFont loads a specific font FILE directly, bypassing
// fontconfig and the host's installed fonts entirely, so the rendered
// glyphs are the same bytes on any machine. Selawik (test/fonts/selawk.ttf
// - see test/fonts/LICENSE.txt, Microsoft's own SIL Open Font License
// 1.1, redistribution permitted) is vendored here for exactly that
// reason - the same font this project's own sibling,
// archmoj/solarchvision_bim (src/solarchvision_bim/data/font/), already
// bundles for the same purpose (reproducible, bundled UI/label text),
// so the two projects' own generated images share one consistent look.
var COLORBAR_FONT_FAMILY = "grib2class-test-Selawik";
registerFont(path.join(__dirname, "fonts", "selawk.ttf"), { family: COLORBAR_FONT_FAMILY });

// physMin/physMax are the PHYSICAL values the labels should show -
// renderColorbar's own rangeMin/rangeMax are ratios (0..1), not physical
// values (confirmed against demo/render.js's own two call sites:
// renderColorbar(colorbarCanvas) with no args - full 0..1 - for the
// Local-Range/globe colorbar, and
// renderColorbar(localWindowColorbar, windowRatioRange.min,
// windowRatioRange.max) for Base-Range's own sub-range).
//
// gradientRatioRange (optional, {min, max}) is that same ratio sub-range
// for the gradient strip itself - defaulting to the plain 0..1 full
// spectrum (black-blue-white-red-black) for the globe and Local-Range
// callers below, both of which already stretch their own full color
// range across the whole 0..1 span. Base-Range is the one caller that
// passes its own actual windowRatioRange here too: unlike those two, it
// only ever shows ONE side of the full gradient at a time (dark-blue-
// white for the lower half, white-red-dark for the upper half - see
// renderGridToLocalCanvas's own header comment on "windowed" mode), so a
// full black-blue-white-red-black strip under it would show colors that
// never actually appear in the render above - passing the real
// windowRatioRange through keeps the colorbar an honest key for what's
// actually drawn, the same as the demo's own two call sites above.
function appendColorbar (renderCanvas, grid, physMin, physMax, gradientRatioRange) {
    var width = renderCanvas.width;
    var out = createCanvas(width, renderCanvas.height + COLORBAR_HEIGHT);
    var ctx = out.getContext("2d");

    ctx.drawImage(renderCanvas, 0, 0);

    ctx.fillStyle = "white";
    ctx.fillRect(0, renderCanvas.height, width, COLORBAR_HEIGHT);

    var gradientCanvas = createCanvas(1, 1);
    if (gradientRatioRange) {
        postprocess.renderColorbar(gradientCanvas, gradientRatioRange.min, gradientRatioRange.max);
    } else {
        postprocess.renderColorbar(gradientCanvas);
    }
    ctx.drawImage(gradientCanvas, 0, renderCanvas.height, width, COLORBAR_GRADIENT_HEIGHT);
    ctx.strokeStyle = "#ccc";
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, renderCanvas.height + 0.5, width - 1, COLORBAR_GRADIENT_HEIGHT - 1);

    var unit = describeUnit(grid);
    var labelY = renderCanvas.height + COLORBAR_GRADIENT_HEIGHT + COLORBAR_LABEL_HEIGHT / 2;
    ctx.font = "14px " + COLORBAR_FONT_FAMILY;
    ctx.fillStyle = "#333";
    ctx.textBaseline = "middle";

    ctx.textAlign = "left";
    ctx.fillText(formatHoverValue(physMin, unit), 4, labelY);
    ctx.textAlign = "center";
    ctx.fillText(formatHoverValue((physMin + physMax) / 2, unit), width / 2, labelY);
    ctx.textAlign = "right";
    ctx.fillText(formatHoverValue(physMax, unit), width - 4, labelY);

    return out;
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
    return appendColorbar(canvas, g, range.min, range.max);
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
    // "fit" mode's own return value is the window's own {ratioMin,
    // ratioMax} - not yet physical values - since Local-Range stretches
    // to that window's own min/max, not the file's overall range (that's
    // the whole point of this mode vs. "windowed"/Base-Range - see this
    // file's own comment on the two). ratios themselves are defined as
    // (value - globalMin) / (globalMax - globalMin) (computeRatios's own
    // formula), so converting back through the file's own
    // computeDisplayRange recovers the window's real physical min/max
    // for the colorbar.
    var fitRatioRange = postprocess.renderGridToLocalCanvas(g, ratios, canvas, TORONTO_LAT, TORONTO_LON, LOCAL_RADIUS_KM, "fit");
    var globalRange = postprocess.computeDisplayRange(g);
    var span = globalRange.max - globalRange.min;
    var physMin = globalRange.min + fitRatioRange.ratioMin * span;
    var physMax = globalRange.min + fitRatioRange.ratioMax * span;
    return appendColorbar(canvas, g, physMin, physMax);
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

// Base-Range (the "windowed" mode) - the local view's OTHER panel: no
// per-window stretch, just a half of the file's own overall scale shown
// as-is (see renderGridToLocalCanvas's own header comment on "fit" vs
// "windowed", and the LOCAL_RANGE_DOMAINS comment above). "windowed"
// needs its own windowRatioRange picked first, same idea as
// demo/render.js's own pickWindowRatioRange - which half (the file's
// overall lower {0, 0.5} or upper {0.5, 1}) actually contains the
// chosen point, so the local view doesn't render a flat, off-scale block
// of one extreme color for a point nowhere near the half it's asking to
// show. Reimplemented here against the window's own mean value (via
// computeLocalIndexWindow, already exported) rather than
// demo/render.js's own sampleGlobeValues (a bilinearly-interpolated
// single-point sample, kept there as a decode/display concern - see
// countGribMessages's own precedent for that split) - a window mean is
// a perfectly good proxy for "which half" and avoids reimplementing
// interpolation here just to pick a bucket.
//
// Same four domains as Local-Range, same 200km/Toronto center - and
// this time with drawLocalContour composited on top too (threshold =
// the window's own real mean value, not the displayed half's midpoint -
// see pickWindowRatioRangeAndMean's own comment on why), the same
// two-canvas composite drawGlobeContour's own group above already uses.
var BASE_RANGE_DOMAINS = ["GEPS", "GDPS", "RDPS", "HRDPS"];

// Returns both the picked half AND the window's own mean value - the
// mean is reused by renderBaseRangeWithContour as its contour threshold
// (see that function's own comment on why: the midpoint of whichever
// half gets shown is a property of the FIXED half, not of the real data
// in the window, so it isn't guaranteed to actually fall inside the
// window's own real value spread - the mean, by construction, always
// does).
function pickWindowRatioRangeAndMean (grid, centerLat, centerLon, radiusKm, displayRange) {
    var fallback = { range: { min: 0, max: 0.5 }, mean: null };
    if (!displayRange) return fallback;

    var win = postprocess.computeLocalIndexWindow(grid, centerLat, centerLon, radiusKm);
    if (!win) return fallback;

    var nx = grid.Nx;
    var sum = 0;
    var count = 0;
    for (var m = 0; m < grid.DataValues.length; m++) {
        var values = grid.DataValues[m];
        for (var iy = win.iyMin; iy <= win.iyMax; iy++) {
            for (var ix = win.ixMin; ix <= win.ixMax; ix++) {
                var v = values[iy * nx + ix];
                if (isNaN(v)) continue;
                sum += v;
                count++;
            }
        }
    }
    if (count === 0) return fallback;

    var mean = sum / count;
    var midpoint = (displayRange.min + displayRange.max) / 2;
    var range = mean < midpoint ? { min: 0, max: 0.5 } : { min: 0.5, max: 1 };
    return { range: range, mean: mean };
}

function renderBaseRangeWithContour (domain) {
    var g = parseDomain(domain);
    var ratios = postprocess.computeRatios(g);
    var displayRange = postprocess.computeDisplayRange(g);
    var picked = pickWindowRatioRangeAndMean(g, TORONTO_LAT, TORONTO_LON, LOCAL_RADIUS_KM, displayRange);

    var canvas = createCanvas(SIZE, SIZE);
    // "windowed" mode's own return value just echoes back the
    // windowRatioRange it was given (see renderGridToLocalCanvas's own
    // code) - unlike "fit", it never narrows to the window's own actual
    // data extent, since the whole point is to show a fixed, real slice
    // of the shared gradient.
    var usedRange = postprocess.renderGridToLocalCanvas(g, ratios, canvas, TORONTO_LAT, TORONTO_LON, LOCAL_RADIUS_KM, "windowed", picked.range);

    var span = displayRange.max - displayRange.min;
    var physMin = displayRange.min + usedRange.ratioMin * span;
    var physMax = displayRange.min + usedRange.ratioMax * span;
    // The window's own real mean, not the displayed half's midpoint - see
    // pickWindowRatioRangeAndMean's own comment on why only the mean is
    // guaranteed to actually cross real data in the window.
    var threshold = picked.mean;

    var contourCanvas = createCanvas(1, 1);
    postprocess.drawLocalContour(contourCanvas, g, TORONTO_LAT, TORONTO_LON, LOCAL_RADIUS_KM, threshold, { width: SIZE, height: SIZE });
    canvas.getContext("2d").drawImage(contourCanvas, 0, 0, SIZE, SIZE);

    // picked.range (the same {min, max} fed into renderGridToLocalCanvas
    // above, and echoed back unchanged as usedRange.ratioMin/ratioMax for
    // "windowed" mode) is also the gradient's own one-sided ratio range -
    // see appendColorbar's own comment on why Base-Range needs this and
    // the other two callers don't.
    return appendColorbar(canvas, g, physMin, physMax, picked.range);
}

BASE_RANGE_DOMAINS.forEach(function (domain) {
    test("image render: base-range+contour (" + domain + ") - real structure, not blank", function () {
        var canvas = renderBaseRangeWithContour(domain);
        assert.ok(sawDifferentPixel(canvas), domain + ": the base-range render must not be a single uniform color");
    });

    test("image render: base-range+contour (" + domain + ") matches its committed baseline", async function () {
        var canvas = renderBaseRangeWithContour(domain);
        await compareAgainstBaseline(canvas, "base-range-" + domain);
    });
});
