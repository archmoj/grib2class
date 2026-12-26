"use strict";

// Tests for postprocess.js (require("grib2class/postprocess")) - see
// its own header comment for what lives here and why. Before this file,
// none of this logic had any automated coverage at all: it only ever
// lived in demo/render.js, exercised by hand in a real browser, not by
// `npm test` (see ringSamples.test.js's own comment on
// isCategoricalVariable/isCircularDirectionVariable for a second,
// already-known instance of exactly that gap). This gives the pure data
// utilities and the canvas renderers the same kind of coverage
// grib2class.js's own decode logic already has - structural checks for
// the renderers (same discipline as imageRenderSamples.test.js: real
// variation, not blank/uniform - not a pixel-perfect baseline, which
// would be brittle against legitimate future rendering changes here)
// and direct value checks for the pure functions.
//
// Three of postprocess.js's own canvas functions, drawFlatContour,
// drawLocalContour and drawGlobeContour, are deliberately NOT exercised
// here - not because they can't be run headlessly (they can, via their
// own trailing `size` parameter - see postprocess.js's own header
// comment), but because test/postprocessImage.test.js already covers
// all three directly, with real pixel-baseline images rather than just a
// structural check. Every other canvas function here takes either a
// plain ctx or a canvas whose width/height it sets itself, so
// node-canvas covers them fully.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var createCanvas = require("canvas").createCanvas;
var grib2class = require("../grib2class.js");
var postprocess = require("../postprocess.js");

function loadFixture (name) {
    return fs.readFileSync(path.join(__dirname, "resources", name));
}

function loadSample (name) {
    return fs.readFileSync(path.join(__dirname, "grib2_samples", name + ".grib2"));
}

function parseSample (name) {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(loadSample(name));
    return g;
}

// 16x31 points, one member, real variation - the same small synthetic
// fixture imageRender.test.js already uses, so this reads one real
// decoded grid rather than hand-building a fake one.
function parseSmallFixture () {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(loadFixture("simple-packing-ramp-496pts.grib2"));
    return g;
}

function sawDifferentPixel (canvas) {
    var img = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    var first = img.data[0];
    for (var p = 0; p < img.data.length; p += 4) {
        if (img.data[p] !== first) return true;
    }
    return false;
}

// ---- Pure data utilities ----

test("computeRatios(): normalizes a real grid's own values into 0..1, skipping NaN", function () {
    var g = parseSmallFixture();
    var ratios = postprocess.computeRatios(g);
    assert.equal(ratios.length <= g.Nx * g.Ny, true);
    var sawZero = false;
    var sawOne = false;
    ratios.forEach(function (r) {
        assert.ok(r >= 0 && r <= 1, "ratio out of 0..1: " + r);
        if (r === 0) sawZero = true;
        if (r === 1) sawOne = true;
    });
    // A single-member field's own min/max ratio always touches both
    // ends exactly (see computeRatios' own header comment).
    assert.ok(sawZero, "no ratio actually hit 0 (the field's own min)");
    assert.ok(sawOne, "no ratio actually hit 1 (the field's own max)");
});

test("computeDisplayRange(): returns the real min/max in physical units, null when every value is NaN", function () {
    var g = parseSmallFixture();
    var range = postprocess.computeDisplayRange(g);
    assert.ok(range.min < range.max, "a real fixture must show actual variation");

    var allNaN = new grib2class({ numMembers: 1, log: false });
    allNaN.Nx = 2;
    allNaN.Ny = 1;
    allNaN.DataValues = [[NaN, NaN]];
    assert.equal(postprocess.computeDisplayRange(allNaN), null);
});

test("colorscale(): fully-opaque black at the two ends, half-saturated at the quarter points, fully transparent at the midpoint", function () {
    // The two ends (0 and 1) are each as far as possible from the
    // midpoint (|v|=1), so each is fully OPAQUE (a=1) black - not
    // transparent; a=0 only happens exactly at the midpoint (0.5),
    // where this diverging scale is meant to fade to whatever's behind
    // it (see this function's own header comment).
    var start = postprocess.colorscale(0);
    assert.ok(Math.abs(start.a - 1) < 1e-9 && start.r === 0 && Math.abs(start.b) < 1e-9);

    var end = postprocess.colorscale(1);
    assert.ok(Math.abs(end.a - 1) < 1e-9 && end.b === 0 && Math.abs(end.r) < 1e-9);

    var mid = postprocess.colorscale(0.5);
    assert.equal(mid.a, 0, "ratio 0.5 (the field's own midpoint) must read as fully transparent (pale), not a hole");

    var blue = postprocess.colorscale(0.25);
    assert.ok(Math.abs(blue.b - 1) < 1e-9 && blue.r === 0, "0.25 must be fully blue");
    assert.ok(Math.abs(blue.a - 0.5) < 1e-9, "0.25 is halfway to the midpoint, so only half-saturated");

    var red = postprocess.colorscale(0.75);
    assert.ok(Math.abs(red.r - 1) < 1e-9 && red.b === 0, "0.75 must be fully red");
    assert.ok(Math.abs(red.a - 0.5) < 1e-9, "0.75 is halfway to the midpoint, so only half-saturated");
});

test("blendOverColor(): a=0 keeps the background untouched, a=1 is the color itself at full strength", function () {
    var bg = postprocess.blendOverColor({ r: 1, g: 0, b: 0, a: 0 }, 10, 20, 30);
    assert.deepEqual(bg, { r: 10, g: 20, b: 30 });

    var full = postprocess.blendOverColor({ r: 1, g: 0.5, b: 0, a: 1 }, 10, 20, 30);
    assert.deepEqual(full, { r: 255, g: 127.5, b: 0 });

    // Default background is opaque white - every current caller's own
    // assumption (see this function's own header comment).
    assert.deepEqual(postprocess.blendOverColor({ r: 0, g: 0, b: 0, a: 1 }), { r: 0, g: 0, b: 0 });
});

test("flatRowIsFlipped(): agrees with a direct getLonLat() check on a real global grid (GFS)", function () {
    var g = parseSample("GFS");
    var latAtRow0 = g.getLonLat(Math.floor((g.Nx - 1) / 2), 0)[1];
    var latAtLastRow = g.getLonLat(Math.floor((g.Nx - 1) / 2), g.Ny - 1)[1];
    assert.equal(postprocess.flatRowIsFlipped(g), latAtRow0 < latAtLastRow);
});

test("computeLocalIndexWindow(): a real center point on a real global grid (GFS) returns a sane ix/iy window", function () {
    var g = parseSample("GFS");
    var win = postprocess.computeLocalIndexWindow(g, 43.6532, -79.3832, 200); // Toronto, 200km
    assert.ok(win, "expected a window around a point well inside GFS's own global coverage");
    assert.ok(win.ixMin <= win.ixMax);
    assert.ok(win.iyMin <= win.iyMax);
});

// ---- Projection math ----

test("projectToScreen()/unprojectFromScreen(): round-trip for a point facing the viewer", function () {
    var lon0 = 10 * Math.PI / 180;
    var lat0 = 20 * Math.PI / 180;
    var sinLat0 = Math.sin(lat0);
    var cosLat0 = Math.cos(lat0);
    var cosRoll = 1; var sinRoll = 0;
    var cosPitch = 1; var sinPitch = 0;
    var radius = 100; var cx = 150; var cy = 150;

    var screen = postprocess.projectToScreen(15, 25, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
    assert.ok(screen !== null, "a point near the view center must face the viewer");

    var back = postprocess.unprojectFromScreen(screen[0], screen[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
    assert.ok(back !== null);
    assert.ok(Math.abs(back[0] - 15) < 1e-6, "lon round trip");
    assert.ok(Math.abs(back[1] - 25) < 1e-6, "lat round trip");
});

test("projectToScreen(): returns null for a point on the far side of the sphere", function () {
    var screen = postprocess.projectToScreen(180, 0, 0, 0, 1, 1, 0, 1, 0, 100, 150, 150);
    assert.equal(screen, null);
});

test("makeLocalProjector()/makeGlobeProjector(): return a usable toScreen() function", function () {
    var local = postprocess.makeLocalProjector(43.6532, -79.3832, 200, 300);
    var p = local.toScreen(-79.3832, 43.6532);
    assert.ok(p, "the local projector's own center point must project somewhere on its own canvas");
    assert.ok(Math.abs(p[0] - 150) < 1, "the center point should land at the canvas's own center, x");
    assert.ok(Math.abs(p[1] - 150) < 1, "the center point should land at the canvas's own center, y");

    var g = parseSample("GFS");
    var globe = postprocess.makeGlobeProjector(g, 0, 0, 0, 300);
    assert.equal(typeof globe.toScreen, "function");
});

// ---- Canvas-2D renderers (headless, via node-canvas) ----

test("renderGridToCanvas(): produces a non-blank image sized to the grid, headlessly", function () {
    var g = parseSmallFixture();
    var ratios = postprocess.computeRatios(g);
    var canvas = createCanvas(1, 1);
    postprocess.renderGridToCanvas(g, ratios, canvas);
    assert.equal(canvas.width, g.Nx);
    assert.equal(canvas.height, g.Ny);
    assert.ok(sawDifferentPixel(canvas));
});

test("renderGridToCanvas(): the trailing noDataColor argument overrides DEFAULT_NO_DATA_COLOR, and omitting it matches that default exactly", function () {
    var g = parseSmallFixture();
    var ratios = postprocess.computeRatios(g);
    ratios[0] = undefined; // force at least one missing point to exercise the fill

    var implicitCanvas = createCanvas(1, 1);
    postprocess.renderGridToCanvas(g, ratios, implicitCanvas);

    var explicitDefaultCanvas = createCanvas(1, 1);
    postprocess.renderGridToCanvas(g, ratios, explicitDefaultCanvas, postprocess.DEFAULT_NO_DATA_COLOR);

    var redCanvas = createCanvas(1, 1);
    postprocess.renderGridToCanvas(g, ratios, redCanvas, { r: 1, g: 0, b: 0, a: 1 });

    var implicitData = implicitCanvas.getContext("2d").getImageData(0, 0, g.Nx, g.Ny).data;
    var explicitDefaultData = explicitDefaultCanvas.getContext("2d").getImageData(0, 0, g.Nx, g.Ny).data;
    var redData = redCanvas.getContext("2d").getImageData(0, 0, g.Nx, g.Ny).data;

    assert.deepEqual(Array.from(implicitData), Array.from(explicitDefaultData), "omitting noDataColor must render identically to passing DEFAULT_NO_DATA_COLOR explicitly");

    var sawDifference = false;
    for (var p = 0; p < implicitData.length; p += 4) {
        if (implicitData[p] !== redData[p] || implicitData[p + 1] !== redData[p + 1] || implicitData[p + 2] !== redData[p + 2]) {
            sawDifference = true;
            break;
        }
    }
    assert.ok(sawDifference, "a custom noDataColor must actually change at least one pixel");
});

test("renderColorbar(): a 256x1 gradient whose two ends match colorscale(rangeMin/rangeMax)", function () {
    var canvas = createCanvas(1, 1);
    postprocess.renderColorbar(canvas, 0, 1);
    assert.equal(canvas.width, 256);
    assert.equal(canvas.height, 1);

    var img = canvas.getContext("2d").getImageData(0, 0, 256, 1);
    var expectedStart = postprocess.blendOverColor(postprocess.colorscale(0));
    assert.ok(Math.abs(img.data[0] - expectedStart.r) < 1, "left end must match colorscale(0)");

    var expectedEnd = postprocess.blendOverColor(postprocess.colorscale(1));
    var lastQ = 4 * 255;
    assert.ok(Math.abs(img.data[lastQ] - expectedEnd.r) < 1, "right end must match colorscale(1)");
});

test("renderGridToGlobeCanvas(): runs headlessly given an injected canvas factory, and produces a non-blank image", function () {
    var g = parseSmallFixture();
    var ratios = postprocess.computeRatios(g);
    var canvas = createCanvas(120, 120);
    // The one call site that needs an offscreen scratch canvas of its
    // own (see postprocess.js's own header comment) - outside a browser,
    // the caller has to supply its own factory, here node-canvas's.
    postprocess.renderGridToGlobeCanvas(g, ratios, canvas, 0, 0, 0, createCanvas);
    assert.ok(sawDifferentPixel(canvas));
});

test("renderGridToGlobeCanvas(): throws if asked to create its own scratch canvas outside a browser with no factory given", function () {
    var g = parseSmallFixture();
    var ratios = postprocess.computeRatios(g);
    var canvas = createCanvas(40, 40);
    assert.throws(function () {
        postprocess.renderGridToGlobeCanvas(g, ratios, canvas, 0, 0, 0);
    });
});

test("renderGridToLocalCanvas(): \"fit\" and \"windowed\" modes both render, and genuinely differ for a case with real variation", function () {
    var g = parseSmallFixture();
    var ratios = postprocess.computeRatios(g);
    var centerLonLat = g.getLonLat(Math.floor((g.Nx - 1) / 2), Math.floor((g.Ny - 1) / 2));

    var fitCanvas = createCanvas(80, 80);
    postprocess.renderGridToLocalCanvas(g, ratios, fitCanvas, centerLonLat[1], centerLonLat[0], 50000, "fit");
    assert.ok(sawDifferentPixel(fitCanvas));

    var windowedCanvas = createCanvas(80, 80);
    postprocess.renderGridToLocalCanvas(g, ratios, windowedCanvas, centerLonLat[1], centerLonLat[0], 50000, "windowed", { min: 0, max: 0.5 });
    assert.ok(sawDifferentPixel(windowedCanvas));
});

test("renderGridToLocalCanvas(): the trailing noDataColor argument overrides DEFAULT_NO_DATA_COLOR, and omitting it matches that default exactly", function () {
    var g = parseSmallFixture();
    var ratios = postprocess.computeRatios(g);
    // The LAST point, not the first: this fixture's own real extent is
    // tiny next to a 50000km radius (this function's own first pass
    // paints points in iy/ix order, and later points' own blocks heavily
    // overlap earlier ones at this scale - a forced-undefined point at
    // index 0 gets entirely painted over by every point after it, well
    // before this test ever gets to look at the result).
    ratios[g.Nx * g.Ny - 1] = undefined;
    var centerLonLat = g.getLonLat(Math.floor((g.Nx - 1) / 2), Math.floor((g.Ny - 1) / 2));

    var implicitCanvas = createCanvas(80, 80);
    postprocess.renderGridToLocalCanvas(g, ratios, implicitCanvas, centerLonLat[1], centerLonLat[0], 50000, "fit");

    var explicitDefaultCanvas = createCanvas(80, 80);
    postprocess.renderGridToLocalCanvas(g, ratios, explicitDefaultCanvas, centerLonLat[1], centerLonLat[0], 50000, "fit", undefined, postprocess.DEFAULT_NO_DATA_COLOR);

    var redCanvas = createCanvas(80, 80);
    postprocess.renderGridToLocalCanvas(g, ratios, redCanvas, centerLonLat[1], centerLonLat[0], 50000, "fit", undefined, { r: 1, g: 0, b: 0, a: 1 });

    var implicitData = implicitCanvas.getContext("2d").getImageData(0, 0, 80, 80).data;
    var explicitDefaultData = explicitDefaultCanvas.getContext("2d").getImageData(0, 0, 80, 80).data;
    var redData = redCanvas.getContext("2d").getImageData(0, 0, 80, 80).data;

    assert.deepEqual(Array.from(implicitData), Array.from(explicitDefaultData), "omitting noDataColor must render identically to passing DEFAULT_NO_DATA_COLOR explicitly");

    var sawDifference = false;
    for (var p = 0; p < implicitData.length; p += 4) {
        if (implicitData[p] !== redData[p] || implicitData[p + 1] !== redData[p + 1] || implicitData[p + 2] !== redData[p + 2]) {
            sawDifference = true;
            break;
        }
    }
    assert.ok(sawDifference, "a custom noDataColor must actually change at least one pixel");
});

test("traceContourCell(): draws without throwing when the threshold crosses one of the cell's own edges", function () {
    var canvas = createCanvas(10, 10);
    var ctx = canvas.getContext("2d");
    // A plain stroke defaults to opaque black, same as an untouched
    // canvas's own (fully transparent, so R=0 too) background - against
    // that, a black line leaves the R channel alone and sawDifferentPixel
    // would see nothing. Filling a non-black background first is enough
    // to make the stroke itself actually show up as a real difference.
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 10, 10);
    ctx.beginPath();
    postprocess.traceContourCell(ctx, 5, 0, 10, 10, 0, [0, 0], [10, 0], [10, 10], [0, 10]);
    ctx.stroke();
    assert.ok(sawDifferentPixel(canvas), "a threshold crossing the cell should actually draw something");
});

test("drawGraticule()/drawLocalCrosshair(): draw onto a plain ctx without throwing", function () {
    var canvas = createCanvas(100, 100);
    var ctx = canvas.getContext("2d");
    ctx.fillStyle = "white"; // see traceContourCell's own test for why
    ctx.fillRect(0, 0, 100, 100);
    postprocess.drawGraticule(ctx, 50, 50, 40, 0, 0, 1, 1, 0, 1, 0, 100);
    postprocess.drawLocalCrosshair(ctx, 50, 50, 100);
    assert.ok(sawDifferentPixel(canvas));
});
