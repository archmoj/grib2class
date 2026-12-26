"use strict";

// Image regression tests for postprocess.js's own flat/globe/local
// renderers - see test/imageRenderSamples.test.js (the plain flat/
// grid-indexed render, at NATIVE resolution, with no overlay) and its
// own header comment for the pipeline this reuses in full (committed
// baseline/, ignored actual/+diff/+new-baseline/, UPDATE_BASELINE=1 to
// regenerate on purpose, exact pixel-for-pixel comparison via
// pixelmatch) - just keyed by "which domain" among the five below, each
// composited at a fixed 600x600, rather than by all 21 real sample
// domains at native resolution.
//
// The first group below composites renderGridToCanvas's own flat, row/
// column raster render with its own contour line (drawFlatContour) on
// top - the demo's own #plot/#plotContour pair. The second composites
// the globe render (renderGridToGlobeCanvas) with its own contour line
// (drawGlobeContour) AND lat/lon graticule (drawGlobeGraticule) on top - the
// demo's own #globeCanvas/#globeContour pair. Both are the same two-
// canvas-stack idea the real demo page itself uses for every view (see
// demo/index.html's own ".plot-contour" CSS comment), just flattened
// into one PNG here rather than kept as two separate <canvas> elements.
// drawFlatContour/drawGlobeContour both clear whatever canvas they're
// given first (each is written to be its own transparent overlay, not
// painted straight onto the data layer), so each has to run on its own
// canvas and get drawImage'd onto the data layer's canvas afterward, not
// called directly on that canvas; drawGlobeGraticule, which never clears, is
// drawn directly onto that same overlay canvas, after drawGlobeContour -
// see that group's own comment for why the order matters there even
// though drawGlobeGraticule itself doesn't clear.
//
// This is also what actually exercises drawFlatContour/drawGlobeContour
// headlessly at all - see postprocess.js's own header comment on the
// `size` parameter this needed before a node-canvas Canvas (no
// getBoundingClientRect()) could call either one.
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
// A third group below covers renderGridToLocalCanvas's own
// "Local-Range" (fit) mode at a fixed 200km radius centered on Toronto,
// for four of those same five domains (not GDWPS - see that group's own
// comment), with drawLocalCrosshair marking that center point. A fourth
// group covers that same view's other panel, "Base-Range" (windowed
// mode), on the same four domains, this time with its own
// drawLocalContour (and the same crosshair) composited on top too (see
// that group's own comment).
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

// registerFont pins the glyph FILE, but not the rasterizer that turns
// those glyphs into pixels - "canvas" links against the host's own
// cairo/freetype/fontconfig build, and different builds can antialias
// the exact same glyph at the exact same position a pixel or two
// differently. In practice that shows up as a couple dozen differing
// pixels confined to the label text strip (COLORBAR_LABEL_HEIGHT) at
// the bottom of every baseline here - never in the data render or the
// gradient strip above it, and never anywhere close to the thousands of
// pixels a real rendering regression (a scan-direction flip, a
// projection bug, a bad color stop) would produce. ALLOWED_DIFF_PIXELS
// below is compareAgainstBaseline's tolerance for exactly that noise -
// see its own comment for why this project can't just vendor its way
// out of this the way it does for fonts.
var ALLOWED_DIFF_PIXELS = 100;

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

// Renders domain's flat, row/column raster view (renderGridToCanvas -
// the demo's own #plot) with its own midpoint-threshold contour
// (drawFlatContour - the demo's own #plotContour) composited on top.
// Until now this was the one of the three drawXContour functions with
// no coverage here at all - it lived only as a closure inside
// demo/render.js, exercised by hand in a real browser (see this file's
// own header comment on why drawGlobeContour/drawLocalContour get real
// pixel baselines rather than a structural-only check); promoted into
// postprocess.js alongside its two siblings, this is what actually
// exercises it headlessly for the first time, with a real baseline to
// catch a regression in where its line lands.
//
// Unlike the globe/local groups below, renderGridToCanvas draws at the
// grid's own NATIVE nx*ny resolution (no SIZE-square scaling built in -
// that only happens in the browser via CSS, object-fit: contain
// shrinking #plot into its square frame), so this has to replicate that
// same letterboxing by hand before compositing: drawFlatContour's own
// screenPos() already computes an identical scale/offsetX/offsetY
// (min(SIZE/nx, SIZE/ny), centered) for its own SIZE-square overlay, so
// using that exact same formula here is what keeps the fill and the
// contour line agreeing on where the grid's own edges land, the same
// way the real page's independently-CSS-scaled #plot and
// independently-JS-scaled #plotContour already have to agree.
// drawImage's own bilinear downscaling (not drawFlatContour's pixel-
// exact math) is what actually produces this composite's pixels, so a
// future change to either one's own rounding could in principle drift
// them apart by a sub-pixel amount without this test catching it - a
// real caveat, but the same one the browser itself already lives with
// (two independently-computed scalings, not one shared one), not a new
// gap introduced here.
function renderFlatWithContour (domain) {
    var g = parseDomain(domain);
    var ratios = postprocess.computeRatios(g);

    var nativeCanvas = createCanvas(g.Nx, g.Ny);
    postprocess.renderGridToCanvas(nativeCanvas, g, ratios);

    var range = postprocess.computeDisplayRange(g);
    var threshold = (range.min + range.max) / 2;
    var contourCanvas = createCanvas(1, 1);
    postprocess.drawFlatContour(contourCanvas, g, threshold, { width: SIZE, height: SIZE });

    var canvas = createCanvas(SIZE, SIZE);
    var ctx = canvas.getContext("2d");
    var scale = Math.min(SIZE / g.Nx, SIZE / g.Ny);
    var w = g.Nx * scale;
    var h = g.Ny * scale;
    var offsetX = (SIZE - w) / 2;
    var offsetY = (SIZE - h) / 2;
    ctx.drawImage(nativeCanvas, offsetX, offsetY, w, h);
    ctx.drawImage(contourCanvas, 0, 0, SIZE, SIZE);

    return appendColorbar(canvas, g, range.min, range.max);
}

DOMAINS.forEach(function (domain) {
    test("image render: flat+contour (" + domain + ") - real structure, not blank", function () {
        var canvas = renderFlatWithContour(domain);
        assert.ok(sawDifferentPixel(canvas), domain + ": the flat+contour render must not be a single uniform color");
    });

    test("image render: flat+contour (" + domain + ") matches its committed baseline", async function () {
        var canvas = renderFlatWithContour(domain);
        await compareAgainstBaseline(canvas, "flat-" + domain);
    });
});

// Renders domain's globe at SIZE x SIZE with its own midpoint-threshold
// contour AND its lat/lon graticule composited on top - see this file's
// own header comment on why drawGlobeContour needs its own separate
// canvas first. drawGlobeGraticule is drawn onto that exact same overlay
// canvas, after drawGlobeContour, never before it - drawGlobeContour's
// own first act on every call is ctx.clearRect() over the whole canvas
// (see its own comment), so a graticule drawn earlier would simply be
// erased. This is also what actually exercises drawGlobeGraticule headlessly
// at all (same reason this file's own header comment gives for
// drawGlobeContour) - until now only a plain-ctx smoke test in
// test/postprocess.test.js ever called it, with no baseline to catch a
// regression in where its lines actually land. pitch/roll/yaw are 0
// here (same as the two calls above), so lon0 is exactly the grid's own
// midpoint longitude and every trig pair collapses to the sin=0/cos=1
// pair it would for any angle of 0 - mirrors demo/render.js's own
// globeCameraBasis() helper, which every one of its 3 call sites
// (including this same graticule) now shares.
function renderGlobeWithContour (domain) {
    var g = parseDomain(domain);
    var ratios = postprocess.computeRatios(g);

    var canvas = createCanvas(SIZE, SIZE);
    var orientation = { pitch: 0, roll: 0, yaw: 0 };
    postprocess.renderGridToGlobeCanvas(canvas, g, ratios, orientation, createCanvas);

    var range = postprocess.computeDisplayRange(g);
    var threshold = (range.min + range.max) / 2;
    var contourCanvas = createCanvas(1, 1);
    postprocess.drawGlobeContour(contourCanvas, g, orientation, threshold, { width: SIZE, height: SIZE });

    var midLonLat = g.getLonLat(Math.floor((g.Nx - 1) / 2), Math.floor((g.Ny - 1) / 2));
    var lon0 = midLonLat[0] * Math.PI / 180;
    var lat0 = midLonLat[1] * Math.PI / 180;
    var margin = Math.max(2, Math.round(SIZE / 300));
    postprocess.drawGlobeGraticule(contourCanvas.getContext("2d"), {
        cx: SIZE / 2, cy: SIZE / 2, radius: SIZE / 2 - margin,
        lon0: lon0, sinLat0: Math.sin(lat0), cosLat0: Math.cos(lat0),
        cosRoll: 1, sinRoll: 0, cosPitch: 1, sinPitch: 0
    }, SIZE);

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
        // Only ever written as a candidate for a human to look at and
        // decide whether to adopt - a non-zero diff within
        // ALLOWED_DIFF_PIXELS still passes below without anyone needing
        // to touch baseline/, this is purely for the case someone wants
        // to inspect what the (allowed, or failing) difference actually
        // looked like.
        writeNewBaselineCandidate(canvas, name);
    }

    // See ALLOWED_DIFF_PIXELS's own comment above (by registerFont) -
    // this is cross-machine font-rasterization noise in the colorbar
    // label text, not a real-regression allowance: it's two orders of
    // magnitude below what an actual rendering bug would produce here.
    assert.ok(
        numDiffPixels <= ALLOWED_DIFF_PIXELS,
        name + ": " + numDiffPixels + " pixel(s) differ from test/image/baseline/postprocess-" + name + ".render.png (more than the " + ALLOWED_DIFF_PIXELS + "-pixel font-rasterization allowance) - see test/image/actual/, test/image/diff/, and the review-ready candidate at test/image/new-baseline/postprocess-" + name + ".render.png, or test/image/README.md if this change is expected"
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
// The {lat, lon, radiusKm} bundle renderGridToLocalCanvas/drawLocalContour
// both take in place of 3 loose positional numbers - see
// renderGridToLocalCanvas's own comment in postprocess.js.
var TORONTO_WHERE = { lat: TORONTO_LAT, lon: TORONTO_LON, radiusKm: LOCAL_RADIUS_KM };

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
    var fitRatioRange = postprocess.renderGridToLocalCanvas(canvas, g, ratios, TORONTO_WHERE, "fit");
    // drawLocalCrosshair never clears (unlike drawLocalContour/
    // drawGlobeContour, it's just 2 strokes - see its own comment), so
    // unlike the contour groups below this needs no separate overlay
    // canvas: it's safe straight on top of the data `canvas` itself.
    // This is also what actually exercises drawLocalCrosshair headlessly
    // at all - until now only a plain-ctx smoke test in
    // test/postprocess.test.js ever called it, with no baseline to catch
    // a regression in where its lines actually land. Marks the exact
    // same TORONTO_LAT/TORONTO_LON center every one of these local-view
    // baselines is already built around, mirroring demo/render.js's own
    // redrawLocalContour, which now draws this on both of its panels too.
    postprocess.drawLocalCrosshair(canvas.getContext("2d"), SIZE / 2, SIZE / 2, SIZE);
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
    var usedRange = postprocess.renderGridToLocalCanvas(canvas, g, ratios, TORONTO_WHERE, "windowed", picked.range);

    var span = displayRange.max - displayRange.min;
    var physMin = displayRange.min + usedRange.ratioMin * span;
    var physMax = displayRange.min + usedRange.ratioMax * span;
    // The window's own real mean, not the displayed half's midpoint - see
    // pickWindowRatioRangeAndMean's own comment on why only the mean is
    // guaranteed to actually cross real data in the window.
    var threshold = picked.mean;

    var contourCanvas = createCanvas(1, 1);
    postprocess.drawLocalContour(contourCanvas, g, TORONTO_WHERE, threshold, { width: SIZE, height: SIZE });
    // After drawLocalContour, never before it - same reason as the globe
    // group's drawGlobeGraticule placement above: drawLocalContour's own
    // first act is to clearRect() the whole overlay (see its own
    // comment), so this has to land on the same canvas afterward, not on
    // a separate one or before the contour call. Mirrors
    // demo/render.js's own redrawLocalContour, which runs this on the
    // exact same overlay canvas right after drawLocalContour for the
    // same reason.
    postprocess.drawLocalCrosshair(contourCanvas.getContext("2d"), SIZE / 2, SIZE / 2, SIZE);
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

// Multi-lake composite, same 200km/Toronto center as the two groups
// above - but instead of one of the five named model domains, this
// combines THREE separately-gridded Great Lakes wave domains into one
// local view. Each Lake-*.grib2 in test/grib2_samples/ is its own
// tight, independent regional grid cropped to roughly that one lake's
// own footprint (confirmed by their actual extents - Lake-Erie
// 398x210 covering lon -83.6..-78.7/lat 41.2..43.1, Lake-Ontario
// 348x158 covering -80.0..-75.7/43.1..44.5, Lake-Huron-Michigan
// 698x573 covering -88.2..-79.5/41.4..46.6, Lake-Superior 658x318
// covering -92.3..-84.2/46.3..49.1) - none of them has another lake's
// water anywhere in its own data, so no single one of these files, at
// any radius, can show a second lake the way a genuinely combined grid
// (test/grib2_samples/GLWU.grib2 happens to be exactly that - the
// whole Great Lakes basin in one grid - but isn't used here) would.
// Showing more than one lake therefore means rendering each lake's own
// grid separately and compositing the results, not a single call into
// a single grid.
//
// Of the four lake domains, only three actually reach the 200km/Toronto
// window at all (checked via computeLocalIndexWindow): Lake-Erie,
// Lake-Huron-Michigan (its southern end, Georgian Bay side) and
// Lake-Ontario itself, which Toronto sits directly on. Lake-Superior's
// own window doesn't overlap this one at all (its nearest edge is
// several hundred km further north) - its computeLocalIndexWindow
// returns null, with no pixels to draw, so it's left out rather than
// carried along as a silent no-op.
var LAKE_DOMAINS = ["Lake-Erie", "Lake-Huron-Michigan", "Lake-Ontario"];

// Each lake file has its own independent computeDisplayRange (its own
// file-wide physical min/max), so running computeRatios on each
// separately and compositing the results would let "red" mean a
// different wave height in each lake's own patch of the final image -
// a reasonable rule for one domain at a time, but not when three are
// shown side by side in what reads as a single scene with one shared
// colorbar. This computes ONE physical {min, max, mean} by pooling
// every real (non-NaN) point inside each grid's own local window
// together, so all three lakes can be colored against the same scale.
function collectWindowValues (grids, centerLat, centerLon, radiusKm) {
    var min = Infinity;
    var max = -Infinity;
    var sum = 0;
    var count = 0;
    grids.forEach(function (grid) {
        var win = postprocess.computeLocalIndexWindow(grid, centerLat, centerLon, radiusKm);
        if (!win) return; // this grid's own window doesn't reach here at all
        var nx = grid.Nx;
        for (var m = 0; m < grid.DataValues.length; m++) {
            var values = grid.DataValues[m];
            for (var iy = win.iyMin; iy <= win.iyMax; iy++) {
                for (var ix = win.ixMin; ix <= win.ixMax; ix++) {
                    var v = values[iy * nx + ix];
                    if (isNaN(v)) continue;
                    if (v < min) min = v;
                    if (v > max) max = v;
                    sum += v;
                    count++;
                }
            }
        }
    });
    if (count === 0) return null;
    return { min: min, max: max, mean: sum / count };
}

// computeRatios' own formula ((value - min) / (max - min)), just fed an
// externally-chosen {min, max} (collectWindowValues' shared pool) rather
// than recomputing it from this one grid's own file-wide range - the
// result is a ratios array renderGridToLocalCanvas can draw exactly like
// any other, already expressed on the shared 0..1 scale all three lakes
// are meant to share.
function remapRatiosToSharedRange (grid, sharedMin, sharedMax) {
    var nPoints = grid.Nx * grid.Ny;
    var span = sharedMax - sharedMin;
    var values = grid.DataValues[0];
    var ratios = [];
    for (var i = 0; i < nPoints; i++) {
        var v = values[i];
        if (isNaN(v)) continue;
        ratios[i] = span > 0 ? (v - sharedMin) / span : 0.5;
    }
    return ratios;
}

// renderGridToLocalCanvas's own colorFor() paints a NaN/missing point as
// a specific pale gray, not a hole - every point inside a grid's own
// (padded) index window gets an opaque pixel one way or another, real
// data or this fill (see colorFor's own comment: "NaN/near-midpoint
// reads as pale, not a hole"). Derived here from
// postprocess.DEFAULT_NO_DATA_COLOR itself (via the same blendOverColor()
// renderGridToLocalCanvas uses internally) rather than a hand-copied
// number, so this stays in sync automatically if that default is ever
// retuned - see DEFAULT_NO_DATA_COLOR's own comment in postprocess.js for
// why it's a plain exported value instead of a getter/setter. No REAL
// colorScale() output can ever land on this exact triple: colorScale()
// always forces at least one of r/b to a literal 0 before blending (r=0
// for a ratio below the midpoint, b=0 above it), so a blended r and b
// only come out equal when alpha is 0 - which blends to pure white
// (255,255,255), not this pale gray. That makes it a reliable, exact "no
// data here" fingerprint, independent of what any lake's own real values
// happen to look like.
var NAN_FILL_GRAY = Math.round(postprocess.blendOverColor(postprocess.DEFAULT_NO_DATA_COLOR).r);
function isNanFillPixel (data, p) {
    return data[p] === NAN_FILL_GRAY && data[p + 1] === NAN_FILL_GRAY && data[p + 2] === NAN_FILL_GRAY;
}

// Renders each of grids/ratios' own local views onto its OWN canvas (not
// three calls into one shared canvas directly, because
// renderGridToLocalCanvas paints via ctx.putImageData() - see its own
// header comment on why; Gouraud-shading the quad-fill pass needs direct
// per-pixel writes - and putImageData replaces whatever pixels were
// already there outright rather than alpha-blending, so a second grid's
// own call would stomp the first grid's already-drawn lake rather than
// leaving it alone), then merges each layer onto one shared canvas by
// hand rather than a plain ctx.drawImage(layer, 0, 0).
//
// A plain drawImage was this function's first version, on the
// assumption that these three lakes' own windows never overlap each
// other's real DATA (true) and so could never stomp one another (false -
// caught by directly comparing a naive composite's output against each
// layer rendered alone): each lake's own padded index WINDOW is a
// rectangle in that lake's own geographic bounding box, and that
// rectangle routinely extends well past the lake's own shoreline - often
// far enough to cover part of a NEIGHBORING lake's real water, just with
// NaN there (it's land, or simply not this lake, from this grid's own
// point of view). drawImage paints that NaN fill fully opaque exactly
// like real data, so whichever lake happens to be LAST in the forEach
// below would silently paint its own "no data here" gray straight over
// an earlier lake's real, already-drawn water (confirmed losing ~30,000
// of Lake-Erie's own real pixels to Lake-Huron-Michigan's gray fill, in
// the array order below, before this fix).
//
// isNanFillPixel's exact fingerprint fixes this with one rule, applied
// per pixel regardless of draw order: real data always wins. A layer's
// pixel is only written onto the composite if the composite doesn't
// already hold real data there - so the first lake to claim a pixel with
// real water keeps it, and a later lake's gray fill (or even another
// lake's own gray fill) can only ever fill in a pixel nothing has
// claimed yet, never overwrite one that has.
function mergeLocalLayerOnto (compositeCtx, layerCanvas, size) {
    var compositeImg = compositeCtx.getImageData(0, 0, size, size);
    var layerImg = layerCanvas.getContext("2d").getImageData(0, 0, size, size);
    var cData = compositeImg.data;
    var lData = layerImg.data;
    for (var p = 0; p < cData.length; p += 4) {
        if (lData[p + 3] === 0) continue; // this layer never touched this pixel
        if (cData[p + 3] !== 0 && !isNanFillPixel(cData, p)) continue; // composite already holds REAL data here - never overwritten
        cData[p] = lData[p];
        cData[p + 1] = lData[p + 1];
        cData[p + 2] = lData[p + 2];
        cData[p + 3] = lData[p + 3];
    }
    compositeCtx.putImageData(compositeImg, 0, 0);
}

function compositeLocalRenders (grids, sharedRatiosFor, mode, windowRatioRange) {
    var composite = createCanvas(SIZE, SIZE);
    var compositeCtx = composite.getContext("2d");

    // Pre-filled with the exact same NaN-fill gray every lake's own
    // "no data here" cells already use, rather than left transparent (the
    // canvas's own default) - mergeLocalLayerOnto's own rule ("don't
    // overwrite real data") treats this pre-fill exactly like any other
    // lake's gray fill, since it's the identical (191,191,191) pixel: a
    // real lake underneath still wins, an untouched pixel (no lake's own
    // window reaches it at all) just keeps this color instead of falling
    // through to the page's white background. Without this, a point no
    // lake's window reaches at all (land well away from all three -
    // see this function's own caller comment) reads as plain white,
    // visually indistinguishable from "there's nothing to show here" -
    // but a point a lake's window DOES reach, that just happens to be
    // land there, reads as gray - two different reasons for "no lake
    // water here" that shouldn't look like two different things.
    compositeCtx.fillStyle = "rgb(" + NAN_FILL_GRAY + ", " + NAN_FILL_GRAY + ", " + NAN_FILL_GRAY + ")";
    compositeCtx.fillRect(0, 0, SIZE, SIZE);

    grids.forEach(function (grid) {
        var win = postprocess.computeLocalIndexWindow(grid, TORONTO_LAT, TORONTO_LON, LOCAL_RADIUS_KM);
        if (!win) return;
        var layer = createCanvas(SIZE, SIZE);
        postprocess.renderGridToLocalCanvas(layer, grid, sharedRatiosFor(grid), TORONTO_WHERE, mode, windowRatioRange);
        mergeLocalLayerOnto(compositeCtx, layer, SIZE);
    });
    return composite;
}

// Fit-mode equivalent for the composite: there's no single grid for
// "fit" mode to stretch to its own window min/max (see
// renderGridToLocalCanvas's own "fit" vs "windowed" distinction), so
// this reproduces fit's own full-contrast stretch manually - remap
// every lake's real values into 0..1 against the SHARED pooled
// {min, max} (not each lake's own), then draw with "windowed" mode and
// an explicit {0, 1} range, which (unlike an actual fit-mode call) just
// clamps-and-colors its input as-is with no further remap - exactly a
// no-op here, since the ratios are already 0..1 by construction. The
// net effect is the same full black-blue-white-red-black contrast
// range Local-Range's own single-domain renders use, just keyed to one
// scale shared by all three lakes instead of three independent ones.
function renderLakesLocalRange () {
    var grids = LAKE_DOMAINS.map(parseDomain);
    var pooled = collectWindowValues(grids, TORONTO_LAT, TORONTO_LON, LOCAL_RADIUS_KM);
    var canvas = compositeLocalRenders(grids, function (grid) {
        return remapRatiosToSharedRange(grid, pooled.min, pooled.max);
    }, "windowed", { min: 0, max: 1 });
    return appendColorbar(canvas, grids[0], pooled.min, pooled.max);
}

// Base-Range equivalent: same one-sided-half idea as
// pickWindowRatioRangeAndMean above, but the "which half" decision and
// the contour threshold are both made ONCE from the pooled mean across
// all three lakes, not per-lake - so every lake composited here is
// judged against, and colored against, the exact same real slice of
// the gradient, and wherever a contour line does appear, it marks the
// same physical wave height everywhere in the image.
//
// "wherever a contour line does appear" is deliberate: at this exact
// 200km/Toronto view, only Lake-Huron-Michigan reliably shows one for
// the bundled sample data. Traced directly (dumping drawLocalContour's
// own moveTo/lineTo calls): Lake-Erie's and Lake-Ontario's own crossing
// segments for the pooled mean are real (their own window data does
// span it), but they land right at or just past the very edge of this
// 600x600 frame - both lakes only poke a small sliver into a Toronto-
// centered 200km circle in the first place (see LAKE_DOMAINS' own
// comment on their real extents), and the wave-height variation that
// actually crosses the shared mean apparently sits in the larger part
// of each lake that this particular radius doesn't reach. This isn't a
// bug in drawLocalContour or in pickWindowRatioRangeAndMean's own
// "the mean always crosses real data in the window" guarantee - that
// guarantee is about the rectangular INDEX window (padded, deliberately
// a bit larger than the visible circle - see renderGridToLocalCanvas's
// own comment on that padding), not about where on screen the crossing
// ends up. Kept as-is rather than reaching for a different radius or
// center for this group alone: the whole point was the same real view
// as the HRDPS/RDPS/etc. groups above, and the colored fill already
// shows all three lakes clearly even where the contour doesn't draw.
function renderLakesBaseRangeWithContour () {
    var grids = LAKE_DOMAINS.map(parseDomain);
    var pooled = collectWindowValues(grids, TORONTO_LAT, TORONTO_LON, LOCAL_RADIUS_KM);
    var midpoint = (pooled.min + pooled.max) / 2;
    var half = pooled.mean < midpoint ? { min: 0, max: 0.5 } : { min: 0.5, max: 1 };

    var canvas = compositeLocalRenders(grids, function (grid) {
        return remapRatiosToSharedRange(grid, pooled.min, pooled.max);
    }, "windowed", half);

    var contourComposite = createCanvas(SIZE, SIZE);
    var contourCompositeCtx = contourComposite.getContext("2d");
    grids.forEach(function (grid) {
        var win = postprocess.computeLocalIndexWindow(grid, TORONTO_LAT, TORONTO_LON, LOCAL_RADIUS_KM);
        if (!win) return;
        var contourCanvas = createCanvas(1, 1);
        postprocess.drawLocalContour(contourCanvas, grid, TORONTO_WHERE, pooled.mean, { width: SIZE, height: SIZE });
        contourCompositeCtx.drawImage(contourCanvas, 0, 0, SIZE, SIZE);
    });
    canvas.getContext("2d").drawImage(contourComposite, 0, 0);

    var physMin = pooled.min + half.min * (pooled.max - pooled.min);
    var physMax = pooled.min + half.max * (pooled.max - pooled.min);
    return appendColorbar(canvas, grids[0], physMin, physMax, half);
}

[
    { name: "Lakes (local-range)", baseline: "local-range-Lakes", render: renderLakesLocalRange },
    { name: "Lakes (base-range+contour)", baseline: "base-range-Lakes", render: renderLakesBaseRangeWithContour }
].forEach(function (entry) {
    test("image render: " + entry.name + " - real structure, not blank", function () {
        var canvas = entry.render();
        assert.ok(sawDifferentPixel(canvas), entry.name + ": the composite render must not be a single uniform color");
    });

    test("image render: " + entry.name + " matches its committed baseline", async function () {
        var canvas = entry.render();
        await compareAgainstBaseline(canvas, entry.baseline);
    });
});
