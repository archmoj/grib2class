"use strict";

// Post-processing and visualization utilities for a grid decoded by
// grib2class.parse() - everything between "here is a grid of raw
// numbers" and "here is a picture of it", split out of demo/render.js
// so it's shared, tested and reusable instead of living only inside one
// browser demo page.
//
// Three kinds of function live here, in the order module.exports below
// groups them in:
//   - Pure data utilities (computeRatios, computeDisplayRange,
//     computeLocalIndexWindow, flatRowIsFlipped, colorScale,
//     blendOverColor, DEFAULT_NO_DATA_COLOR, sampleFlatValues,
//     sampleGlobeValues, pickWindowRatioRange, computeNormals) - plain
//     numbers/objects in, plain numbers/objects out, no canvas or DOM
//     reference anywhere.
//   - Projection math (projectToScreen, unprojectFromScreen,
//     makeGlobeProjector, makeLocalProjector, screenAngleDeg,
//     flatScreenUpBearingDeg, globeTrueNorthScreenAngleDeg,
//     directionArrowRotationDeg) - pure trig, no canvas/DOM reference
//     either, about where something sits or points on screen rather
//     than this field's data itself.
//   - Canvas-2D renderers (renderGridToCanvas, renderGridToGlobeCanvas,
//     renderGridToLocalCanvas, renderColorbar, drawGlobeGraticule,
//     drawLocalWindowOnGlobe, drawLocalCrosshair, traceContourCell,
//     drawFlatContour, flatCanvasToColRow, drawLocalContour,
//     drawGlobeContour) - these paint onto a `canvas`/`ctx` object
//     passed in by the caller (flatCanvasToColRow is the one exception -
//     it goes the other way, screen point back to grid index), and only
//     ever call methods on THAT object, never reach for a global
//     `document`/`window`. That makes them equally usable with a real
//     browser `<canvas>` or a headless one from the "canvas" npm
//     package (node-canvas), which this project already depends on for
//     its own image tests.
//
// A decoded grid's own metadata (what variable/level/time this is, its
// unit) lives in grib2class's own describe module instead
// (require("grib2class/describe") or grib2class.describe).
//
// Three places reach for a browser global rather than staying confined
// to the canvas object they were handed - all three are guarded so this
// file has no hard dependency on `document`/`window` existing at all:
//   - renderGridToGlobeCanvas needs one internal scratch canvas (see its
//     own comment on `offCanvas`) - document.createElement in a browser,
//     or the caller's own factory (e.g. require("canvas").createCanvas)
//     passed as the trailing `createCanvas` parameter elsewhere.
//   - drawLocalContour/drawGlobeContour read window.devicePixelRatio to
//     match a real screen's sharpness - HEADLESS_DEFAULT_DPR picks a
//     fixed fallback when there's no real screen (see its own comment).
//   - those same two functions also call canvasEl.getBoundingClientRect()
//     for layout sizing, which a node-canvas Canvas doesn't implement -
//     their trailing `size` parameter ({width, height}) takes its place
//     when passed.
//
// demo/render.js reads this file's functions off
// window.grib2class.postprocess (see its own top-of-file aliasing block)
// rather than defining second copies of its own.

// countGribMessages (demo/render.js's own) stays there, not here: it
// answers a decode-time question (how many GRIB2 messages/members does
// this raw file have, before even calling grib2class.parse) rather than
// a post-processing one.

// sampleGlobeValues below needs isCategoricalVariable/
// isCircularDirectionVariable to pick the right interpolation method,
// and flatScreenUpBearingDeg needs bearingBetween - all three live in
// ringSamples.js, a plain, dependency-free Node module, so requiring it
// doesn't compromise this file's own headless guarantee.
var ringSamples = require("./ringSamples.js");
var trigDeg = require("./trigDeg.js");
var sinDeg = trigDeg.sinDeg;
var cosDeg = trigDeg.cosDeg;
var asinDeg = trigDeg.asinDeg;
var atan2Deg = trigDeg.atan2Deg;

// Browser port of test-support/basicPlotRender.js's rendering algorithm:
// per-member min/max normalization into a shared 0..1 ratio, the
// red/white/blue diverging colorScale, NaN drawn as mid-gray, and the
// getLonLat-based scan-direction flip so the image always comes out
// north-up. The two are independent implementations kept in sync by eye
// rather than sharing code, since the Node file predates this one and is
// scoped to this project's own test fixtures.
//
// One deliberate difference: here, colorScale()'s partial-alpha output
// is blended to an opaque color before being written (see
// blendOverColor() below), rather than writing the raw alpha and letting
// whatever composites the canvas resolve it - a page using these
// renderers runs across arbitrary browsers and displays, where that
// resolution step was observed to vary.

// Used only by renderGridToGlobeCanvas's own offCanvas scratch buffer
// when the caller doesn't pass its own `createCanvas` factory -
// document.createElement is what every browser call site already relies
// on, made explicit and overridable now that this can run headlessly.
function defaultCreateCanvas (width, height) {
    var c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return c;
}

// drawLocalContour/drawGlobeContour's fallback device-pixel-ratio when
// there's no real window.devicePixelRatio to read (headless/Node).
// Deliberately 2, not 1: this only ever applies to a standalone output
// image (a saved PNG, a thumbnail) with no display to match, where a
// higher fixed default simply looks sharper.
var HEADLESS_DEFAULT_DPR = 2;

function fn (v) {
    return Math.sin(v * Math.PI);
}

function colorScale (ratio) { // 0 to 1
    var v = 2 * ratio - 1; // -1 to +1

    return {
        r: v > 0 ? fn(v) : 0,
        g: 0,
        b: v > 0 ? 0 : fn(-v),
        a: Math.abs(v)
    };
}

// renderGridToCanvas and renderGridToLocalCanvas's shared default for a
// NaN/missing point - the same {r,g,b,a} shape colorScale() itself
// returns (mid-gray at roughly half alpha), so both can run it through
// the one blendOverColor() call below. Exported as a plain value, not a
// getter/setter: a caller wanting a different no-data color passes its
// own {r,g,b,a} as the trailing noDataColor argument to either renderer
// instead, per-call, matching how every other customization in this
// file works.
var DEFAULT_NO_DATA_COLOR = { r: 127 / 255, g: 127 / 255, b: 127 / 255, a: 127 / 255 };

// colorScale()'s partial alpha is meant to fade its color toward
// whatever sits behind it as the ratio approaches the diverging scale's
// midpoint - by design (NaN/near-midpoint reads as pale, not a hole).
// Blending that here, against a known background, rather than writing
// the raw alpha through putImageData and leaving a browser to resolve
// it: putImageData bypasses the canvas's own compositing state entirely,
// so the only remaining place that alpha could resolve is the browser's
// box-painting of the <canvas> element against its CSS background - a
// step where Chrome and Firefox were observed to diverge under a
// non-default display color profile. Blending manually here and writing
// fully opaque pixels means the exact bytes written are the exact bytes
// displayed, independent of what paints behind the canvas. bg{R,G,B}
// default to opaque white, matching every current caller; a 0..255
// blended {r,g,b} comes back, always meant to be written at alpha 255.
function blendOverColor (c, bgR, bgG, bgB) {
    if (bgR === undefined) bgR = 255;
    if (bgG === undefined) bgG = 255;
    if (bgB === undefined) bgB = 255;

    return {
        r: 255 * c.r * c.a + bgR * (1 - c.a),
        g: 255 * c.g * c.a + bgG * (1 - c.a),
        b: 255 * c.b * c.a + bgB * (1 - c.a)
    };
}

// Gouraud-shades one triangle directly into a pixel buffer: each of the
// 3 vertices carries its own already-blended, fully opaque {r,g,b}, and
// every pixel inside the triangle gets a color linearly interpolated
// between them by its barycentric position - used by
// renderGridToGlobeCanvas so one native grid cell's color blends
// continuously into its neighbors' instead of reading as a flat tile.
// p0/p1/p2 are [x, y] screen positions (any winding order); c0/c1/c2 are
// {r,g,b} objects, 0..255, matched to them. Writes directly into `data`
// (a Uint8ClampedArray, e.g. an ImageData's own .data), always at alpha
// 255 - a plain overwrite, never a blend.
function edgeFn (ax, ay, bx, by, px, py) {
    return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
}

function fillTriangle (data, bufferWidth, p0, c0, p1, c1, p2, c2) {
    var minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
    var maxX = Math.min(bufferWidth - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
    var minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
    var maxY = Math.min(bufferWidth - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));
    if (minX > maxX || minY > maxY) return; // triangle is entirely off-buffer

    // Twice the triangle's signed area - the shared denominator for all
    // 3 barycentric weights below. Zero only for a degenerate
    // (collinear-vertex) triangle, which a cell at the sphere's grazing
    // limb can produce.
    var area2 = edgeFn(p0[0], p0[1], p1[0], p1[1], p2[0], p2[1]);
    if (area2 === 0) return;

    for (var y = minY; y <= maxY; y++) {
        for (var x = minX; x <= maxX; x++) {
            var px = x + 0.5;
            var py = y + 0.5;
            // Each weight is the signed area of the sub-triangle formed
            // by the pixel and the edge opposite that weight's own
            // vertex, divided by the whole triangle's area - dividing by
            // the same (possibly negative) area2 on every weight keeps
            // "all three weights share the same sign" the correct
            // inside-the-triangle test regardless of winding order.
            var w0 = edgeFn(p1[0], p1[1], p2[0], p2[1], px, py) / area2;
            var w1 = edgeFn(p2[0], p2[1], p0[0], p0[1], px, py) / area2;
            var w2 = edgeFn(p0[0], p0[1], p1[0], p1[1], px, py) / area2;
            if (w0 < 0 || w1 < 0 || w2 < 0) continue; // outside the triangle

            var q = 4 * (y * bufferWidth + x);
            data[q + 0] = w0 * c0.r + w1 * c1.r + w2 * c2.r;
            data[q + 1] = w0 * c0.g + w1 * c1.g + w2 * c2.g;
            data[q + 2] = w0 * c0.b + w1 * c1.b + w2 * c2.b;
            data[q + 3] = 255;
        }
    }
}

// grid is a decoded grib2class instance (Nx, Ny, DataValues - see
// README.md's "Browser usage" section). Returns one 0..1 ratio per grid
// point (same index order as DataValues itself), shared by both
// renderers below so a grid with millions of points only gets this pass
// done once. Each ensemble member is normalized by its own min/max
// first, then averaged, so members are comparable before combining.
function computeRatios (grid) {
    var i, v;
    var nPoints = grid.Nx * grid.Ny;
    var nMembers = grid.DataValues.length;

    var ratios = [];
    for (var m = 0; m < nMembers; m++) {
        var values = grid.DataValues[m];

        var min = Infinity;
        var max = -Infinity;
        for (i = 0; i < nPoints; i++) {
            v = values[i];
            if (isNaN(v)) continue;

            if (min > v) min = v;
            if (max < v) max = v;
        }

        for (i = 0; i < nPoints; i++) {
            v = values[i];
            if (isNaN(v)) continue;

            if (ratios[i] === undefined) ratios[i] = 0;
            ratios[i] += (v - min) / (max - min) / nMembers;
        }
    }

    return ratios;
}

// The actual decoded range (ignoring NaN) across every member, in the
// field's own physical units - used only for the colorbar's end labels,
// never for the rendered colors (those stay computeRatios' own
// per-member-normalized blend). For a single-member domain this is
// exactly that member's own min/max. For a genuine ensemble (GEPS/REPS)
// it's the pooled range across all members - a reasonable "what range am
// I looking at" label even though no single member's 0..1 necessarily
// lines up with it exactly.
function computeDisplayRange (grid) {
    var min = Infinity;
    var max = -Infinity;
    for (var m = 0; m < grid.DataValues.length; m++) {
        var values = grid.DataValues[m];
        for (var i = 0; i < values.length; i++) {
            var v = values[i];
            if (isNaN(v)) continue;
            if (v < min) min = v;
            if (v > max) max = v;
        }
    }
    return min === Infinity ? null : { min: min, max: max };
}

// The flat view is drawn one canvas pixel per native grid point (see
// renderGridToCanvas), so a hovered pixel's value is a direct index, not
// an interpolation. Returns one entry per ensemble member (null for one
// that's NaN at this point) rather than a single averaged value - an
// ensemble is many genuinely different forecasts, not one number, and
// it's the caller's job to decide how to display that.
function sampleFlatValues (grid, ix, iy) {
    var i = iy * grid.Nx + ix;
    var values = [];
    for (var m = 0; m < grid.DataValues.length; m++) {
        var v = grid.DataValues[m][i];
        values.push(isNaN(v) ? null : v);
    }
    return values;
}

// The globe is a continuous projection, so a hovered screen position
// only rarely lands exactly on a native grid vertex - grid.getValue
// (grib2class.js's own coordinate lookup) bilinearly interpolates the 4
// surrounding vertices by default, which reads better under the mouse
// than "nearest". Two exceptions: a categorical field has no
// "in-between" code number, so this uses { method: "nearest" }; a
// circular/angular field (e.g. wind direction) wraps at 0/360, so this
// uses { method: "circular" }. Per-member, same reason as
// sampleFlatValues above.
function sampleGlobeValues (grid, lonDeg, latDeg) {
    var method = ringSamples.isCategoricalVariable(grid) ? "nearest" : (ringSamples.isCircularDirectionVariable(grid) ? "circular" : "bilinear");
    var values = [];
    for (var m = 0; m < grid.DataValues.length; m++) {
        var v = grid.getValue(lonDeg, latDeg, { member: m, method: method });
        values.push((v === undefined || isNaN(v)) ? null : v);
    }
    return values;
}

// Picks which half of the shared ratio scale a "Base-Range"-style panel
// (see renderGridToLocalCanvas's own header comment on "windowed" mode)
// should color against: whichever half contains the real value at the
// chosen center point, averaged across members (a single scalar is
// needed here to pick ONE of the 2 halves). Falls back to the lower half
// when there's no usable value at the chosen point - outside every
// member's coverage, or the file's whole range is degenerate - an
// arbitrary but fixed "has to pick something" default.
function pickWindowRatioRange (grid, centerLat, centerLon, displayRange) {
    var fallback = { min: 0, max: 0.5 };
    if (!displayRange) return fallback;
    var delta = displayRange.max - displayRange.min;
    if (delta <= 0) return fallback;

    var values = sampleGlobeValues(grid, centerLon, centerLat);
    var sum = 0;
    var count = 0;
    for (var i = 0; i < values.length; i++) {
        if (values[i] !== null) {
            sum += values[i];
            count++;
        }
    }
    if (count === 0) return fallback;
    var centerValue = sum / count;

    var midpoint = displayRange.min + delta / 2;
    return (centerValue < midpoint) ? { min: 0, max: 0.5 } : { min: 0.5, max: 1 };
}

// Draws colorScale()'s own red/white/blue diverging scale as a
// horizontal gradient, low end (rangeMin, default 0) at the left through
// to high end (rangeMax, default 1) at the right - straight from that
// function, so the key can never drift out of sync with what the
// renderers actually draw. canvas.width stays modest and is upscaled to
// the full column width by CSS's own smooth image scaling.
//
// The default FULL 0..1 gradient is grid-independent, used for the main
// colorbar and the local view's "Local-Range" panel key ("fit" mode):
// those renderers remap their actual [ratioMin, ratioMax] window onto
// this FULL [0, 1] range before calling colorScale(), so what's painted
// already spans the complete gradient drawn here regardless of range -
// only the physical values at the gradient's two ends differ.
//
// The local view's "Base-Range" panel ("windowed" mode) is the one
// caller that passes an explicit, non-[0,1] range: it colors a point by
// its real ratio directly, with no remap-to-full-contrast stretch, so
// the key has to show that same real [ratioMin, ratioMax] slice to
// match - the lower half's key reads dark-blue-white, the upper half's
// reads white-red-dark, never both.
function renderColorbar (canvas, rangeMin, rangeMax) {
    if (rangeMin === undefined) rangeMin = 0;
    if (rangeMax === undefined) rangeMax = 1;
    var span = rangeMax - rangeMin;
    var w = 256;
    var h = 1;
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext("2d");
    var img = ctx.createImageData(w, h);
    for (var x = 0; x < w; x++) {
        var c = colorScale(rangeMin + (x / (w - 1)) * span);
        var blended = blendOverColor(c);
        var q = 4 * x;
        img.data[q + 0] = blended.r;
        img.data[q + 1] = blended.g;
        img.data[q + 2] = blended.b;
        img.data[q + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
}


// canvas is a page <canvas> element; ratios is computeRatios(grid)'s
// output. Draws grid point i to pixel i in the grid's own row-major
// order, one real pixel per grid point - the canvas is then scaled up
// for display via CSS (image-rendering: pixelated), so what's on screen
// is still exactly what was decoded.
// True when the native data's row order runs south-to-north (so row 0
// has to be drawn last/south, flipping every row top-to-bottom) for the
// image to come out north-up - shared by renderGridToCanvas and the
// flat-view hover lookup below, which both need the exact same
// canvas-row <-> grid-row mapping (its own inverse, a reflection).
function flatRowIsFlipped (grid) {
    var midIx = Math.floor((grid.Nx - 1) / 2);
    var latAtRow0 = grid.getLonLat(midIx, 0)[1];
    var latAtLastRow = grid.getLonLat(midIx, grid.Ny - 1)[1];
    return latAtRow0 < latAtLastRow;
}

function renderGridToCanvas (canvas, grid, ratios, noDataColor) {
    if (noDataColor === undefined) noDataColor = DEFAULT_NO_DATA_COLOR;

    var nx = grid.Nx;
    var ny = grid.Ny;

    canvas.width = nx;
    canvas.height = ny;
    var ctx = canvas.getContext("2d");
    var img = ctx.createImageData(nx, ny);

    var flipRows = flatRowIsFlipped(grid);

    for (var destRow = 0; destRow < ny; destRow++) {
        var srcRow = flipRows ? (ny - 1 - destRow) : destRow;
        for (var col = 0; col < nx; col++) {
            var z = ratios[srcRow * nx + col];
            var q = 4 * (destRow * nx + col);
            // Both branches write fully opaque pixels, blended here
            // rather than left translucent for the browser to resolve
            // against the canvas's CSS background - see
            // blendOverColor()'s comment for why. NaN keeps its mid-gray
            // look (DEFAULT_NO_DATA_COLOR) by default, overridable per
            // call via the trailing noDataColor argument.
            var c = z === undefined ? noDataColor : colorScale(z);
            var blended = blendOverColor(c);
            img.data[q + 0] = blended.r;
            img.data[q + 1] = blended.g;
            img.data[q + 2] = blended.b;
            img.data[q + 3] = 255;
        }
    }

    ctx.putImageData(img, 0, 0);
}

// Second view of the same data: an orthographic ("the Earth seen from
// space") projection, centered on the grid's own middle point, drawn
// with plain 2D canvas math - no WebGL/three.js, no map library. This is
// deliberately an illustration, not a georeferenced product: a regional
// domain only fills in a small patch of the disc; a global domain fills
// most of the visible hemisphere. Points on the far side of the sphere
// are simply not plotted.
//
// Source grid points are splatted onto the destination canvas (forward
// projection, point by point) rather than the destination canvas
// sampling the source grid (inverse projection): inverse projection
// would need to invert getLonLat's own interpolation for whatever
// projection the grid uses, which varies by domain, while every grid
// already answers getLonLat(ix, iy) directly - so forward projection is
// the one approach that works unchanged for all of them. Each point is
// drawn as a small block, not a single pixel, so a coarse/regional grid
// still reads as a filled patch rather than scattered dots.
// Projects one (lonDeg, latDeg) point to a screen position, or returns
// null if it's facing away from the viewer. First centers on (lon0,
// lat0) (giving a unit view-space vector (vx, vy, vz), vz being depth
// toward the viewer), then applies two further view-space rotations:
// roll (about the Z axis pointing at the viewer, spinning the rendered
// circle in its own plane) and pitch (about the horizontal screen axis,
// tilting the sphere toward or away from the viewer). There is no yaw
// rotation in this function itself - the caller handles that by
// offsetting lon0 before calling this (see renderGridToGlobeCanvas):
// rotating the reference longitude IS rotation about the sphere's own
// N-S polar axis, so it needs no extra view-space step here.
function projectToScreen (lonDeg, latDeg, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy) {
    var lon = lonDeg * Math.PI / 180;
    var lat = latDeg * Math.PI / 180;
    var dLon = lon - lon0;
    var cosLat = Math.cos(lat);

    // Unit view-space vector, centered on (lon0, lat0), before any
    // pitch/roll - vz is depth (this is exactly the old `cosc`, vx/vy
    // are the old `x`/`y` divided by radius).
    var vx = cosLat * Math.sin(dLon);
    var vz = sinLat0 * Math.sin(lat) + cosLat0 * cosLat * Math.cos(dLon);
    var vy = cosLat0 * Math.sin(lat) - sinLat0 * cosLat * Math.cos(dLon);

    // Roll: rotate (vx, vy) in the screen plane; depth (vz) is
    // untouched by a rotation about the axis pointing at the viewer.
    var rx = vx * cosRoll - vy * sinRoll;
    var ry = vx * sinRoll + vy * cosRoll;

    // Pitch: rotate (ry, vz) - tilts the already-rolled point toward or
    // away from the viewer; the horizontal screen axis (rx) is
    // untouched by a rotation about it.
    var py = ry * cosPitch - vz * sinPitch;
    var pz = ry * sinPitch + vz * cosPitch;

    if (pz < 0) return null; // facing away from the viewer after the full rotation

    return [cx + radius * rx, cy - radius * py];
}

// The exact inverse of projectToScreen above - screen pixel back to
// [lonDeg, latDeg] - used for the globe's hover readout, not by the
// renderer itself. Each step undoes the matching forward step in
// reverse order: recover the post-pitch/post-roll view-space point from
// the screen position (taking the positive root for pz, since only
// pz >= 0 is ever drawn); un-rotate by pitch, then by roll, to get back
// to the pre-rotation unit vector; then solve the forward function's own
// vx/vy/vz equations for (lat, dLon) as a 2x2 linear system with a
// closed-form inverse (determinant is exactly -1, since sinLat0/cosLat0
// are a sine/cosine pair) - the standard inverse-orthographic-projection
// construction, carried through this function's pitch/roll/yaw
// convention. Returns null for a screen position outside the drawn disc.
function unprojectFromScreen (screenX, screenY, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy) {
    var rx = (screenX - cx) / radius;
    var py = (cy - screenY) / radius;
    var rr = rx * rx + py * py;
    if (rr > 1) return null; // outside the sphere's silhouette

    var pz = Math.sqrt(Math.max(0, 1 - rr)); // positive root: the near (visible) hemisphere

    // Undo pitch: (ry, vz) <- (py, pz)
    var ry = py * cosPitch + pz * sinPitch;
    var vz = pz * cosPitch - py * sinPitch;

    // Undo roll: (vx, vy) <- (rx, ry)
    var vx = rx * cosRoll + ry * sinRoll;
    var vy = ry * cosRoll - rx * sinRoll;

    // Solve vz = sinLat0*sinLat + cosLat0*X, vy = cosLat0*sinLat - sinLat0*X
    // for (sinLat, X) where X = cosLat*cos(dLon) - this pair's own
    // inverse, worked out from sinLat0^2 + cosLat0^2 = 1.
    var sinLat = sinLat0 * vz + cosLat0 * vy;
    sinLat = Math.max(-1, Math.min(1, sinLat));
    var X = cosLat0 * vz - sinLat0 * vy;

    var latDeg = asinDeg(sinLat);
    // vx = cosLat*sin(dLon), X = cosLat*cos(dLon) - atan2 only needs
    // their ratio, so the shared cosLat factor cancels out without
    // needing to be computed on its own.
    var dLon = Math.atan2(vx, X);
    var lon = lon0 + dLon;

    return [lon * 180 / Math.PI, latDeg];
}

// Angle (degrees) of screen vector (dx, dy) - pixels, Y growing
// downward, the same convention clientX/clientY use - as "0 = up (-Y),
// clockwise positive". A caller drawing a rotated glyph that points up
// at rotate(0deg) can feed this straight into that rotation.
function screenAngleDeg (dx, dy) {
    return (atan2Deg(dx, -dy) + 360) % 360;
}

// What true compass bearing "screen up" actually represents at this
// exact flat-view pixel (col, row) - needed because a projected grid's
// row axis isn't aligned with true north except by coincidence: a
// Rotated Lat/Lon grid can be tens of degrees off from true north, and
// Polar Stereographic/Lambert Conformal/Mercator each distort
// differently. Approximated as the real-world bearing of one native grid
// row step in the "up" direction, an excellent local tangent
// approximation given how fine actual grid spacing is - falls back to
// the backward difference at the one row where the forward step would
// run off the grid's edge.
function flatScreenUpBearingDeg (grid, col, row) {
    var step = flatRowIsFlipped(grid) ? 1 : -1;
    var row2 = row + step;
    if (row2 < 0 || row2 >= grid.Ny) {
        var rowPrev = row - step;
        var pPrev = grid.getLonLat(col, rowPrev);
        var pHere = grid.getLonLat(col, row);
        return ringSamples.bearingBetween(pPrev[0], pPrev[1], pHere[0], pHere[1]);
    }
    var p0 = grid.getLonLat(col, row);
    var p1 = grid.getLonLat(col, row2);
    return ringSamples.bearingBetween(p0[0], p0[1], p1[0], p1[1]);
}

// What screen-space angle represents "pointing toward true north" at
// this exact hovered point on the globe, under whatever pitch/roll/yaw
// the view is at - projects the hovered point and a point a hair further
// north, and reads the on-screen angle between them. EPS_LAT is small
// enough to be a good local tangent approximation yet far enough to
// avoid float noise. Falls back to stepping south (flipping 180 degrees)
// if the northward step lands past the visible limb - at least one
// direction is always visible except exactly at a pole.
//
// basis is the {lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch,
// sinPitch, radius, cx, cy} bundle demo/render.js's globeCameraBasis(size)
// builds once per hover/recenter event - an object here rather than 10
// loose numbers, since this only runs once per user interaction (unlike
// projectToScreen itself, called once per grid point in a tight loop).
function globeTrueNorthScreenAngleDeg (lonDeg, latDeg, basis) {
    var EPS_LAT = 0.05;
    var p0 = projectToScreen(lonDeg, latDeg, basis.lon0, basis.sinLat0, basis.cosLat0, basis.cosRoll, basis.sinRoll, basis.cosPitch, basis.sinPitch, basis.radius, basis.cx, basis.cy);
    if (!p0) return null;

    var north = projectToScreen(lonDeg, Math.min(89.9, latDeg + EPS_LAT), basis.lon0, basis.sinLat0, basis.cosLat0, basis.cosRoll, basis.sinRoll, basis.cosPitch, basis.sinPitch, basis.radius, basis.cx, basis.cy);
    if (north) return screenAngleDeg(north[0] - p0[0], north[1] - p0[1]);

    var south = projectToScreen(lonDeg, Math.max(-89.9, latDeg - EPS_LAT), basis.lon0, basis.sinLat0, basis.cosLat0, basis.cosRoll, basis.sinRoll, basis.cosPitch, basis.sinPitch, basis.radius, basis.cx, basis.cy);
    if (south) return (screenAngleDeg(south[0] - p0[0], south[1] - p0[1]) + 180) % 360;

    return null; // shouldn't happen in practice - both neighbors hidden
}

// A direction value is "the direction FROM which it's blowing/flowing"
// (GRIB2 convention) - a caller drawing an arrow should point it where
// the flow is headed, i.e. the opposite way, so +180. declinationDeg
// (from flatScreenUpBearingDeg/globeTrueNorthScreenAngleDeg above) is
// the true bearing "screen up" actually represents at this point -
// without it, the rotation below would silently assume screen-up is
// always true north, which isn't so for a rotated grid or a
// tilted/panned globe. Subtracting it re-expresses the true compass
// bearing as a rotation relative to whatever "up" actually is on screen.
// The extra +360 before the final %360 keeps the result positive.
function directionArrowRotationDeg (value, declinationDeg) {
    return ((value + 180 - (declinationDeg || 0)) % 360 + 360) % 360;
}

// Anti-aliasing factor for renderGridToGlobeCanvas's own internal
// supersampling, done by hand in plain JS rather than by handing the
// browser an oversized canvas and letting its own image-scaling resolve
// it (see that function's own comment on why - browser compositing was
// observed to diverge).
//
// This used to be chosen per grid (4x for coarse domains, 2x otherwise),
// back when the splat loop's blocky per-point squares were the only
// thing drawn. That's no longer true: the quad-fill pass below now
// Gouraud-shades each native grid cell as true interpolated triangles,
// so a coarse-but-smooth field is already continuous at any supersample
// factor - 4x was just paying for a mosaic texture the quad-fill pass
// had already eliminated. What 2x still has to do (smoothing the
// sphere's limb, the graticule lines, and the splat loop's own fallback
// blocks) it does just as well as 4x did, so this is now a plain
// constant.
var GLOBE_AA_SUPERSAMPLE = 2;

// orientation is {pitch, roll, yaw} - see makeGlobeProjector's own
// comment on this same bundle. createCanvas stays the final parameter so
// callers can omit it to get defaultCreateCanvas.
function renderGridToGlobeCanvas (canvas, grid, ratios, orientation, createCanvas) {
    // size is this function's real output resolution - the caller's
    // canvas.width/height, i.e. the canvas's CSS display size. Everything
    // through the box-filter downsample below actually happens at
    // `size * supersample`, on a throwaway offscreen canvas - never on
    // the real, visible one. Only the final, already-downsampled, opaque
    // result gets written to the real canvas, with no further scaling
    // left for anything downstream to do.
    var supersample = GLOBE_AA_SUPERSAMPLE;
    var size = canvas.width; // caller sets a fixed square size
    var renderSize = size * supersample;
    var cx = renderSize / 2;
    var cy = renderSize / 2;
    var margin = Math.max(2, Math.round(renderSize / 300));
    var radius = renderSize / 2 - margin;
    var pointSize = Math.max(1, Math.round(renderSize / 300)); // half-width of each splatted block, in pixels

    // A throwaway canvas, never attached to the page or returned - a
    // scratch surface to draw the oversized (renderSize x renderSize)
    // image on before the downsample below reduces it to the real
    // canvas's resolution. Needed so the shrink is done once, here, in
    // our own plain-JS box filter, rather than left to the browser's own
    // canvas-scaling, which was producing inconsistent colors across
    // browsers.
    var offCanvas = (createCanvas || defaultCreateCanvas)(renderSize, renderSize);
    var ctx = offCanvas.getContext("2d");
    var img = ctx.createImageData(renderSize, renderSize);

    // Background fill: opaque white inside the disc (so a domain with
    // gaps still reads as a sphere, not holes punched in space), fully
    // transparent outside it. "Space" itself is drawn separately, as an
    // ordinary CSS background-color on #globe (see index.html) - filling
    // it in here as opaque pixels used to put data colors right at the
    // sphere's edge directly next to that "space" color, and ordinary
    // simultaneous color contrast against a dark space made identical
    // data colors read as more saturated/shifted than the same colors on
    // the flat view's white page, even though the stored pixel values
    // didn't differ. Making this canvas's pixels transparent outside the
    // disc, with the page behind it supplying "space" separately, keeps
    // nothing data-colored adjacent to it in the same bitmap.
    var oceanR = 255; var oceanG = 255; var oceanB = 255;
    for (var py = 0; py < renderSize; py++) {
        for (var px = 0; px < renderSize; px++) {
            var q0 = 4 * (py * renderSize + px);
            var inside = (px - cx) * (px - cx) + (py - cy) * (py - cy) <= radius * radius;
            img.data[q0 + 0] = oceanR;
            img.data[q0 + 1] = oceanG;
            img.data[q0 + 2] = oceanB;
            img.data[q0 + 3] = inside ? 255 : 0;
        }
    }

    var nx = grid.Nx;
    var ny = grid.Ny;
    var midLonLat = grid.getLonLat(Math.floor((nx - 1) / 2), Math.floor((ny - 1) / 2));
    // yaw rotates the view about the sphere's N-S polar axis by simply
    // shifting which longitude is treated as "center" - exactly a
    // polar-axis rotation, no extra math needed anywhere else.
    var lon0 = midLonLat[0] * Math.PI / 180 + orientation.yaw;
    var sinLat0 = sinDeg(midLonLat[1]);
    var cosLat0 = cosDeg(midLonLat[1]);
    var cosRoll = Math.cos(orientation.roll);
    var sinRoll = Math.sin(orientation.roll);
    var cosPitch = Math.cos(orientation.pitch);
    var sinPitch = Math.sin(orientation.pitch);

    function plotBlock (sx, sy, r, g, b, a) {
        var x0 = Math.max(0, Math.round(sx) - pointSize);
        var x1 = Math.min(renderSize - 1, Math.round(sx) + pointSize);
        var y0 = Math.max(0, Math.round(sy) - pointSize);
        var y1 = Math.min(renderSize - 1, Math.round(sy) + pointSize);
        for (var y = y0; y <= y1; y++) {
            for (var x = x0; x <= x1; x++) {
                var q = 4 * (y * renderSize + x);
                // Alpha-blend against the fixed ocean color, not
                // img.data[q]'s current value: blocks from nearby source
                // points overlap heavily once projected, so the same
                // pixel gets written many times over. Blending against
                // whatever is already there compounds - repeatedly
                // applying x -> color*a + x*(1-a) converges toward
                // `color` as writes accumulate, which silently dragged
                // the colorScale's near-white midpoint toward black
                // wherever points overlapped. Blending every write
                // against the same known starting color instead means
                // overlapping writes at one pixel compute independently
                // and the last one simply wins, with no drift.
                img.data[q + 0] = r * a + oceanR * (1 - a);
                img.data[q + 1] = g * a + oceanG * (1 - a);
                img.data[q + 2] = b * a + oceanB * (1 - a);
                img.data[q + 3] = 255;
            }
        }
    }

    // The destination disc only has on the order of pi*radius^2 pixels
    // (~250000 at this canvas size) - visiting every point of a
    // multi-million-point global grid just to re-stamp the same handful
    // of destination pixels repeatedly was the dominant cost here before
    // this stride was added. Capping the total points visited to a fixed
    // budget keeps every domain's cost similar; the block-stamping above
    // (pointSize) keeps coverage solid at the resulting stride. Small
    // grids are already under budget, so stride stays 1 for them.
    var targetVisitBudget = 200000;
    var stride = Math.max(1, Math.ceil(Math.sqrt((nx * ny) / targetVisitBudget)));

    // The gap this closes only shows up for an unusually coarse native
    // grid: stride above only skips points, it never densifies sparse
    // data, so a 1deg-or-coarser global grid can have far fewer native
    // points than this function's fixed pointSize (sized off the canvas,
    // not the source grid) was tuned against. When adjacent source
    // points project further apart on screen than that fixed block is
    // wide, the blocks stop overlapping and leave real gaps - thin bands
    // across the sphere, worst at the view's sub-point where projected
    // spacing is largest. Measuring that real spacing near the sub-point
    // and growing pointSize to at least cover it (never shrinking below
    // the canvas-based baseline, which still governs denser grids) fixes
    // this generically.
    //
    // The probe point has to track wherever the view is actually
    // centered, not a fixed spot in the grid's own index space:
    // midLonLat is the grid array's geometric middle point, only the
    // visible sub-point at default orientation. Rotating a global grid
    // far enough (yaw near 180 degrees) can put that fixed point on the
    // sphere's far side, where projectToScreen returns null for it -
    // which would silently leave pointSize at the canvas-only baseline
    // for whatever's now actually facing the camera, producing a dense
    // crosshatch of real, uncovered gaps centered on screen.
    //
    // Fixed by converting the view's own current center (lon0, lat0, in
    // degrees) back to a native grid index via getIxIy (the inverse of
    // getLonLat), and probing there instead. Falls back to the grid's
    // fixed array midpoint when that index lands outside the grid's
    // bounds - an ordinary regional domain that doesn't wrap the sphere,
    // where yawing only moves the whole patch off-center.
    var midIx = Math.floor((nx - 1) / 2);
    var midIy = Math.floor((ny - 1) / 2);
    var probeLon = midLonLat[0];
    var probeLat = midLonLat[1];
    var lon0Deg = ((lon0 * 180 / Math.PI) % 360 + 360) % 360;
    // midLonLat[1] is lat0 in degrees already (sinLat0/cosLat0 above come
    // straight from it), so this skips a needless round trip.
    var lat0Deg = midLonLat[1];
    var viewIxIy = grid.getIxIy(lon0Deg, lat0Deg);
    var viewIx = Math.round(viewIxIy[0]);
    var viewIy = Math.round(viewIxIy[1]);
    if (viewIx >= 0 && viewIx < nx && viewIy >= 0 && viewIy < ny) {
        midIx = viewIx;
        midIy = viewIy;
        var probeLonLat = grid.getLonLat(midIx, midIy);
        probeLon = probeLonLat[0];
        probeLat = probeLonLat[1];
    }

    if (nx > stride || ny > stride) {
        var subpoint = projectToScreen(probeLon, probeLat, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);

        if (subpoint !== null) {
            var maxNeighborGap = 0;

            if (nx > stride) {
                var lonLatX = grid.getLonLat(Math.min(nx - 1, midIx + stride), midIy);
                var neighborX = projectToScreen(lonLatX[0], lonLatX[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                if (neighborX !== null) {
                    maxNeighborGap = Math.max(maxNeighborGap, Math.hypot(neighborX[0] - subpoint[0], neighborX[1] - subpoint[1]));
                }
            }
            if (ny > stride) {
                var lonLatY = grid.getLonLat(midIx, midIy + stride);
                var neighborY = projectToScreen(lonLatY[0], lonLatY[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                if (neighborY !== null) {
                    maxNeighborGap = Math.max(maxNeighborGap, Math.hypot(neighborY[0] - subpoint[0], neighborY[1] - subpoint[1]));
                }
            }

            pointSize = Math.max(pointSize, Math.ceil(maxNeighborGap / 2));
        }
    }

    for (var iy = 0; iy < ny; iy += stride) {
        for (var ix = 0; ix < nx; ix += stride) {
            var i = iy * nx + ix;
            var z = ratios[i];
            if (z === undefined) continue; // NaN source value - leave as ocean, not a gray marker

            var lonLat = grid.getLonLat(ix, iy);
            var screen = projectToScreen(lonLat[0], lonLat[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
            if (screen === null) continue; // facing away from the viewer

            var c = colorScale(z);
            plotBlock(screen[0], screen[1], 255 * c.r, 255 * c.g, 255 * c.b, c.a);
        }
    }

    // Smoothly shade the interior on top of the splats above, wherever
    // there's a complete native cell: each cell spanning 4 neighboring
    // (stride-apart) grid points is split into 2 triangles (sharing the
    // diagonal from the cell's first corner to its opposite one) and
    // Gouraud-shaded via fillTriangle() - each vertex gets its own grid
    // point's already-blended, opaque color, interpolated across the
    // triangle. Since a shared edge between two adjacent cells always
    // gets the exact same two vertex colors from both sides, the two
    // cells blend with no visible seam, replacing plotBlock's
    // mosaic-of-flat-tiles look with a continuously-shaded surface.
    // Left to the splat loop above, deliberately not filled in here, is
    // anywhere a full cell isn't available: past the domain's last row
    // or column, a NaN corner, or a corner on the back of the globe -
    // the splat loop already guarantees gap-free coverage there, so
    // skipping an incomplete cell here only means missing a chance to
    // smooth it, never leaving a hole.
    //
    // Only worth doing on a coarse domain: the mosaic texture this fixes
    // only becomes visible once a native cell's splatted block is large
    // on screen - a dense grid's blocks are already sub-pixel-ish, so
    // this pass would pay real per-pixel rasterization cost (~4-5x
    // slower than splat-only) for a difference nobody can see. Reuses
    // the same 100000-point threshold that used to pick the (now-removed)
    // 4x antialias supersample bucket - the same "few large native
    // cells" condition.
    var nPoints = nx * ny;
    if (nPoints <= 100000) {
        for (var qy = 0; qy + stride < ny; qy += stride) {
            for (var qx = 0; qx + stride < nx; qx += stride) {
                var z00 = ratios[qy * nx + qx];
                var z10 = ratios[qy * nx + (qx + stride)];
                var z11 = ratios[(qy + stride) * nx + (qx + stride)];
                var z01 = ratios[(qy + stride) * nx + qx];
                if (z00 === undefined || z10 === undefined || z11 === undefined || z01 === undefined) continue;

                var ll00 = grid.getLonLat(qx, qy);
                var ll10 = grid.getLonLat(qx + stride, qy);
                var ll11 = grid.getLonLat(qx + stride, qy + stride);
                var ll01 = grid.getLonLat(qx, qy + stride);

                var p00 = projectToScreen(ll00[0], ll00[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                var p10 = projectToScreen(ll10[0], ll10[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                var p11 = projectToScreen(ll11[0], ll11[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                var p01 = projectToScreen(ll01[0], ll01[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                if (p00 === null || p10 === null || p11 === null || p01 === null) continue; // a corner is on the back of the globe

                var cc00 = blendOverColor(colorScale(z00));
                var cc10 = blendOverColor(colorScale(z10));
                var cc11 = blendOverColor(colorScale(z11));
                var cc01 = blendOverColor(colorScale(z01));

                fillTriangle(img.data, renderSize, p00, cc00, p10, cc10, p11, cc11);
                fillTriangle(img.data, renderSize, p00, cc00, p11, cc11, p01, cc01);
            }
        }

        // The loop above never pairs qx = nx - 1 with qx = 0 - it treats
        // the grid's last column like any other domain edge with no
        // "next" corner to complete a cell with. That's correct for a
        // regional grid, but wrong for a grid whose Lo1/Lo2 already tile
        // the full 360 degrees (e.g. CanSIPS: one more step from Lo2
        // lands back on Lo1). There, column nx-1 and column 0 are
        // genuinely adjacent on the real sphere - leaving that seam
        // unstitched fell through to the splat loop's fixed-pixel-size
        // blocks, which don't adapt to the sphere's foreshortening, so
        // gaps show through as a dashed line running pole-to-pole along
        // the seam. Stitching one extra ring of cells across it closes
        // that gap the same way the main loop closes every other cell.
        // Only valid at stride 1 - guaranteed true here, since this only
        // reaches this point under the nPoints<=100000 gate above,
        // comfortably under targetVisitBudget.
        var lonSpacing = (grid.Lo2 - grid.Lo1) / (nx - 1);
        var isGlobalLonWrap = grid.TypeOfProjection === 0 && stride === 1 &&
            Math.abs((grid.Lo2 - grid.Lo1) + lonSpacing - 360) < 1e-3;
        if (isGlobalLonWrap) {
            for (var wy = 0; wy + 1 < ny; wy++) {
                var w00 = ratios[wy * nx + (nx - 1)];
                var w10 = ratios[wy * nx + 0];
                var w11 = ratios[(wy + 1) * nx + 0];
                var w01 = ratios[(wy + 1) * nx + (nx - 1)];
                if (w00 === undefined || w10 === undefined || w11 === undefined || w01 === undefined) continue;

                var wll00 = grid.getLonLat(nx - 1, wy);
                var wll10 = grid.getLonLat(0, wy);
                var wll11 = grid.getLonLat(0, wy + 1);
                var wll01 = grid.getLonLat(nx - 1, wy + 1);

                var wp00 = projectToScreen(wll00[0], wll00[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                var wp10 = projectToScreen(wll10[0], wll10[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                var wp11 = projectToScreen(wll11[0], wll11[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                var wp01 = projectToScreen(wll01[0], wll01[1], lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
                if (wp00 === null || wp10 === null || wp11 === null || wp01 === null) continue;

                var wc00 = blendOverColor(colorScale(w00));
                var wc10 = blendOverColor(colorScale(w10));
                var wc11 = blendOverColor(colorScale(w11));
                var wc01 = blendOverColor(colorScale(w01));

                fillTriangle(img.data, renderSize, wp00, wc00, wp10, wc10, wp11, wc11);
                fillTriangle(img.data, renderSize, wp00, wc00, wp11, wc11, wp01, wc01);
            }
        }
    }

    ctx.putImageData(img, 0, 0);

    drawGlobeGraticule(ctx, { lon0: lon0, sinLat0: sinLat0, cosLat0: cosLat0, cosRoll: cosRoll, sinRoll: sinRoll, cosPitch: cosPitch, sinPitch: sinPitch, radius: radius, cx: cx, cy: cy }, renderSize);

    // The box filter: averages each supersample x supersample block of
    // the oversized offscreen image into one final pixel, in plain
    // per-channel arithmetic - the same anti-aliasing effect a browser's
    // own downscale would produce, but computed here, the same way on
    // every browser, rather than left to a compositing step that isn't
    // guaranteed to agree across them. This is a plain average of
    // sRGB-encoded byte values, not a color-managed resize, but "plain
    // and identical everywhere" is the property being chased here.
    // Alpha is averaged the same way, un-premultiplied: every pixel this
    // function writes at full coverage is already fully opaque -
    // plotBlock and the background fill only ever write 0 or 255 - so
    // the only pixels with a fractional alpha after this average are the
    // ones straddling the sphere's outer edge, which is exactly where a
    // soft, partially-transparent edge is wanted.
    var srcData = ctx.getImageData(0, 0, renderSize, renderSize).data;
    var destCtx = canvas.getContext("2d");
    var destImg = destCtx.createImageData(size, size);
    var samplesPerPixel = supersample * supersample;

    for (var dy = 0; dy < size; dy++) {
        for (var dx = 0; dx < size; dx++) {
            var sumR = 0;
            var sumG = 0;
            var sumB = 0;
            var sumA = 0;
            var sy0 = dy * supersample;
            var sx0 = dx * supersample;

            for (var sdy = 0; sdy < supersample; sdy++) {
                for (var sdx = 0; sdx < supersample; sdx++) {
                    var sq = 4 * ((sy0 + sdy) * renderSize + (sx0 + sdx));
                    sumR += srcData[sq + 0];
                    sumG += srcData[sq + 1];
                    sumB += srcData[sq + 2];
                    sumA += srcData[sq + 3];
                }
            }

            var dq = 4 * (dy * size + dx);
            destImg.data[dq + 0] = sumR / samplesPerPixel;
            destImg.data[dq + 1] = sumG / samplesPerPixel;
            destImg.data[dq + 2] = sumB / samplesPerPixel;
            destImg.data[dq + 3] = sumA / samplesPerPixel;
        }
    }

    destCtx.putImageData(destImg, 0, 0);
}

// Lines of constant latitude (parallels) and longitude (meridians),
// every 30 degrees, plus the sphere's own outline - drawn as real vector
// strokes with ctx.stroke() rather than into the pixel buffer above, so
// they come out properly anti-aliased instead of picking up the same
// hard pixel edges as the block-stamped data. A line crossing the
// horizon is split into separate subpaths (moveTo wherever it re-enters
// visibility) rather than drawn straight across the back of the sphere.
// basis is the {lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch,
// sinPitch, radius, cx, cy} bundle globeTrueNorthScreenAngleDeg also
// takes - an object here rather than 10 loose numbers, since this runs
// once per frame, not once per grid point the way projectToScreen does.
function drawGlobeGraticule (ctx, basis, size) {
    ctx.save();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.25)";
    ctx.lineWidth = Math.max(1, size / 600);

    function project (lonDeg, latDeg) {
        return projectToScreen(lonDeg, latDeg, basis.lon0, basis.sinLat0, basis.cosLat0, basis.cosRoll, basis.sinRoll, basis.cosPitch, basis.sinPitch, basis.radius, basis.cx, basis.cy);
    }

    function drawLine (points) {
        ctx.beginPath();
        var drawing = false;
        for (var i = 0; i < points.length; i++) {
            if (points[i] === null) {
                drawing = false;
                continue;
            }
            if (drawing) {
                ctx.lineTo(points[i][0], points[i][1]);
            } else {
                ctx.moveTo(points[i][0], points[i][1]);
                drawing = true;
            }
        }
        ctx.stroke();
    }

    var step = 2; // degrees per segment - fine enough for a smooth curve
    var latDeg, lonDeg;

    // Parallels: -60, -30, 0 (equator), 30, 60 - the poles are single
    // points, not lines, so they're left out.
    for (latDeg = -60; latDeg <= 60; latDeg += 30) {
        var parallel = [];
        for (lonDeg = 0; lonDeg <= 360; lonDeg += step) {
            parallel.push(project(lonDeg, latDeg));
        }
        drawLine(parallel);
    }

    // Meridians every 30 degrees, pole to pole.
    for (lonDeg = 0; lonDeg < 360; lonDeg += 30) {
        var meridian = [];
        for (latDeg = -90; latDeg <= 90; latDeg += step) {
            meridian.push(project(lonDeg, latDeg));
        }
        drawLine(meridian);
    }

    // The sphere's own limb - always exactly a circle by construction
    // of this projection, so no point-by-point visibility test needed.
    ctx.beginPath();
    ctx.arc(basis.cx, basis.cy, basis.radius, 0, 2 * Math.PI);
    ctx.stroke();

    ctx.restore();
}

// Draws the local view's own window - the square renderGridToLocalCanvas's
// two panels currently show, plus a crosshair through its center - as an
// outline on the globe, so it's visible at a glance where on the sphere
// the local view is looking. where is the {lat, lon, radiusKm} bundle
// renderGridToLocalCanvas/drawLocalContour take.
//
// Reuses projectToScreen (the exact forward projection
// renderGridToGlobeCanvas paints with) and drawGlobeGraticule's own
// point-array/break-on-null drawLine technique, since a "straight" box
// edge is no straighter than a meridian/parallel once the sphere's
// curvature is applied, needing the same per-point visibility test.
//
// The box's geographic extent mirrors makeLocalProjector's forward math
// exactly, solved backward: center +/- radiusKm in km becomes center
// +/- radiusKm/per-degree-distance in degrees - so this box always
// matches what the local view's panels are currently showing. Its
// north/south edges are genuinely parallels of latitude and its
// east/west edges genuinely meridians (sampleParallel/sampleMeridian
// below), not an approximation flattened onto a tangent plane.
function drawLocalWindowOnGlobe (ctx, basis, where) {
    var KM_PER_DEG_LAT = 111.32;
    var cosLat = cosDeg(where.lat);
    var kmPerDegLon = KM_PER_DEG_LAT * Math.max(0.01, cosLat);
    var halfLatDeg = where.radiusKm / KM_PER_DEG_LAT;
    var halfLonDeg = where.radiusKm / kmPerDegLon;

    var latMin = where.lat - halfLatDeg;
    var latMax = where.lat + halfLatDeg;
    var lonMin = where.lon - halfLonDeg;
    var lonMax = where.lon + halfLonDeg;

    ctx.save();

    function project (lonDeg, latDeg) {
        return projectToScreen(lonDeg, latDeg, basis.lon0, basis.sinLat0, basis.cosLat0, basis.cosRoll, basis.sinRoll, basis.cosPitch, basis.sinPitch, basis.radius, basis.cx, basis.cy);
    }

    function drawLine (points) {
        ctx.beginPath();
        var drawing = false;
        for (var i = 0; i < points.length; i++) {
            if (points[i] === null) {
                drawing = false;
                continue;
            }
            if (drawing) {
                ctx.lineTo(points[i][0], points[i][1]);
            } else {
                ctx.moveTo(points[i][0], points[i][1]);
                drawing = true;
            }
        }
        ctx.stroke();
    }

    // A fixed point count per edge, not a fixed degree step the way
    // drawGlobeGraticule's whole-sphere lines use: this box is usually a
    // small fraction of the globe, so resampling by degrees would often
    // mean just 2-3 points across a narrow window, visibly faceted -
    // a fixed count keeps every edge smooth whatever the window's size.
    var STEPS = 20;

    function sampleParallel (latDeg) {
        var points = [];
        for (var i = 0; i <= STEPS; i++) {
            points.push(project(lonMin + (i / STEPS) * (lonMax - lonMin), latDeg));
        }
        return points;
    }
    function sampleMeridian (lonDeg) {
        var points = [];
        for (var i = 0; i <= STEPS; i++) {
            points.push(project(lonDeg, latMin + (i / STEPS) * (latMax - latMin)));
        }
        return points;
    }

    // The box's 4 edges, drawn first and a touch bolder - the shape's
    // own outline, so it should read as the dominant marker.
    ctx.strokeStyle = "rgba(0, 0, 0, 0.75)";
    ctx.lineWidth = Math.max(1.5, basis.radius / 150);
    drawLine(sampleParallel(latMax)); // north edge
    drawLine(sampleParallel(latMin)); // south edge
    drawLine(sampleMeridian(lonMin)); // west edge
    drawLine(sampleMeridian(lonMax)); // east edge

    // The crosshair through its own center, same color but thinner - a
    // secondary detail marking the exact center point.
    ctx.lineWidth = Math.max(1, basis.radius / 300);
    drawLine(sampleParallel(where.lat)); // horizontal
    drawLine(sampleMeridian(where.lon)); // vertical

    ctx.restore();
}

// A third, fixed-camera view: an ordinary flat local map, north-up,
// centered on an arbitrary point (centerLon/centerLat) and spanning
// +/-radiusKm in every direction - the globe's curvature is negligible
// at this scale, so unlike renderGridToGlobeCanvas this uses a plain
// local tangent-plane projection: each grid point's lon/lat is converted
// to straight-line east/north kilometer offsets from the center (1
// degree of latitude is ~111.32km everywhere, 1 degree of longitude is
// that scaled by cos(latitude)), then plotted on an ordinary x/y grid.
// This gives the "north-up" property a local inset map is expected to
// have, which matters most for a non-north-up native grid (Rotated
// Lat/Lon, Polar Stereographic, etc.) - rendering directly in native
// row/column order would tilt the local area by however far the native
// grid's "up" differs from true north there.
//
// Built from computeRatios' own output, never a freshly recomputed local
// min/max of the raw physical values - so this stays consistent with
// however an ensemble's per-member normalization works elsewhere on the
// page. What differs between this view's two side-by-side panels is only
// how that existing 0..1 ratio gets remapped before calling colorScale(),
// controlled by `mode` ("Local-Range" panel = "fit", "Base-Range" panel
// = "windowed"):
//   "fit"      - stretches this window's own min/max ratio (recomputed
//                fresh each render) across the full color range -
//                maximum contrast for this window, at the cost of a
//                color no longer meaning the same physical value it does
//                elsewhere on the page.
//   "windowed" - no stretch: z is clamped into a fixed half of the
//                *shared* ratio scale (windowRatioRange, {0,0.5} or
//                {0.5,1}, chosen by pickWindowRatioRange) and fed
//                straight to colorScale(), so a color here means exactly
//                the same physical value it does on the shared colorbar,
//                the flat view and the globe - the lower half always
//                reads dark-blue-white, the upper half white-red-dark.
//                The panel's colorbar key is redrawn to match whichever
//                half is current, unlike "fit"'s key (the full gradient,
//                drawn once).
// Returns the {ratioMin, ratioMax} actually used (so the caller can label
// its colorbar key in physical units), or null if the window had no data.
//
// Draws in 2 passes onto one shared pixel buffer: a flat, single-color
// block per native point, then a Gouraud-shaded quad-fill pass wherever
// a full native cell is available - renderGridToGlobeCanvas's own 2-pass
// technique, minus any stride/supersampling/visit-budget machinery,
// since this view only ever has a handful to a few hundred native points
// in range (e.g. ~40x40 at HRDPS spacing over a 100km-wide box).
// Pure geography -> screen math for the local view's tangent-plane
// projection, factored out so drawLocalContour can place a grid point on
// screen exactly the same way the panel itself was drawn, without
// duplicating this by hand. offsetKm is exposed alongside toScreen
// because renderGridToLocalCanvas's own halfPx calculation needs raw km
// distances between neighboring points, not their screen positions.
function makeLocalProjector (centerLat, centerLon, radiusKm, size) {
    var cx = size / 2;
    var cy = size / 2;
    var scale = size / (2 * radiusKm); // canvas pixels per kilometer
    var KM_PER_DEG_LAT = 111.32;
    var cosLat = cosDeg(centerLat);
    // A degenerate cosLat (a window within a hair of either pole) would
    // make a degree of longitude span ~0km - floored well above 0 so
    // this can never divide into Infinity/NaN.
    var kmPerDegLon = KM_PER_DEG_LAT * Math.max(0.01, cosLat);

    // Local tangent-plane offset (km east/north of the center) for an
    // arbitrary lon/lat - shared by both the forward direction (plotting
    // a grid point) and the reverse one (the page's hover handler
    // inverts this same pair of formulas). Longitude difference is
    // normalized into (-180, 180] first so a window straddling the
    // antimeridian still measures the short way around.
    function offsetKm (lonDeg, latDeg) {
        var dLon = lonDeg - centerLon;
        dLon = ((dLon + 180) % 360 + 360) % 360 - 180;
        return {
            east: dLon * kmPerDegLon,
            north: (latDeg - centerLat) * KM_PER_DEG_LAT
        };
    }
    function toScreen (lonDeg, latDeg) {
        var offset = offsetKm(lonDeg, latDeg);
        return [cx + offset.east * scale, cy - offset.north * scale];
    }

    return { cx: cx, cy: cy, scale: scale, offsetKm: offsetKm, toScreen: toScreen };
}

// The window's geographic box, then straight to a native ix/iy index
// range via getIxIy (the inverse of getLonLat) at the box's 4 corners -
// min/max across whichever corners resolve to a real index (a corner can
// fall outside a projection's valid domain and come back undefined;
// skipped rather than treated as 0, which would otherwise silently pull
// the index range toward the grid's corner). Factored out of
// renderGridToLocalCanvas so drawLocalContour can run marching squares
// over exactly the same window, rather than risking the two drifting out
// of sync. Returns null if the window and grid don't overlap at all.
function computeLocalIndexWindow (grid, centerLat, centerLon, radiusKm) {
    var KM_PER_DEG_LAT = 111.32;
    var cosLat = cosDeg(centerLat);
    var kmPerDegLon = KM_PER_DEG_LAT * Math.max(0.01, cosLat);
    var dLatDeg = radiusKm / KM_PER_DEG_LAT;
    var dLonDeg = radiusKm / kmPerDegLon;
    var corners = [
        [centerLon - dLonDeg, centerLat - dLatDeg],
        [centerLon - dLonDeg, centerLat + dLatDeg],
        [centerLon + dLonDeg, centerLat - dLatDeg],
        [centerLon + dLonDeg, centerLat + dLatDeg]
    ];
    var ixMin = Infinity; var ixMax = -Infinity;
    var iyMin = Infinity; var iyMax = -Infinity;
    for (var i = 0; i < corners.length; i++) {
        var ixiy = grid.getIxIy(corners[i][0], corners[i][1]);
        if (ixiy[0] === undefined || isNaN(ixiy[0]) || ixiy[1] === undefined || isNaN(ixiy[1])) continue;
        ixMin = Math.min(ixMin, ixiy[0]);
        ixMax = Math.max(ixMax, ixiy[0]);
        iyMin = Math.min(iyMin, ixiy[1]);
        iyMax = Math.max(iyMax, ixiy[1]);
    }
    if (ixMin === Infinity) return null; // every corner fell outside this grid's own domain

    // Padded by 1 index in every direction, then clamped to the grid's
    // real bounds: a coarse domain can easily have zero native points
    // strictly inside the requested box while still having a good
    // neighbor just outside it - this still shows that neighbor rather
    // than rendering nothing because the window's edges landed between
    // grid points.
    ixMin = Math.max(0, Math.floor(ixMin) - 1);
    ixMax = Math.min(grid.Nx - 1, Math.ceil(ixMax) + 1);
    iyMin = Math.max(0, Math.floor(iyMin) - 1);
    iyMax = Math.min(grid.Ny - 1, Math.ceil(iyMax) + 1);
    if (ixMin > ixMax || iyMin > iyMax) return null; // window and grid don't overlap at all

    return { ixMin: ixMin, ixMax: ixMax, iyMin: iyMin, iyMax: iyMax };
}

// where is {lat, lon, radiusKm} - the same bundle drawLocalContour below
// takes. computeLocalIndexWindow and makeLocalProjector, which this
// still calls with 3 plain numbers each, stay flat on purpose: each is
// independently useful (and tested) at just 4 args apiece.
function renderGridToLocalCanvas (canvas, grid, ratios, where, mode, windowRatioRange, noDataColor) {
    if (noDataColor === undefined) noDataColor = DEFAULT_NO_DATA_COLOR;

    var size = canvas.width; // caller sets a fixed square size, same convention as the globe
    var projector = makeLocalProjector(where.lat, where.lon, where.radiusKm, size);
    var cx = projector.cx;
    var cy = projector.cy;
    var scale = projector.scale;
    var localOffsetKm = projector.offsetKm;

    var ctx = canvas.getContext("2d");

    var nx = grid.Nx;

    var win = computeLocalIndexWindow(grid, where.lat, where.lon, where.radiusKm);
    if (!win) return null; // window and grid don't overlap at all
    var ixMin = win.ixMin;
    var ixMax = win.ixMax;
    var iyMin = win.iyMin;
    var iyMax = win.iyMax;

    // Cell half-size in screen pixels, from this grid's own local
    // spacing - computed once, from a single neighboring pair in each
    // native direction, rather than per-cell: GRIB2's regular-grid
    // formats step by a constant native increment, so the local
    // east/north spacing is already extremely close to constant across a
    // window this small.
    //
    // u and v below are the native ix-step and iy-step as vectors in
    // local east/north kilometers, not just their magnitudes: for an
    // unrotated lat/lon grid u is pure east and v is pure north, but for
    // a Rotated Lat/Lon or any map-projected grid, a single native index
    // step generally moves diagonally. Two axis-aligned squares
    // (half-size r) centered a vector w=(wx,wy) apart just touch, with no
    // gap, exactly when r = max(|wx|,|wy|)/2 - so that quantity,
    // maximized over u, v and their diagonal combinations u+v and u-v
    // (the grid's actual diagonal neighbors), is the smallest r that
    // leaves no gap in any direction. Checking only u and v and skipping
    // the diagonals undersizes the square whenever a rotated grid's
    // diagonal neighbor needs a larger r than either axis step alone -
    // confirmed on HRDPS, where u/v each need r~1.1km but u+v/u-v each
    // need r~1.68km - producing a diagonal lattice of visible gaps.
    // Taking the max across all 4 overcovers slightly in the other
    // directions instead (harmless overlap, resolved by whichever cell
    // draws last) - overlap is the direction this should err in, since a
    // gap reads as a rendering bug. Falls back to a fixed default only
    // when the window has just a single column or row to measure from.
    var hereForSpacing = grid.getLonLat(ixMin, iyMin);
    var hereOffset = localOffsetKm(hereForSpacing[0], hereForSpacing[1]);
    var u = { east: 0, north: 0 };
    var v = { east: 0, north: 0 };
    if (ixMax > ixMin) {
        var xNeighbor = grid.getLonLat(ixMin + 1, iyMin);
        var xOffset = localOffsetKm(xNeighbor[0], xNeighbor[1]);
        u = { east: xOffset.east - hereOffset.east, north: xOffset.north - hereOffset.north };
    }
    if (iyMax > iyMin) {
        var yNeighbor = grid.getLonLat(ixMin, iyMin + 1);
        var yOffset = localOffsetKm(yNeighbor[0], yNeighbor[1]);
        v = { east: yOffset.east - hereOffset.east, north: yOffset.north - hereOffset.north };
    }
    var halfPx = 6; // fallback default, in pixels, only used if u and v are both still zero
    var candidates = [u, v, { east: u.east + v.east, north: u.north + v.north }, { east: u.east - v.east, north: u.north - v.north }];
    var requiredKm = 0;
    for (var ci = 0; ci < candidates.length; ci++) {
        requiredKm = Math.max(requiredKm, Math.max(Math.abs(candidates[ci].east), Math.abs(candidates[ci].north)) / 2);
    }
    if (requiredKm > 0) halfPx = Math.max(0.5, requiredKm * scale);

    // Work out the {ratioMin, ratioMax} this panel actually stretches
    // across its full color range - see this function's header comment
    // for what "fit" vs "windowed" mean. A separate pass over the window
    // because "fit" needs the window's own min/max ratio before any cell
    // can be colored.
    var ratioMin, ratioMax;
    if (mode === "fit") {
        ratioMin = Infinity;
        ratioMax = -Infinity;
        for (var scanIy = iyMin; scanIy <= iyMax; scanIy++) {
            for (var scanIx = ixMin; scanIx <= ixMax; scanIx++) {
                var scanZ = ratios[scanIy * nx + scanIx];
                if (scanZ === undefined) continue;
                if (scanZ < ratioMin) ratioMin = scanZ;
                if (scanZ > ratioMax) ratioMax = scanZ;
            }
        }
        if (ratioMin > ratioMax) return null; // every cell in the window is missing data
    } else {
        ratioMin = windowRatioRange.min;
        ratioMax = windowRatioRange.max;
    }
    var ratioSpan = ratioMax - ratioMin;

    // Converts one grid point's ratio (or undefined, for missing data)
    // to an opaque {r,g,b} 0..255 color already blended against white -
    // shared by both passes so a point always comes out the same color
    // no matter which pass draws it. Same mid-gray no-data treatment as
    // renderGridToCanvas; a real value's [ratioMin, ratioMax] handling
    // differs by mode (see this function's header comment for "fit" vs
    // "windowed"): "fit" remaps z onto a fresh 0..1 relative to the
    // window's own min/max before running colorScale() - maximum
    // contrast, but a color here can mean anything depending on the
    // window's range. "windowed" clamps z straight into [ratioMin,
    // ratioMax] (one of pickWindowRatioRange's two fixed halves) with no
    // remap, so this always reads a true slice of the shared gradient.
    function colorFor (z) {
        var c;
        if (z === undefined) {
            c = noDataColor;
        } else if (mode === "fit") {
            var remapped = ratioSpan > 0 ? (z - ratioMin) / ratioSpan : 0.5;
            if (remapped < 0) remapped = 0; else if (remapped > 1) remapped = 1;
            c = colorScale(remapped);
        } else {
            var clamped = z;
            if (clamped < ratioMin) clamped = ratioMin; else if (clamped > ratioMax) clamped = ratioMax;
            c = colorScale(clamped);
        }
        return blendOverColor(c);
    }

    // Drawn into a raw pixel buffer (like renderGridToGlobeCanvas's own
    // img) rather than via ctx.fillRect - the quad-fill pass below needs
    // fillTriangle()'s direct per-pixel writes, and both passes have to
    // share one buffer so the second can paint over the first. An
    // untouched pixel stays alpha 0 (createImageData's default), so the
    // canvas's CSS white background still shows through where neither
    // pass draws.
    var img = ctx.createImageData(size, size);

    function plotLocalBlock (sx, sy, half, color) {
        var x0 = Math.max(0, Math.round(sx - half));
        var x1 = Math.min(size - 1, Math.round(sx + half));
        var y0 = Math.max(0, Math.round(sy - half));
        var y1 = Math.min(size - 1, Math.round(sy + half));
        for (var y = y0; y <= y1; y++) {
            for (var x = x0; x <= x1; x++) {
                var q = 4 * (y * size + x);
                img.data[q + 0] = color.r;
                img.data[q + 1] = color.g;
                img.data[q + 2] = color.b;
                img.data[q + 3] = 255;
            }
        }
    }

    // First pass: exactly the flat, single-color-per-point blocks this
    // function always drew - guarantees full, gap-free coverage
    // everywhere, including missing-data points and the window's own
    // edge, before the smoothing pass below improves on it wherever it
    // can.
    for (var iy = iyMin; iy <= iyMax; iy++) {
        for (var ix = ixMin; ix <= ixMax; ix++) {
            var lonLat = grid.getLonLat(ix, iy);
            var offset = localOffsetKm(lonLat[0], lonLat[1]);
            var sx = cx + offset.east * scale;
            var sy = cy - offset.north * scale; // minus: north is up, canvas y grows downward
            // Fully off-canvas cells are common right at the padded edge
            // of the index window - skipped rather than drawn and
            // clipped, pure wasted work either way.
            if (sx + halfPx < 0 || sx - halfPx > size || sy + halfPx < 0 || sy - halfPx > size) continue;

            plotLocalBlock(sx, sy, halfPx, colorFor(ratios[iy * nx + ix]));
        }
    }

    // Second pass, painted directly on top of the first: smoothly
    // Gouraud-shades the interior of every complete native cell (4
    // neighboring grid points, none missing data) as 2 triangles sharing
    // the cell's diagonal - the same technique renderGridToGlobeCanvas's
    // quad-fill pass uses to stop a coarse-but-smooth domain reading as a
    // mosaic of flat tiles. Each corner gets its own point's color,
    // interpolated across the triangle by fillTriangle(). Left to the
    // first pass, deliberately not overdrawn here: the window's last
    // row/column and any cell touching a missing-data point - the first
    // pass already covers those, just not smoothed.
    //
    // Unlike the globe, this runs unconditionally at a flat stride of 1
    // over every point in the window - there's no visit-budget stride
    // here because this view only ever has a handful to a few hundred
    // native points in range, nowhere near where quad-filling gets
    // expensive.
    for (var qy = iyMin; qy < iyMax; qy++) {
        for (var qx = ixMin; qx < ixMax; qx++) {
            var z00 = ratios[qy * nx + qx];
            var z10 = ratios[qy * nx + (qx + 1)];
            var z11 = ratios[(qy + 1) * nx + (qx + 1)];
            var z01 = ratios[(qy + 1) * nx + qx];
            if (z00 === undefined || z10 === undefined || z11 === undefined || z01 === undefined) continue;

            var ll00 = grid.getLonLat(qx, qy);
            var ll10 = grid.getLonLat(qx + 1, qy);
            var ll11 = grid.getLonLat(qx + 1, qy + 1);
            var ll01 = grid.getLonLat(qx, qy + 1);

            var o00 = localOffsetKm(ll00[0], ll00[1]);
            var o10 = localOffsetKm(ll10[0], ll10[1]);
            var o11 = localOffsetKm(ll11[0], ll11[1]);
            var o01 = localOffsetKm(ll01[0], ll01[1]);

            var p00 = [cx + o00.east * scale, cy - o00.north * scale];
            var p10 = [cx + o10.east * scale, cy - o10.north * scale];
            var p11 = [cx + o11.east * scale, cy - o11.north * scale];
            var p01 = [cx + o01.east * scale, cy - o01.north * scale];

            var c00 = colorFor(z00);
            var c10 = colorFor(z10);
            var c11 = colorFor(z11);
            var c01 = colorFor(z01);

            fillTriangle(img.data, size, p00, c00, p10, c10, p11, c11);
            fillTriangle(img.data, size, p00, c00, p11, c11, p01, c01);
        }
    }

    ctx.putImageData(img, 0, 0);

    drawLocalCrosshair(ctx, cx, cy, size);

    return { ratioMin: ratioMin, ratioMax: ratioMax };
}

// Marks the exact chosen center point with a horizontal and a vertical
// line crossing at (cx, cy) - the same reference-line style
// drawGlobeGraticule uses for the globe's lat/lon grid, so the two views
// read as a matching pair. It mainly exists so the chosen point stays
// visually anchored as the radius changes (zooming shouldn't make it
// look like the view recentered). Drawn after putImageData, directly via
// the ordinary Canvas 2D API rather than into `img`, since a stroked line
// needs no hand-rasterizing the way fillTriangle does.
function drawLocalCrosshair (ctx, cx, cy, size) {
    ctx.save();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.25)";
    ctx.lineWidth = Math.max(1, size / 600);
    ctx.beginPath();
    ctx.moveTo(0, cy);
    ctx.lineTo(size, cy);
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, size);
    ctx.stroke();
    ctx.restore();
}

// Shared marching-squares step, used identically by drawFlatContour,
// drawLocalContour and drawGlobeContour below: given one cell's 4 corner
// values and already-projected screen positions, adds this cell's own
// contour segment(s) - wherever its corners cross threshold - to ctx's
// current path. Does nothing for a cell with a NaN corner value (isNaN
// also catches `undefined`) or a null corner position (the globe's far
// side; never happens for the flat/local views). Written once rather
// than three times over so the tricky part - the 4-edge "saddle" case's
// asymptotic decider (compare the cell's average value against the
// threshold, rather than always picking the same diagonal, which would
// otherwise disconnect the line inconsistently) - resolves the same way
// in all three views.
function traceContourCell (ctx, threshold, v00, v10, v11, v01, p00, p10, p11, p01) {
    if (isNaN(v00) || isNaN(v10) || isNaN(v11) || isNaN(v01)) return;
    if (p00 === null || p10 === null || p11 === null || p01 === null) return;

    var a0 = v00 >= threshold;
    var a1 = v10 >= threshold;
    var a2 = v11 >= threshold;
    var a3 = v01 >= threshold;
    var eTop = a0 !== a1; // between corner 0 (ix, iy) and corner 1 (ix+1, iy)
    var eRight = a1 !== a2; // between corner 1 and corner 2 (ix+1, iy+1)
    var eBottom = a3 !== a2; // between corner 3 (ix, iy+1) and corner 2
    var eLeft = a0 !== a3; // between corner 0 and corner 3
    if (!eTop && !eRight && !eBottom && !eLeft) return;

    function lerpPoint (t, q0, q1) {
        return [q0[0] + (q1[0] - q0[0]) * t, q0[1] + (q1[1] - q0[1]) * t];
    }

    var pTop = eTop ? lerpPoint((threshold - v00) / (v10 - v00), p00, p10) : null;
    var pRight = eRight ? lerpPoint((threshold - v10) / (v11 - v10), p10, p11) : null;
    var pBottom = eBottom ? lerpPoint((threshold - v01) / (v11 - v01), p01, p11) : null;
    var pLeft = eLeft ? lerpPoint((threshold - v00) / (v01 - v00), p00, p01) : null;

    var pairs;
    if (eTop && eRight && eBottom && eLeft) {
        var avg = (v00 + v10 + v11 + v01) / 4;
        pairs = (a0 === (avg >= threshold)) ? [[pTop, pLeft], [pRight, pBottom]] : [[pTop, pRight], [pLeft, pBottom]];
    } else {
        var active = [];
        if (eTop) active.push(pTop);
        if (eRight) active.push(pRight);
        if (eBottom) active.push(pBottom);
        if (eLeft) active.push(pLeft);
        pairs = [active];
    }

    for (var k = 0; k < pairs.length; k++) {
        ctx.moveTo(pairs[k][0][0], pairs[k][0][1]);
        ctx.lineTo(pairs[k][1][0], pairs[k][1][1]);
    }
}

// Draws a black contour line onto contourCanvasEl - an otherwise-empty
// overlay meant to sit right on top of a flat, row/column raster view
// painted by renderGridToCanvas - tracing every point where that view
// crosses valueThreshold (a PHYSICAL value, the field's own real units)
// via marching squares (the shared traceContourCell) over each 2x2 cell
// of native grid points. Pass null to just clear any previous line; also
// doubles as the one place this canvas's backing resolution is kept in
// sync with its CSS size, so it's safe to call after a resize even with
// threshold null.
//
// Traces each of grid.DataValues' own members separately, directly
// against their raw values - not a blended-and-averaged ratio field. For
// an ordinary single-member domain that's one line, drawn solid
// (85%-opacity). For a genuine ensemble it's one fainter (20%-opacity)
// line per member instead - a "spaghetti plot": wherever members agree,
// their overlapping strokes compound into a visibly darker line (each
// member gets its own beginPath()/stroke() call specifically so that
// compounding happens); wherever they disagree, the lines fan out and
// read as lighter. That is a literally true picture of ensemble
// agreement at this one physical value, unlike thresholding the
// already-blended ratio field itself, which - since computeRatios
// normalizes each member by its own min/max before averaging - answers a
// vaguer question.
//
// Corner/edge geometry mirrors renderGridToCanvas's own object-fit:
// contain letterboxing (a grid point sits at its pixel's center,
// uniformly scaled and centered within the canvas) - the one of the
// three drawXContour functions that has to account for letterboxing,
// since the local and globe views fill their own canvas edge-to-edge.
// screenPos() is an affine map, so interpolating its two corners'
// already-transformed screen positions gives the identical answer with
// less work.
function drawFlatContour (contourCanvasEl, grid, valueThreshold, size) {
    var ctx = contourCanvasEl.getContext("2d");
    // See drawLocalContour's own comment on this same fallback.
    var rect = size || contourCanvasEl.getBoundingClientRect();
    var dpr = (typeof window !== "undefined" && window.devicePixelRatio) || HEADLESS_DEFAULT_DPR;
    var w = Math.max(1, Math.round(rect.width * dpr));
    var h = Math.max(1, Math.round(rect.height * dpr));
    if (contourCanvasEl.width !== w || contourCanvasEl.height !== h) {
        contourCanvasEl.width = w;
        contourCanvasEl.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    if (valueThreshold === null || !grid) return;

    var nx = grid.Nx;
    var ny = grid.Ny;
    var flipRows = flatRowIsFlipped(grid);
    var scale = Math.min(rect.width / nx, rect.height / ny);
    var offsetX = (rect.width - nx * scale) / 2;
    var offsetY = (rect.height - ny * scale) / 2;
    var nMembers = grid.DataValues.length;
    var alpha = nMembers > 1 ? 0.2 : 0.85;

    function screenPos (col, srcRow) {
        var destRow = flipRows ? (ny - 1 - srcRow) : srcRow;
        return [offsetX + (col + 0.5) * scale, offsetY + (destRow + 0.5) * scale];
    }

    ctx.lineWidth = Math.max(1, Math.min(rect.width, rect.height) / 400);

    for (var m = 0; m < nMembers; m++) {
        var values = grid.DataValues[m];
        ctx.strokeStyle = "rgba(0, 0, 0, " + alpha + ")";
        ctx.beginPath();

        for (var row = 0; row < ny - 1; row++) {
            for (var col = 0; col < nx - 1; col++) {
                traceContourCell(ctx, valueThreshold,
                    values[row * nx + col], values[row * nx + col + 1],
                    values[(row + 1) * nx + col + 1], values[(row + 1) * nx + col],
                    screenPos(col, row), screenPos(col + 1, row), screenPos(col + 1, row + 1), screenPos(col, row + 1));
            }
        }
        ctx.stroke();
    }
}

// The inverse of drawFlatContour's own screenPos(): given a screen
// position (clientX/clientY), recovers which native grid column/row it
// falls on, or null if it falls in the letterboxed margin. #plot is
// drawn one canvas pixel per native grid point, but displayed via
// object-fit: contain inside a square frame - for any domain whose
// Nx:Ny aspect ratio isn't square, contain letterboxes the drawn content
// within that square, centered, rather than stretching it. A canvas
// element's bounding rect still reports the full square box regardless,
// so naively scaling by canvas.width/rect.width and canvas.height/
// rect.height separately is only correct for a perfectly square grid;
// this mirrors object-fit: contain's own placement algorithm (uniform
// scale = the smaller of the two axis ratios, content centered in the
// larger axis) to recover the correct grid index.
//
// destRow is the row as actually drawn on screen (top = 0), not
// necessarily the grid's native row order (see flatRowIsFlipped); the
// caller re-derives the native row if it needs to look values up in
// grid.DataValues itself.
//
// size is the same optional override every headlessly-callable function
// in this file accepts - canvasEl.getBoundingClientRect() in a real
// browser, an explicit {width, height} object anywhere else (a
// node-canvas Canvas isn't a laid-out DOM element) - left/top default to
// 0 there, so a headless caller's clientX/clientY are simply
// canvas-relative pixel coordinates.
function flatCanvasToColRow (canvasEl, grid, clientX, clientY, size) {
    var rect = size || canvasEl.getBoundingClientRect();
    var left = rect.left || 0;
    var top = rect.top || 0;
    var scale = Math.min(rect.width / grid.Nx, rect.height / grid.Ny);
    var contentLeft = left + (rect.width - grid.Nx * scale) / 2;
    var contentTop = top + (rect.height - grid.Ny * scale) / 2;

    var col = Math.floor((clientX - contentLeft) / scale);
    var destRow = Math.floor((clientY - contentTop) / scale);
    if (col < 0 || col >= grid.Nx || destRow < 0 || destRow >= grid.Ny) return null;
    return { col: col, destRow: destRow };
}

// Same marching-squares idea as drawFlatContour, but for a local panel's
// tangent-plane projection instead of #plot's row/column raster - a grid
// point's screen position goes through the same lon/lat -> local
// east/north offset -> pixel transform the panel was drawn with
// (makeLocalProjector), and runs over the exact same index window
// renderGridToLocalCanvas used (computeLocalIndexWindow) so the line
// can't drift out of sync with what's drawn beneath it. Pass null to
// just clear any previous line - also doubles as this canvas's resize
// handling. Unlike drawFlatContour there's no letterboxing to account
// for: renderLocal sets the local canvases' backing resolution to
// exactly their frame's CSS size.
//
// valueThreshold is a PHYSICAL value, not a 0..1 ratio - see
// drawFlatContour's comment for what that means for a genuine ensemble.
//
// Corner screen positions (posAt below) are cached across the whole
// window rather than recomputed per cell: a corner's screen position
// never depends on which member is being traced, so for an ensemble
// computing each one once up front avoids redoing that work nMembers
// times over.
// where is {lat, lon, radiusKm} - see renderGridToLocalCanvas's comment
// on this same bundle.
function drawLocalContour (contourCanvasEl, grid, where, valueThreshold, size) {
    var ctx = contourCanvasEl.getContext("2d");
    // A real browser's CSS display size by default - headlessly,
    // getBoundingClientRect doesn't exist on a node-canvas Canvas, so
    // the caller passes its own {width, height} instead.
    var rect = size || contourCanvasEl.getBoundingClientRect();
    var dpr = (typeof window !== "undefined" && window.devicePixelRatio) || HEADLESS_DEFAULT_DPR;
    var w = Math.max(1, Math.round(rect.width * dpr));
    var h = Math.max(1, Math.round(rect.height * dpr));
    if (contourCanvasEl.width !== w || contourCanvasEl.height !== h) {
        contourCanvasEl.width = w;
        contourCanvasEl.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    if (valueThreshold === null || !grid) return;

    var win = computeLocalIndexWindow(grid, where.lat, where.lon, where.radiusKm);
    if (!win) return;

    var projector = makeLocalProjector(where.lat, where.lon, where.radiusKm, rect.width);
    var nx = grid.Nx;
    var nMembers = grid.DataValues.length;
    var alpha = nMembers > 1 ? 0.2 : 0.85;

    var posWidth = win.ixMax - win.ixMin + 1;
    var posCache = new Array((win.iyMax - win.iyMin + 1) * posWidth);
    function posAt (ix, iy) {
        var key = (iy - win.iyMin) * posWidth + (ix - win.ixMin);
        var p = posCache[key];
        if (p === undefined) {
            var lonLat = grid.getLonLat(ix, iy);
            p = posCache[key] = projector.toScreen(lonLat[0], lonLat[1]);
        }
        return p;
    }

    ctx.lineWidth = Math.max(1, rect.width / 400);

    for (var m = 0; m < nMembers; m++) {
        var values = grid.DataValues[m];
        ctx.strokeStyle = "rgba(0, 0, 0, " + alpha + ")";
        ctx.beginPath();

        for (var iy = win.iyMin; iy < win.iyMax; iy++) {
            for (var ix = win.ixMin; ix < win.ixMax; ix++) {
                traceContourCell(ctx, valueThreshold,
                    values[iy * nx + ix], values[iy * nx + ix + 1],
                    values[(iy + 1) * nx + ix + 1], values[(iy + 1) * nx + ix],
                    posAt(ix, iy), posAt(ix + 1, iy), posAt(ix + 1, iy + 1), posAt(ix, iy + 1));
            }
        }
        ctx.stroke();
    }
}

// Bundles up the orthographic projection's center/rotation setup (the
// same lon0/lat0/sinLat0/.../cosPitch/sinPitch block
// renderGridToGlobeCanvas computes) into one reusable toScreen(lonDeg,
// latDeg) closure, built around projectToScreen, so a contour traced
// with this can't drift from what renderGridToGlobeCanvas draws.
// Deliberately not reusing renderGridToGlobeCanvas's own `size` (its
// offscreen canvas is rendered at size * GLOBE_AA_SUPERSAMPLE, then
// box-filtered down): a contour is one thin stroked line, so it doesn't
// need that supersampling - it's computed directly at the overlay
// canvas's CSS display size.
// orientation is {pitch, roll, yaw} - the same bundle
// renderGridToGlobeCanvas/drawGlobeContour take.
function makeGlobeProjector (grid, orientation, size) {
    var nx = grid.Nx;
    var ny = grid.Ny;
    var midLonLat = grid.getLonLat(Math.floor((nx - 1) / 2), Math.floor((ny - 1) / 2));
    var lon0 = midLonLat[0] * Math.PI / 180 + orientation.yaw;
    var sinLat0 = sinDeg(midLonLat[1]);
    var cosLat0 = cosDeg(midLonLat[1]);
    var cosRoll = Math.cos(orientation.roll);
    var sinRoll = Math.sin(orientation.roll);
    var cosPitch = Math.cos(orientation.pitch);
    var sinPitch = Math.sin(orientation.pitch);
    var cx = size / 2;
    var cy = size / 2;
    var margin = Math.max(2, Math.round(size / 300));
    var radius = size / 2 - margin;

    function toScreen (lonDeg, latDeg) {
        return projectToScreen(lonDeg, latDeg, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
    }

    return { cx: cx, cy: cy, radius: radius, toScreen: toScreen };
}

// Same marching-squares idea as drawFlatContour/drawLocalContour, now
// over the globe's orthographic projection (makeGlobeProjector) instead
// of a flat raster or a local tangent-plane one. Reuses the exact same
// stride renderGridToGlobeCanvas computes for its splat loop (nx*ny
// capped to the same ~200000-point visit budget), so a global,
// multi-million-point domain costs about the same to trace a contour
// over as it does to fill. Unlike a flat raster or a small local patch,
// a sphere only ever shows one hemisphere at a time, and a cell can
// straddle that edge; makeGlobeProjector's toScreen returns null for a
// point facing away, and traceContourCell already skips a cell with any
// null corner position.
// A global grid that tiles the full 360 degrees of longitude gets one
// extra pass stitching the antimeridian seam (nx-1 paired with column
// 0), mirroring renderGridToGlobeCanvas's own isGlobalLonWrap pass,
// since the main loop never pairs those two columns on its own.
// orientation is {pitch, roll, yaw} - see makeGlobeProjector's comment.
function drawGlobeContour (contourCanvasEl, grid, orientation, valueThreshold, size) {
    var ctx = contourCanvasEl.getContext("2d");
    // See drawLocalContour's comment on this same fallback.
    var rect = size || contourCanvasEl.getBoundingClientRect();
    var dpr = (typeof window !== "undefined" && window.devicePixelRatio) || HEADLESS_DEFAULT_DPR;
    var w = Math.max(1, Math.round(rect.width * dpr));
    var h = Math.max(1, Math.round(rect.height * dpr));
    if (contourCanvasEl.width !== w || contourCanvasEl.height !== h) {
        contourCanvasEl.width = w;
        contourCanvasEl.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    if (valueThreshold === null || !grid) return;

    var nx = grid.Nx;
    var ny = grid.Ny;
    var projector = makeGlobeProjector(grid, orientation, rect.width);
    var nMembers = grid.DataValues.length;
    var alpha = nMembers > 1 ? 0.2 : 0.85;

    // Corner screen positions, cached for the whole sphere for the same
    // reason drawLocalContour's posAt caches them - avoids nMembers-many
    // repeats of the same getLonLat+toScreen work. Keyed sparsely (a
    // plain object) since the strided/wrap loops below only visit a
    // small, scattered subset of a potentially multi-million-point
    // grid's index space.
    var posCache = {};
    function posAt (ix, iy) {
        var key = iy * nx + ix;
        var p = posCache[key];
        if (p === undefined) {
            var lonLat = grid.getLonLat(ix, iy);
            p = posCache[key] = projector.toScreen(lonLat[0], lonLat[1]);
        }
        return p;
    }

    // Same visit-budget stride renderGridToGlobeCanvas computes -
    // recomputed here rather than threaded through as a parameter, so
    // this always matches that function regardless of how its formula
    // might change.
    var targetVisitBudget = 200000;
    var stride = Math.max(1, Math.ceil(Math.sqrt((nx * ny) / targetVisitBudget)));

    var lonSpacing = (grid.Lo2 - grid.Lo1) / (nx - 1);
    var isGlobalLonWrap = grid.TypeOfProjection === 0 && stride === 1 &&
        Math.abs((grid.Lo2 - grid.Lo1) + lonSpacing - 360) < 1e-3;

    ctx.lineWidth = Math.max(1, rect.width / 400);

    for (var m = 0; m < nMembers; m++) {
        var values = grid.DataValues[m];
        ctx.strokeStyle = "rgba(0, 0, 0, " + alpha + ")";
        ctx.beginPath();

        for (var qy = 0; qy + stride < ny; qy += stride) {
            for (var qx = 0; qx + stride < nx; qx += stride) {
                traceContourCell(ctx, valueThreshold,
                    values[qy * nx + qx], values[qy * nx + (qx + stride)],
                    values[(qy + stride) * nx + (qx + stride)], values[(qy + stride) * nx + qx],
                    posAt(qx, qy), posAt(qx + stride, qy), posAt(qx + stride, qy + stride), posAt(qx, qy + stride));
            }
        }

        // Antimeridian seam - see this function's own header comment.
        if (isGlobalLonWrap) {
            for (var wy = 0; wy + 1 < ny; wy++) {
                traceContourCell(ctx, valueThreshold,
                    values[wy * nx + (nx - 1)], values[wy * nx + 0],
                    values[(wy + 1) * nx + 0], values[(wy + 1) * nx + (nx - 1)],
                    posAt(nx - 1, wy), posAt(0, wy), posAt(0, wy + 1), posAt(nx - 1, wy + 1));
            }
        }

        ctx.stroke();
    }
}

// Port of solarchvision_bim's own NORMAL() (normal.pde) - same 9
// representative values from a set of samples, operating on one grid
// point's ensemble members instead of one climate variable's daily
// samples. Min/Max/Ave and the M25/M50/M75 percentiles are the ordinary
// ones; midLow/middle/midHigh ("Leaning Low"/"Well-tempered"/"Leaning
// High") are each a rank-weighted mean over every sorted value (an
// L-estimator, not a percentile): "Well-tempered" weights by a triangle
// peaking at the center rank, "Leaning High"/"Leaning Low" weight
// linearly toward the largest/smallest rank. values is one entry per
// ensemble member (null where missing/masked - see sampleFlatValues/
// sampleGlobeValues above). Returns null if every member is missing.
function computeNormals (values) {
    var sorted = [];
    for (var i = 0; i < values.length; i++) {
        if (values[i] !== null) sorted.push(values[i]);
    }
    sorted.sort(function (a, b) {
        return a - b;
    });
    var nv = sorted.length;
    if (nv === 0) return null;

    var sumAve = 0;
    var sumMidLow = 0; var wMidLow = 0;
    var sumMiddle = 0; var wMiddle = 0;
    var sumMidHigh = 0; var wMidHigh = 0;
    for (var idx = 0; idx < nv; idx++) {
        var rank = idx + 1; // 1-indexed, matching normal.pde
        var v = sorted[idx];
        sumAve += v;

        var wMid = (0.5 * (nv + 1)) - Math.abs((0.5 * (nv + 1)) - rank);
        sumMiddle += v * wMid;
        wMiddle += wMid;

        var wHigh = rank;
        sumMidHigh += v * wHigh;
        wMidHigh += wHigh;

        var wLow = nv + 1 - rank;
        sumMidLow += v * wLow;
        wMidLow += wLow;
    }

    var m50 = (nv % 2 === 1) ?
        sorted[Math.floor(nv / 2)] :
        0.5 * (sorted[Math.floor(nv / 2)] + sorted[Math.floor(nv / 2) - 1]);

    // normal.pde's own roundTo(a, 1): rounds to the nearest integer, but
    // an exact .5 breaks toward the floor, not JS's native Math.round
    // (which breaks toward +Infinity) - matters only when nv*0.75 or
    // nv*0.25 lands exactly on a half-integer (nv % 4 === 2).
    function roundHalfDown (a) {
        var lo = Math.floor(a);
        var hi = Math.ceil(a);
        return (a - lo) > (hi - a) ? hi : lo;
    }
    var q75 = Math.min(nv - 1, roundHalfDown(nv * 0.75));
    var q25 = Math.max(0, roundHalfDown(nv * 0.25));

    return {
        midLow: sumMidLow / wMidLow,
        middle: sumMiddle / wMiddle,
        midHigh: sumMidHigh / wMidHigh,
        m25: sorted[q25],
        m50: m50,
        m75: sorted[q75],
        min: sorted[0],
        ave: sumAve / nv,
        max: sorted[nv - 1]
    };
}

module.exports = {
    // Pure data utilities - no canvas/DOM reference, plain data in/out.
    computeRatios: computeRatios,
    computeDisplayRange: computeDisplayRange,
    computeLocalIndexWindow: computeLocalIndexWindow,
    flatRowIsFlipped: flatRowIsFlipped,
    colorScale: colorScale,
    blendOverColor: blendOverColor,
    DEFAULT_NO_DATA_COLOR: DEFAULT_NO_DATA_COLOR,
    sampleFlatValues: sampleFlatValues,
    sampleGlobeValues: sampleGlobeValues,
    pickWindowRatioRange: pickWindowRatioRange,
    computeNormals: computeNormals,

    // Projection math - pure trig, no canvas/DOM reference.
    projectToScreen: projectToScreen,
    unprojectFromScreen: unprojectFromScreen,
    makeGlobeProjector: makeGlobeProjector,
    makeLocalProjector: makeLocalProjector,
    screenAngleDeg: screenAngleDeg,
    flatScreenUpBearingDeg: flatScreenUpBearingDeg,
    globeTrueNorthScreenAngleDeg: globeTrueNorthScreenAngleDeg,
    directionArrowRotationDeg: directionArrowRotationDeg,

    // Canvas-2D renderers - paint onto the `canvas`/`ctx` object passed
    // in, equally usable with a real browser <canvas> or a headless one
    // from the "canvas" npm package (see this file's own header comment).
    renderGridToCanvas: renderGridToCanvas,
    renderGridToGlobeCanvas: renderGridToGlobeCanvas,
    renderGridToLocalCanvas: renderGridToLocalCanvas,
    renderColorbar: renderColorbar,
    drawGlobeGraticule: drawGlobeGraticule,
    drawLocalWindowOnGlobe: drawLocalWindowOnGlobe,
    drawLocalCrosshair: drawLocalCrosshair,
    traceContourCell: traceContourCell,
    drawFlatContour: drawFlatContour,
    flatCanvasToColRow: flatCanvasToColRow,
    drawLocalContour: drawLocalContour,
    drawGlobeContour: drawGlobeContour
};
