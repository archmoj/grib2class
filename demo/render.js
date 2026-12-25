"use strict";

/* global computeNormals */

// Browser port of test-support/basicPlotRender.js's rendering algorithm
// (see that file's own header comment for the full derivation - this
// keeps the exact same logic: per-member min/max normalization into a
// shared 0..1 ratio, the red/white/blue diverging colorscale, NaN drawn
// as mid-gray, and the getLonLat-based scan-direction flip so the image
// always comes out north-up). The only thing that changes going from
// Node to a browser is the canvas itself: test-support/basicPlotRender.js
// uses the "canvas" npm package (node-canvas); this uses the page's own
// native <canvas> 2D context. ImageData's getImageData/putImageData
// shape is the same either way, so the algorithm below is a direct,
// unmodified port, not a reimplementation.
//
// One deliberate difference from that Node file: here, colorscale()'s
// partial-alpha output is blended to an opaque color before being
// written (see blendOverColor() below), rather than writing the raw
// alpha and letting whatever composites the canvas resolve it.
// test-support/basicPlotRender.js only ever runs once, deterministically,
// in CI's own node-canvas, so it has no equivalent exposure to this -
// this file runs across arbitrary browsers and displays, where that
// resolution step was observed to vary (see blendOverColor()'s comment).
function fn (v) {
    return Math.sin(v * Math.PI);
}

function colorscale (ratio) { // 0 to 1
    var v = 2 * ratio - 1; // -1 to +1

    return {
        r: v > 0 ? fn(v) : 0,
        g: 0,
        b: v > 0 ? 0 : fn(-v),
        a: Math.abs(v)
    };
}

// colorscale()'s partial alpha is meant to fade its color toward
// whatever sits behind it as the ratio approaches the diverging scale's
// midpoint - by design, not a rendering accident (see colorscale()'s
// own comment: NaN/near-midpoint reads as pale, not a hole). Blending
// that here, against a known, explicit background, rather than writing
// the raw alpha through putImageData and leaving a browser to resolve
// it: putImageData bypasses the canvas's own compositing state entirely
// (ctx.globalCompositeOperation has no effect on it - it's a direct
// pixel write, not a drawing operation), so the only remaining place
// that alpha could be resolved is the browser's ordinary box-painting
// of the <canvas> element against its own CSS background (background:
// #fff) - a step outside the Canvas 2D API altogether, and exactly
// where Chrome and Firefox were observed to diverge on this page under
// a non-default display color profile (Chrome maps that final
// composite through the monitor's own ICC profile; Firefox, on this
// platform, effectively didn't). renderGridToGlobeCanvas's own
// plotBlock already avoids this by blending manually and writing fully
// opaque pixels; this gives every other colorscale()-based renderer
// (the flat view, the colorbar) that same guarantee - the exact bytes
// written are the exact bytes displayed, independent of what paints
// behind the canvas or how any particular browser composites it there.
// bg{R,G,B} default to opaque white (plotBlock's own "ocean" color),
// matching every current caller; a 0..255 blended {r,g,b} comes back,
// always meant to be written alongside alpha 255.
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
// 3 vertices carries its own already-blended, fully opaque {r,g,b}
// (see blendOverColor() above), and every pixel inside the triangle
// gets a color linearly interpolated between them by its barycentric
// position - the standard software-rasterizer technique for smoothly
// shading a polygon between known vertex colors, used here (by
// renderGridToGlobeCanvas) so one native grid cell's color blends
// continuously into its neighbors' instead of each grid point reading
// as its own flat-colored tile.
// p0/p1/p2 are [x, y] screen positions (any winding order - the sign
// of `area` below is allowed to be either, as long as it's used
// consistently, which the division by it here guarantees); c0/c1/c2 are
// {r,g,b} objects, 0..255, matched to p0/p1/p2 respectively. Writes
// directly into `data` (a Uint8ClampedArray, e.g. an ImageData's own
// .data), always at alpha 255 - this never draws anything meant to be
// transparent, so there's no blending-against-what's-already-there to
// get wrong, just an overwrite.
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
    // (zero-area, e.g. collinear-vertex) triangle, which a cell right
    // at the sphere's grazing limb can produce.
    var area2 = edgeFn(p0[0], p0[1], p1[0], p1[1], p2[0], p2[1]);
    if (area2 === 0) return;

    for (var y = minY; y <= maxY; y++) {
        for (var x = minX; x <= maxX; x++) {
            var px = x + 0.5;
            var py = y + 0.5;
            // Each weight is the (signed) area of the sub-triangle
            // formed by the pixel and the edge OPPOSITE that weight's
            // own vertex, divided by the whole triangle's own area -
            // dividing by the same (possibly negative) area2 on every
            // weight keeps them mutually consistent regardless of the
            // 3 vertices' winding order, so "all three weights share
            // the same sign" is always the correct inside-the-triangle
            // test, never flipped by how p0/p1/p2 happened to be passed in.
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
// done once. Exactly test-support/basicPlotRender.js's own normalization
// (see that file's header comment): each ensemble member is normalized
// by its own min/max first, then averaged, so members are comparable
// before combining.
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
// never for the rendered colors themselves (those stay computeRatios'
// own per-member-normalized blend, unchanged). For a single-member
// domain (the common case here) this is exactly that member's own
// min/max, i.e. exactly what ratio 0/1 correspond to. For a genuine
// ensemble (GEPS/REPS) it's the pooled range across all members, a
// reasonable "what range am I looking at" label even though no single
// member's own 0..1 necessarily lines up with it exactly - same
// caveat computeRatios' own per-member normalization already implies.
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

// Draws colorscale()'s own red/white/blue diverging scale as a
// horizontal gradient, low end (rangeMin, default 0) at the left through
// to high end (rangeMax, default 1) at the right - straight from that
// function, so the key can never drift out of sync with what
// renderGridToCanvas/renderGridToGlobeCanvas actually draw. canvas.width
// stays modest (one column of pixels per ratio step is already smoother
// than the eye can tell apart) and is upscaled to the full column width
// by CSS/the browser's own smooth (non-pixelated) image scaling.
//
// The default FULL 0..1 gradient is grid-independent (colorscale takes
// only a 0..1 ratio), so for the main colorbar and the local view's
// "Fit" panel key - both called with no range, see the page-wiring
// section below - this only ever needs to run once per canvas, not on
// every decode: renderGridToCanvas/renderGridToGlobeCanvas/
// renderGridToLocalCanvas's own "fit" mode all remap their actual
// [ratioMin, ratioMax] window onto this FULL [0, 1] range before calling
// colorscale() (see renderGridToLocalCanvas's own header comment), so
// whatever's actually painted on screen already spans the complete
// black-blue-white-red-black gradient drawn here regardless of range -
// only the physical values AT the gradient's two ends differ, which is
// exactly what updateLocalColorbar's own min/mid/max labels capture.
//
// The local view's "Windowed" panel is the one caller that passes an
// explicit, non-[0,1] range (see renderLocal, which re-calls this
// every time pickWindowRatioRange may have picked a different half) -
// renderGridToLocalCanvas's own "windowed" mode colors a point by its
// real ratio directly against colorscale(), with no remap-to-full-
// contrast stretch, so the key has to show that same real [ratioMin,
// ratioMax] slice of the gradient to match - the lower half's key reads
// dark-blue-white, the upper half's reads white-red-dark, never both.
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
        var c = colorscale(rangeMin + (x / (w - 1)) * span);
        var blended = blendOverColor(c);
        var q = 4 * x;
        img.data[q + 0] = blended.r;
        img.data[q + 1] = blended.g;
        img.data[q + 2] = blended.b;
        img.data[q + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
}

// GRIB2 messages are simply concatenated back-to-back in a file, with
// no index or wrapper around them - one message per ensemble member
// (grib2class's own numMembers option; see README.md's "Options" table:
// 1 for a deterministic model, the real member count - e.g. 21 for
// CMC's GEPS/REPS - for an ensemble product, "or only the first member
// is read"). Each message starts with its own Section 0 (16 bytes:
// "GRIB" + a 2-byte reserved field + a 1-byte discipline + a 1-byte
// edition number + its own total length as an 8-byte big-endian integer
// right after that), so finding where the next one starts is just
// walking the file by each message's declared length.
//
// Not every file with more than one message is actually an ensemble,
// though - a file can just as well bundle several DIFFERENT parameters
// as separate consecutive messages instead (confirmed on this project's
// own real HRDPA/RDPA fixtures, not offered in this demo but used by
// grib2class's own test suite: message 1 is total precipitation,
// message 2 is a categorical freezing-rain flag - two unrelated fields,
// not two members of one field). Averaging unrelated fields together
// would be meaningless, so this doesn't just count every message in the
// file - it walks into each message's own Section 4 (Product
// Definition) far enough to read its parameter category and number (the
// same two bytes grib2class.js's own
// CategoryOfParametersByProductDiscipline /
// ParameterNumberByProductDisciplineAndParameterCategory read, at
// section-relative byte offsets 9 and 10), and only counts messages
// that share the first message's own category+number as further
// members of the same field; it stops (without counting) at the first
// mismatch, truncated file, or any section layout it doesn't
// recognize, rather than guessing. This is how this demo picks the
// right numMembers for whatever's selected or uploaded, rather than
// hard-coding per domain or always passing 1 and silently only ever
// showing an ensemble's first member.
//
// BigInt is needed to read Section 0's 8-byte length field without
// overflow, the same way and for the same reason as grib2class.js's own
// uNumX8 (an 8-byte integer overflows a plain 32-bit `<<`) - every real
// message size here is trivially far below Number.MAX_SAFE_INTEGER, so
// the Number() conversion is always exact.
function countGribMessages (bytes) {
    function readUint32 (offset) {
        return (
            (bytes[offset] * 0x1000000) +
            (bytes[offset + 1] << 16) +
            (bytes[offset + 2] << 8) +
            bytes[offset + 3]
        );
    }

    // The parameter identifying Section 4 of the message starting at
    // messageStart, as [category, number], or null if the section
    // layout past Section 0 isn't the usual 1 -> [2] -> 3 -> 4 order
    // (a truncated file, or a structure this doesn't recognize).
    function readParameter (messageStart) {
        var offset = messageStart + 16; // Section 0 is a fixed 16 bytes

        if (bytes[offset + 4] !== 1) return null; // Section 1: Identification
        offset += readUint32(offset);

        if (bytes[offset + 4] === 2) offset += readUint32(offset); // Section 2: Local Use (optional)

        if (bytes[offset + 4] !== 3) return null; // Section 3: Grid Definition
        offset += readUint32(offset);

        if (bytes[offset + 4] !== 4) return null; // Section 4: Product Definition
        return [bytes[offset + 9], bytes[offset + 10]];
    }

    var count = 0;
    var offset = 0;
    var firstParameter = null;

    while (offset + 16 <= bytes.length &&
           bytes[offset] === 0x47 && bytes[offset + 1] === 0x52 &&
           bytes[offset + 2] === 0x49 && bytes[offset + 3] === 0x42) {
        var parameter = readParameter(offset);
        if (parameter === null) break;

        if (firstParameter === null) {
            firstParameter = parameter;
        } else if (parameter[0] !== firstParameter[0] || parameter[1] !== firstParameter[1]) {
            break; // a different field entirely, not another member of this one
        }
        count++;

        var length = BigInt(0);
        for (var i = 0; i < 8; i++) {
            length = (length << BigInt(8)) | BigInt(bytes[offset + 8 + i]);
        }
        length = Number(length);
        if (!(length > 0)) break; // malformed - stop rather than loop forever

        offset += length;
    }
    return count > 0 ? count : 1;
}

// canvas is a page <canvas> element; ratios is computeRatios(grid)'s
// output. Draws grid point i to pixel i in the grid's own row-major
// order, one real pixel per grid point - the canvas is then scaled up
// for display via CSS (image-rendering: pixelated), not by rendering at
// a larger resolution, so what's on screen is still exactly what was
// decoded.
// True when the native data's row order runs south-to-north (so row 0
// has to be drawn last/south, flipping every row top-to-bottom) for the
// image to come out north-up - shared by renderGridToCanvas and the
// flat-view hover lookup below, which both need the exact same
// canvas-row <-> grid-row mapping (it's its own inverse, a reflection).
function flatRowIsFlipped (grid) {
    var midIx = Math.floor((grid.Nx - 1) / 2);
    var latAtRow0 = grid.getLonLat(midIx, 0)[1];
    var latAtLastRow = grid.getLonLat(midIx, grid.Ny - 1)[1];
    return latAtRow0 < latAtLastRow;
}

function renderGridToCanvas (grid, ratios, canvas) {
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
            // against the canvas's own CSS background - see
            // blendOverColor()'s own comment for why. NaN keeps its
            // original mid-gray-at-roughly-half-alpha look (127,127,127
            // at alpha 127/255) - expressed as a {r,g,b,a} object the
            // same shape colorscale() returns, purely so it can share
            // the one blend call below rather than needing its own.
            var c = z === undefined ? { r: 127 / 255, g: 127 / 255, b: 127 / 255, a: 127 / 255 } : colorscale(z);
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
// with plain 2D canvas math - no WebGL/three.js, no map library. This
// is deliberately an illustration, not a georeferenced product: a
// regional domain (RAP, HRRR, a Lake) only fills in a small patch of
// the disc; a global domain (GFS, GDPS, ...) fills most of the visible
// hemisphere. Points on the far side of the sphere are simply not
// plotted, same idea as a real globe only showing one side at a time.
//
// Source grid points are splatted onto the destination canvas (forward
// projection, point by point) rather than the destination canvas
// sampling the source grid (inverse projection, pixel by pixel):
// inverse projection would need to invert getLonLat's own interpolation
// for whatever projection the grid uses, which varies by domain, while
// every grid already answers getLonLat(ix, iy) directly - so forward
// projection is the one approach that works unchanged for all of them.
// Each point is drawn as a small block, not a single pixel, so a
// coarse/regional grid still reads as a filled patch rather than
// scattered dots once projected onto a canvas much larger than the
// grid's own point count.
// Projects one (lonDeg, latDeg) point to a screen position, or returns
// null if it's facing away from the viewer. First centers on (lon0,
// lat0) exactly like the plain orthographic projection this started as
// (that alone gives a unit view-space vector (vx, vy, vz), vz being
// depth toward the viewer); then applies two further view-space
// rotations on top of that, in order: roll (about the Z axis - the
// axis pointing at the viewer, so this spins the rendered circle in
// its own plane) and pitch (about the X axis - the horizontal screen
// axis, so this tilts the sphere toward or away from the viewer).
// There is no yaw (Y axis, the vertical screen axis) rotation in this
// function itself - that is handled by the caller instead, simply by
// offsetting lon0 before calling this (see renderGridToGlobeCanvas):
// rotating the reference longitude IS rotation about the sphere's own
// N-S polar axis, exactly what "yaw" means for a globe, so it needs no
// extra view-space rotation step here.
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
// [lonDeg, latDeg] - used for the globe's hover readout (render.js's
// page-wiring IIFE below), not by the renderer itself. Each step just
// undoes the matching forward step, in reverse order: recover the
// post-pitch/post-roll view-space point from the screen position
// (taking the positive root for pz, since only pz >= 0 is ever drawn -
// see projectToScreen's own check above - so that's the only root a
// visible pixel could have come from); un-rotate by pitch, then by
// roll, to get back to the pre-rotation unit vector (vx, vy, vz); then
// solve the forward function's own vx/vy/vz equations for (lat, dLon)
// directly, as a 2x2 linear system in (sinLat, cosLat*cos(dLon)) with a
// closed-form inverse (determinant is exactly -1, since sinLat0 and
// cosLat0 are a sine/cosine pair) - this is the standard inverse-
// orthographic-projection construction, just carried through this
// function's own pitch/roll/yaw convention instead of the textbook
// "pitch=roll=0" case it's usually shown for. Returns null for a screen
// position outside the drawn disc (nothing was ever projected there).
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

    var lat = Math.asin(sinLat);
    // vx = cosLat*sin(dLon), X = cosLat*cos(dLon) - atan2 only needs
    // their ratio, so the shared cosLat factor (always >= 0 here, since
    // lat is always in [-90, 90]) cancels out without ever needing to
    // be computed on its own.
    var dLon = Math.atan2(vx, X);
    var lon = lon0 + dLon;

    return [lon * 180 / Math.PI, lat * 180 / Math.PI];
}

// Anti-aliasing factor for renderGridToGlobeCanvas's own internal
// supersampling - see that function's header comment for why this is
// done by hand, in plain JS, rather than by handing the browser an
// oversized canvas and letting its own image-scaling resolve it.
//
// This used to be chosen per grid (4x for coarse domains like CanSIPS,
// 2x otherwise), because back then the splat loop's blocky per-point
// squares were the ONLY thing drawn, and a coarse domain's much larger
// blocks needed more supersampling for their diagonal/curved edges to
// read as clean rather than a staircase. That's no longer true: the
// quad-fill pass below (see its own comment) now Gouraud-shades each
// native grid cell as true interpolated triangles, so the interior of
// a coarse-but-smooth field like CanSIPS is already continuous at ANY
// supersample factor - the 4x bucket was paying a 4x-bigger render
// buffer (e.g. 4000x4000 vs 2000x2000 for a 1000px canvas) for a
// mosaic texture the quad-fill pass had already eliminated. What 2x
// still has to do - smoothing the sphere's outer limb and the
// graticule lines, plus the splat loop's own fallback blocks at
// domain edges where the quad-fill is skipped - it does just as well
// as 4x did, so this is now a plain constant rather than a function.
var GLOBE_AA_SUPERSAMPLE = 2;

function renderGridToGlobeCanvas (grid, ratios, canvas, pitch, roll, yaw) {
    // size is this function's real output resolution - exactly what the
    // caller's canvas.width/height already is (see renderGlobe()), which
    // in turn is exactly the canvas's own CSS display size. Everything
    // in this function up through the box-filter downsample a little
    // further down actually happens at `size * supersample`, on a
    // throwaway offscreen canvas (renderSize/offCanvas/ctx below) -
    // never on the real, visible one - so nothing before that downsample
    // is what ends up on screen. Only the final, already-downsampled,
    // already-opaque result gets written to the real canvas, at its
    // exact display resolution, with no further scaling left for
    // anything downstream (CSS, the browser's compositor, ...) to do -
    // see this function's own closing comment for why that matters.
    var supersample = GLOBE_AA_SUPERSAMPLE;
    var size = canvas.width; // caller sets a fixed square size
    var renderSize = size * supersample;
    var cx = renderSize / 2;
    var cy = renderSize / 2;
    var margin = Math.max(2, Math.round(renderSize / 300));
    var radius = renderSize / 2 - margin;
    var pointSize = Math.max(1, Math.round(renderSize / 300)); // half-width of each splatted block, in pixels

    // A throwaway canvas, never attached to the page or returned from
    // this function - purely a scratch surface to draw the oversized
    // (renderSize x renderSize) image on, exactly as this function
    // always has, before this function's own downsample reduces it to
    // the real canvas's actual resolution. Needed (rather than drawing
    // everything straight into `canvas` at renderSize and relying on
    // CSS/object-fit to shrink it for display) specifically so that
    // shrink is done once, here, in our own plain-JS box filter just
    // below - not left to the browser's own canvas-scaling or page-
    // compositing behavior, which is exactly what was producing
    // inconsistent colors across browsers earlier.
    var offCanvas = document.createElement("canvas");
    offCanvas.width = renderSize;
    offCanvas.height = renderSize;
    var ctx = offCanvas.getContext("2d");
    var img = ctx.createImageData(renderSize, renderSize);

    // Background fill: opaque white inside the disc (so a domain with
    // gaps or no data still reads as a sphere, not holes punched in
    // space), fully transparent outside it. "Space" itself - what shows
    // through that transparent area - is drawn separately, as an
    // ordinary CSS background-color on #globe itself (see index.html);
    // it used to be filled in here, as opaque pixels, which meant the
    // data colors right at the sphere's edge sat directly next to
    // whatever that "space" color was inside this same canvas. Against
    // a dark space, ordinary simultaneous color contrast made identical
    // data colors read as noticeably more saturated/shifted (red toward
    // magenta, blue toward purple) than the same colors on the flat
    // view's white page - a perceptual effect, not an actual difference
    // in the stored pixel values, but one that made the two views look
    // like they disagreed on color even when they didn't. Making this
    // canvas's own pixels transparent outside the disc, and letting a
    // completely separate layer (the page, behind the canvas) supply
    // whatever "space" color is wanted, means nothing data-colored ever
    // sits adjacent to it within the same bitmap - the sphere can look
    // like it's sitting in a dark void again without that void ever
    // touching, or biasing the look of, an actual data pixel.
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
    // yaw rotates the view about the sphere's own N-S polar axis
    // (spins through longitude) by simply shifting which longitude is
    // treated as "center" - mathematically exactly a polar-axis
    // rotation, with no extra math needed anywhere else.
    var lon0 = midLonLat[0] * Math.PI / 180 + yaw;
    var lat0 = midLonLat[1] * Math.PI / 180;
    var sinLat0 = Math.sin(lat0);
    var cosLat0 = Math.cos(lat0);
    var cosRoll = Math.cos(roll);
    var sinRoll = Math.sin(roll);
    var cosPitch = Math.cos(pitch);
    var sinPitch = Math.sin(pitch);

    function plotBlock (sx, sy, r, g, b, a) {
        var x0 = Math.max(0, Math.round(sx) - pointSize);
        var x1 = Math.min(renderSize - 1, Math.round(sx) + pointSize);
        var y0 = Math.max(0, Math.round(sy) - pointSize);
        var y1 = Math.min(renderSize - 1, Math.round(sy) + pointSize);
        for (var y = y0; y <= y1; y++) {
            for (var x = x0; x <= x1; x++) {
                var q = 4 * (y * renderSize + x);
                // Alpha-blend against the fixed ocean color, not
                // img.data[q]'s current (already-written) value: blocks
                // from nearby source points overlap heavily once
                // projected, so the same pixel gets written many times
                // over. Blending against whatever is already there
                // compounds - repeatedly applying x -> color*a +
                // x*(1-a) converges toward `color` itself as the number
                // of overlapping writes grows, even when each
                // individual blend's alpha is tiny, which silently
                // dragged the colorscale's near-white midpoint toward
                // black wherever many points overlapped (visible as
                // dark streaking in exactly the areas the flat view
                // shows as clean white). Blending every write against
                // the same known starting color instead means multiple
                // overlapping points at one pixel each compute
                // independently and the last one simply wins, with no
                // drift.
                img.data[q + 0] = r * a + oceanR * (1 - a);
                img.data[q + 1] = g * a + oceanG * (1 - a);
                img.data[q + 2] = b * a + oceanB * (1 - a);
                img.data[q + 3] = 255;
            }
        }
    }

    // The destination disc only has on the order of pi*radius^2 pixels
    // (~250000 at this canvas size) - visiting every one of a multi-
    // million-point global grid (GDPS, HRDPS, RDWPS, ... are all over
    // 2.8 million points) just to re-stamp the same handful of
    // destination pixels repeatedly is pure waste, and was the
    // dominant cost of this function before this stride was added.
    // Capping the total points visited to a fixed budget, regardless
    // of source resolution, keeps every domain's cost similar; the
    // block-stamping above (pointSize) keeps coverage solid even at
    // the resulting stride. Small/regional grids are already under the
    // budget, so stride stays 1 and nothing changes for them.
    var targetVisitBudget = 200000;
    var stride = Math.max(1, Math.ceil(Math.sqrt((nx * ny) / targetVisitBudget)));

    // The gap this closes only shows up for an unusually COARSE native
    // grid, not a fine one: stride above only ever skips points, it
    // never makes sparse native data denser, so a 1deg-or-coarser global
    // grid (CanSIPS's 360x180 field, for one - 64800 points, already
    // under budget, so stride stays 1 and nothing is skipped) can still
    // have far fewer native points than GDPS/HRDPS/etc, which this
    // function's fixed pointSize (sized only off the canvas, not the
    // source grid) was tuned against. When adjacent source points
    // project further apart on screen than that fixed block is wide,
    // the blocks stop overlapping and leave real gaps between them -
    // thin bands across the whole sphere, worst exactly at the most
    // front-on part of the view (the sub-point) where projected spacing
    // between samples is largest. Measuring that real spacing near the
    // sub-point - guaranteed visible, since it's by definition centered
    // on screen - and growing pointSize to at least cover it (never
    // shrinking it below the canvas-based baseline above, which still
    // governs every denser grid unchanged) fixes this generically,
    // rather than special-casing any one domain.
    //
    // The probe point itself has to track wherever the view is actually
    // centered right now, not a fixed spot in the grid's own index
    // space: midLonLat (this function's own lon0/lat0 above) is the
    // grid array's geometric middle point, which is only the visible
    // sub-point when yaw/pitch/roll are still at their default (0,0,0).
    // Rotate a global or near-global grid (GEPS, REPS, GFS, GDPS,
    // CanSIPS - anything whose domain covers enough of the sphere to
    // have a meaningful "far side") far enough - a yaw near 180 degrees
    // is the simplest way to hit it, but it's a continuous range, not
    // one exact angle - and that fixed point ends up on the sphere's
    // own far side, where projectToScreen correctly returns null for
    // it. subpoint null short-circuited this whole block below,
    // silently leaving pointSize at the canvas-only baseline for
    // whatever's NOW actually facing the camera - producing a dense
    // crosshatch of real, uncovered gaps centered on screen, not a
    // limb/edge artifact, because that's exactly the region this
    // measurement was supposed to cover and silently wasn't once the
    // grid's own fixed midpoint rotated out of view.
    //
    // Fixed by converting the view's own current center - (lon0, lat0)
    // in degrees, the same "straight ahead" point projectToScreen
    // itself is built around - back to a native grid index via
    // getIxIy (the inverse of getLonLat), and probing there instead.
    // Falls back to the grid's own fixed array midpoint when that index
    // lands outside the grid's own bounds - an ordinary regional domain
    // like RAP or HRDPS, which doesn't wrap the sphere at all, so
    // yawing it only ever moves the whole patch off-center rather than
    // bringing a "far side" into view, and this fixed-midpoint
    // measurement already behaved fine there before.
    var midIx = Math.floor((nx - 1) / 2);
    var midIy = Math.floor((ny - 1) / 2);
    var probeLon = midLonLat[0];
    var probeLat = midLonLat[1];
    var lon0Deg = ((lon0 * 180 / Math.PI) % 360 + 360) % 360;
    var lat0Deg = lat0 * 180 / Math.PI;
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

            var c = colorscale(z);
            plotBlock(screen[0], screen[1], 255 * c.r, 255 * c.g, 255 * c.b, c.a);
        }
    }

    // Smoothly shade the interior on top of the splats above, wherever
    // there's a complete native cell to do it with: each cell spanning
    // 4 neighboring (stride-apart) grid points is split into 2
    // triangles (sharing the diagonal from the cell's first corner to
    // its opposite one) and Gouraud-shaded via fillTriangle() - each
    // vertex gets its own grid point's already-blended, fully opaque
    // color (blendOverColor(colorscale(...))), smoothly interpolated
    // across the triangle. Since a shared edge between two adjacent
    // cells always gets the exact same two vertex colors from both
    // sides, the colors agree exactly along that edge and the two
    // cells blend into each other with no visible seam - replacing
    // plotBlock's mosaic-of-flat-tiles look with a continuously-shaded
    // surface, which is what actually fixes a coarse, spatially smooth
    // field looking speckled rather than just further anti-aliasing
    // each tile's own edges (see renderGlobe()'s/this function's
    // earlier history for that distinction).
    // Left to the splat loop above, deliberately not filled in here, is
    // anywhere a full cell isn't available: past the domain's last row
    // or column (no "next" corner to complete a cell with), a NaN
    // corner, or a corner on the back of the globe - the splat loop
    // already guarantees full, gap-free coverage everywhere, including
    // those cases, so skipping an incomplete cell here only means
    // missing a chance to smooth an edge cell, never leaving a hole.
    //
    // Only worth doing at all on a coarse domain. The mosaic texture
    // this fixes only becomes visible once a native cell's splatted
    // block is large on screen - a dense grid's blocks are already
    // sub-pixel-ish at any reasonable canvas size (confirmed visually:
    // RAP's splat-only and quad-shaded renders are indistinguishable
    // at 1000x1000), so for a dense grid this pass pays real per-pixel
    // rasterization cost (measured ~4-5x slower than splat-only) for a
    // difference nobody can see. Reuses the same 100000-point line that
    // used to pick the (now-removed) 4x antialias supersample bucket -
    // that was the same "few large native cells" condition this is.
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

                var cc00 = blendOverColor(colorscale(z00));
                var cc10 = blendOverColor(colorscale(z10));
                var cc11 = blendOverColor(colorscale(z11));
                var cc01 = blendOverColor(colorscale(z01));

                fillTriangle(img.data, renderSize, p00, cc00, p10, cc10, p11, cc11);
                fillTriangle(img.data, renderSize, p00, cc00, p11, cc11, p01, cc01);
            }
        }

        // The loop above never pairs qx = nx - 1 with qx = 0 - it only
        // ever advances qx by stride, so it treats the grid's last
        // column like any other domain edge with no "next" corner to
        // complete a cell with. That's correct for a regional grid
        // (RAP, HRDPS - Lo1/Lo2 don't come anywhere near spanning a
        // full circle), but wrong for a grid whose Lo1/Lo2 already
        // tile the whole 360 degrees (CanSIPS: Lo1=0.5, Lo2=359.5,
        // 1-degree spacing - one more 1-degree step from Lo2 lands
        // exactly back on Lo1). There, column nx-1 and column 0 are
        // genuinely adjacent on the real sphere, one native cell apart
        // like every other pair - leaving that seam unstitched fell
        // through to the splat loop's fixed-pixel-size blocks, whose
        // spacing doesn't adapt to the sphere's own foreshortening, so
        // wherever the projection spreads rows further apart than a
        // block's reach (most visibly near the equator - rows compress
        // back together near the poles) gaps show through as a visible
        // dashed line running pole-to-pole right along the seam.
        // Stitching one extra ring of cells across it closes that gap
        // the same way the main loop closes every other cell. Only
        // valid at stride 1 (pairing native columns nx-1 and 0
        // directly) - guaranteed true here, since this whole function
        // only reaches this point under the nPoints<=100000 gate
        // above, comfortably under targetVisitBudget, so stride is
        // always 1.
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

                var wc00 = blendOverColor(colorscale(w00));
                var wc10 = blendOverColor(colorscale(w10));
                var wc11 = blendOverColor(colorscale(w11));
                var wc01 = blendOverColor(colorscale(w01));

                fillTriangle(img.data, renderSize, wp00, wc00, wp10, wc10, wp11, wc11);
                fillTriangle(img.data, renderSize, wp00, wc00, wp11, wc11, wp01, wc01);
            }
        }
    }

    ctx.putImageData(img, 0, 0);

    drawGraticule(ctx, cx, cy, radius, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, renderSize);

    // The box filter: averages each supersample x supersample block of
    // the oversized offscreen image into one final pixel, in plain
    // per-channel arithmetic - the same
    // anti-aliasing effect the browser's own downscale used to produce
    // (smoothing the hard edges of plotBlock's splats and the
    // graticule's stroked lines together), but computed here, in our
    // own code, the same way on every browser, rather than handed to a
    // compositing step - page box-painting, canvas minification,
    // whichever a given browser/display happens to use - that isn't
    // guaranteed to agree across them (see renderGlobe()'s comment).
    // This isn't a color-managed, linear-light-correct resize - it's a
    // plain average of sRGB-encoded byte values, the simplest resize
    // filter there is - but "plain and identical everywhere" is exactly
    // the property being chased here, more than strict photometric
    // correctness for a few edge pixels.
    // Alpha is averaged the same simple way, un-premultiplied: every
    // pixel this function itself ever writes at full alpha coverage is
    // already fully opaque (255) - plotBlock and the background fill
    // both only ever write 0 or 255 - so the only pixels that end up
    // with a fractional alpha after this average are the ones straddling
    // the sphere's own outer edge, where some of their source samples
    // were inside the disc and some weren't; that's the one place a
    // soft, partially-transparent edge is actually wanted, so the
    // sphere's limb still reads as a circle and not a jagged ring of
    // full-alpha pixels against #globe's own CSS "space" background.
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
// every 30 degrees, plus the sphere's own outline - drawn as real
// vector strokes with ctx.stroke() rather than written into the pixel
// buffer above, so they come out properly anti-aliased at any
// resolution instead of picking up the same hard pixel edges as the
// block-stamped data. Visibility uses the same cosc test as the data
// loop above: a line crossing the horizon is split into separate
// subpaths (moveTo wherever it re-enters visibility) rather than drawn
// straight across the back of the sphere.
function drawGraticule (ctx, cx, cy, radius, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, size) {
    ctx.save();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.25)";
    ctx.lineWidth = Math.max(1, size / 600);

    function project (lonDeg, latDeg) {
        return projectToScreen(lonDeg, latDeg, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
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
    ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
    ctx.stroke();

    ctx.restore();
}

// A third, fixed-camera view: an ordinary flat local map, north-up,
// centered on an arbitrary point (centerLon/centerLat) and spanning
// +/-radiusKm in every direction - the globe's curvature is negligible
// at this scale (well under a percent of error even at 50km), so unlike
// renderGridToGlobeCanvas this uses a plain local tangent-plane
// projection rather than true spherical geometry: each grid point's
// lon/lat is converted to straight-line east/north kilometer offsets
// from the center (the standard small-area flat-earth approximation -
// 1 degree of latitude is ~111.32km everywhere, 1 degree of longitude is
// that same ~111.32km scaled by cos(latitude), since meridians converge
// toward the poles), then plotted on an ordinary x/y grid. This is
// exactly the "north-up" property a local inset map is expected to
// have, which matters most for a non-north-up native grid (HRDPS's
// Rotated Lat/Lon, or any Polar Stereographic/Lambert Conformal/
// Mercator domain) - rendering this view directly in native row/column
// order, the way renderGridToCanvas does for the full-domain flat view,
// would visibly tilt the local area by however far the native grid's
// own "up" direction happens to differ from true north at that point.
//
// Built from computeRatios' own output (the exact same `ratios` array
// renderGridToCanvas/renderGridToGlobeCanvas use), never a freshly
// recomputed local min/max of the raw physical values - so this stays
// exactly consistent with however an ensemble's own per-member
// normalization already works elsewhere on the page, rather than
// quietly reintroducing a second, slightly different notion of "this
// point's value" just for this view. What differs between this view's
// two side-by-side panels (see the page-wiring section's renderLocal)
// is only how that existing 0..1 ratio gets remapped onto the visible
// color range before calling colorscale() - controlled by `mode`:
//   "fit"     - stretches this window's OWN min/max ratio (recomputed
//               fresh on every render, from whatever's actually in
//               view) across the full color range - maximum contrast
//               for this specific window, at the cost of a color no
//               longer meaning the same physical value it does
//               elsewhere on the page (a field that's uniform within
//               the window reads as uniform here regardless of its
//               value, same as it would zooming a photo into clear sky).
//   "windowed" - no stretch at all: z is clamped into a fixed half of the
//               *shared* ratio scale (windowRatioRange, {0,0.5} or
//               {0.5,1} - chosen by the caller's pickWindowRatioRange)
//               and fed straight to colorscale(), so a color here means
//               exactly the same physical value it does on the shared
//               colorbar, the flat view and the globe - just restricted
//               to whichever half the chosen point falls in. Since
//               colorscale() itself runs black-blue-white as its input
//               climbs 0 to 0.5 and white-red-black as it climbs 0.5 to
//               1, this means the lower half always reads dark-blue-white
//               and the upper half always reads white-red-dark - the
//               panel's own colorbar key (see renderLocal) is redrawn to
//               match whichever half is current, unlike "fit"'s key
//               (always the full gradient, grid-independent, drawn once).
// Returns the {ratioMin, ratioMax} actually used (so the caller can
// label its colorbar key in physical units - see updateLocalColorbar),
// or null if nothing in the window had any data to draw at all.
//
// Draws in 2 passes onto one shared pixel buffer: a flat, single-color
// block per native point (same idea as the globe's own splat pass),
// then a Gouraud-shaded quad-fill pass on top wherever a full native
// cell is available - exactly renderGridToGlobeCanvas's own 2-pass
// technique (see its own comment for the full rationale, and this
// function's body for why there's no stride/supersampling/visit-budget
// machinery needed here the way the globe's own passes have: this view
// only ever has a handful to a few hundred native points in range in
// the first place - HRDPS at ~2.5km spacing over a 100km-wide box is on
// the order of 40x40).
// Pure geography -> screen math for the local view's tangent-plane
// projection, factored out of renderGridToLocalCanvas so drawLocalContour
// (same idea as drawFlatContour, but for a local panel instead of #plot -
// see its own comment) can place a grid point on screen exactly the same
// way the panel itself was drawn, without needing to duplicate this by
// hand. offsetKm is exposed alongside toScreen because
// renderGridToLocalCanvas's own halfPx calculation needs raw km
// distances between neighboring points, not their screen positions.
function makeLocalProjector (centerLat, centerLon, radiusKm, size) {
    var cx = size / 2;
    var cy = size / 2;
    var scale = size / (2 * radiusKm); // canvas pixels per kilometer
    var KM_PER_DEG_LAT = 111.32;
    var cosLat = Math.cos(centerLat * Math.PI / 180);
    // A degenerate cosLat (a window centered within a hair of either
    // pole) would make a degree of longitude span ~0km, i.e. an
    // effectively infinite east/west stretch - not a real scenario for
    // any bundled or realistically-uploaded domain, but floored well
    // above actual 0 so this can never divide into Infinity/NaN rather
    // than just a very large (and quickly clipped) number.
    var kmPerDegLon = KM_PER_DEG_LAT * Math.max(0.01, cosLat);

    // Local tangent-plane offset (kilometers east/north of the center)
    // for an arbitrary lon/lat - shared by both the forward direction
    // (plotting a grid point) and the reverse one (the page's own hover
    // handler turns a mouse position back into a lon/lat by inverting
    // this same pair of formulas). Longitude difference is normalized
    // into (-180, 180] first so a window straddling the antimeridian
    // (lon wrapping from 179.9 to -179.9) still measures the short way
    // around rather than nearly all the way around the planet the long
    // way - the same wraparound a plain subtraction would otherwise get
    // wrong.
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

// The window's own geographic box, then straight to a native ix/iy index
// range via getIxIy (the inverse of getLonLat, already implemented for
// every projection type this library supports - see its own comment) at
// the box's 4 corners - min/max across whichever corners resolve to a
// real index (a corner can fall outside a projection's own valid domain
// and come back undefined; skipped rather than treated as 0, which would
// otherwise silently pull the index range toward the grid's own corner
// instead of leaving it alone). Factored out of renderGridToLocalCanvas
// so drawLocalContour can run marching squares over exactly the same
// window the panel itself was drawn from, rather than risking the two
// drifting out of sync. Returns null if the window and grid don't
// overlap at all.
function computeLocalIndexWindow (grid, centerLat, centerLon, radiusKm) {
    var KM_PER_DEG_LAT = 111.32;
    var cosLat = Math.cos(centerLat * Math.PI / 180);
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
    // real bounds: the 4 geographic corners above only bound the exact
    // requested window, but a coarse domain (CanSIPS, GEPS/REPS, ...)
    // can easily have zero native points strictly inside that box while
    // still having a perfectly good neighbor just outside it - this
    // still shows that neighbor rather than rendering nothing just
    // because the window's edges happened to land between grid points.
    ixMin = Math.max(0, Math.floor(ixMin) - 1);
    ixMax = Math.min(grid.Nx - 1, Math.ceil(ixMax) + 1);
    iyMin = Math.max(0, Math.floor(iyMin) - 1);
    iyMax = Math.min(grid.Ny - 1, Math.ceil(iyMax) + 1);
    if (ixMin > ixMax || iyMin > iyMax) return null; // window and grid don't overlap at all

    return { ixMin: ixMin, ixMax: ixMax, iyMin: iyMin, iyMax: iyMax };
}

function renderGridToLocalCanvas (grid, ratios, canvas, centerLat, centerLon, radiusKm, mode, windowRatioRange) {
    var size = canvas.width; // caller sets a fixed square size, same convention as the globe
    var projector = makeLocalProjector(centerLat, centerLon, radiusKm, size);
    var cx = projector.cx;
    var cy = projector.cy;
    var scale = projector.scale;
    var localOffsetKm = projector.offsetKm;

    var ctx = canvas.getContext("2d");

    var nx = grid.Nx;

    var win = computeLocalIndexWindow(grid, centerLat, centerLon, radiusKm);
    if (!win) return null; // window and grid don't overlap at all
    var ixMin = win.ixMin;
    var ixMax = win.ixMax;
    var iyMin = win.iyMin;
    var iyMax = win.iyMax;

    // Cell half-size in screen pixels, from this grid's own local
    // spacing - computed once, from a single neighboring pair in each
    // native direction, rather than per-cell: GRIB2's own regular-grid
    // formats (every projection this library supports) step by a
    // constant native increment, so the local east/north spacing is
    // already extremely close to constant across a window this small,
    // and reusing one measurement for every cell is both simpler and
    // cheaper than re-deriving it at each one.
    //
    // u and v below are the native ix-step and iy-step as vectors in
    // local east/north kilometers, not just their magnitudes: for an
    // unrotated lat/lon grid u is pure east and v is pure north, but for
    // a Rotated Lat/Lon grid (HRDPS) or any map-projected one, a single
    // native index step generally moves diagonally in true east/north
    // terms. Two axis-aligned squares (half-size r) centered a vector
    // w=(wx,wy) apart just touch, with no gap, exactly when
    // r = max(|wx|,|wy|)/2 - so that quantity, maximized not just over u
    // and v themselves but also their diagonal combinations u+v and u-v
    // (the grid's actual diagonal neighbors, (ix+1,iy+1) and
    // (ix+1,iy-1)), is the smallest r that leaves no gap in any
    // direction. Checking only u and v and skipping the diagonals - this
    // function's first two versions did - undersizes the square whenever
    // the diagonal neighbor's own required r happens to exceed both
    // individual axis steps', which is generically true for a rotated
    // grid (confirmed on HRDPS: u and v each need r~1.1km, but u+v and
    // u-v each need r~1.68km) - the result was a regular diagonal
    // lattice of visible gaps, worst exactly along the grid's own actual
    // row/column direction. Taking the max across all 4 overcovers a
    // non-square native cell slightly in the other directions (some
    // harmless overlap with its neighbors, resolved by whichever cell
    // happens to draw last) rather than undercovering it in any -
    // overlap is the direction this approximation should err in, since
    // a gap reads as a rendering bug and a little overlap doesn't.
    // Falls back to a fixed, reasonable default only in the degenerate
    // case where the window has just a single column or row to measure
    // from (nothing to difference against) - rare, but possible for a
    // very coarse grid zoomed in tightly.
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
    // across its full color range - see this function's own header
    // comment for what "fit" vs "windowed" mean. Done as a separate pass
    // over the window (rather than folded into the draw loop below)
    // because "fit" needs to know the window's own min/max ratio BEFORE
    // any cell can be colored, not after.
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
    // shared by both passes below so a given point always comes out the
    // exact same color no matter which pass ends up drawing (or
    // overdrawing) it. Same mid-gray-at-roughly-half-alpha treatment as
    // renderGridToCanvas's own NaN case (see its comment) either way; a
    // real value's own [ratioMin, ratioMax] handling differs by mode -
    // see this function's own header comment for what "fit" vs
    // "windowed" mean:
    //   "fit"     - remaps z onto a FRESH 0..1 relative to this window's
    //               own [ratioMin, ratioMax] (its actual data min/max),
    //               then runs the complete colorscale() gradient on that -
    //               maximum contrast, but a color here can mean anything
    //               depending on the window's own range.
    //   "windowed" - no remap: z is clamped straight into [ratioMin,
    //               ratioMax] (one of pickWindowRatioRange's two fixed
    //               halves) and fed to colorscale() as-is, so this always
    //               reads a real, true slice of the shared gradient - the
    //               lower half {0, 0.5} only ever runs dark-blue-white,
    //               the upper half {0.5, 1} only ever runs white-red-dark,
    //               matching renderColorbar's own key for this panel
    //               (see renderLocal, which redraws that key to match).
    function colorFor (z) {
        var c;
        if (z === undefined) {
            c = { r: 127 / 255, g: 127 / 255, b: 127 / 255, a: 127 / 255 };
        } else if (mode === "fit") {
            var remapped = ratioSpan > 0 ? (z - ratioMin) / ratioSpan : 0.5;
            if (remapped < 0) remapped = 0; else if (remapped > 1) remapped = 1;
            c = colorscale(remapped);
        } else {
            var clamped = z;
            if (clamped < ratioMin) clamped = ratioMin; else if (clamped > ratioMax) clamped = ratioMax;
            c = colorscale(clamped);
        }
        return blendOverColor(c);
    }

    // Drawn into a raw pixel buffer (like renderGridToGlobeCanvas's own
    // img), not via ctx.fillRect calls as this function used to - the
    // quad-fill pass below needs fillTriangle()'s direct per-pixel
    // writes to Gouraud-shade a triangle, and both passes have to share
    // one buffer so the second can paint over the first. An untouched
    // pixel stays alpha 0 (createImageData's own default), same as the
    // plain ctx.clearRect() this replaces, so the canvas's own CSS white
    // background still shows through anywhere neither pass draws.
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
            // Fully off-canvas cells are common right at the padded
            // edge of the index window (that padding exists to catch a
            // coarse grid's neighbors, not all of which land back
            // on-screen) - skipped rather than drawn and clipped, pure
            // wasted work either way.
            if (sx + halfPx < 0 || sx - halfPx > size || sy + halfPx < 0 || sy - halfPx > size) continue;

            plotLocalBlock(sx, sy, halfPx, colorFor(ratios[iy * nx + ix]));
        }
    }

    // Second pass, painted directly on top of the first: smoothly
    // Gouraud-shades the interior of every COMPLETE native cell (4
    // neighboring grid points, none of them missing data) as 2
    // triangles sharing the cell's own diagonal - exactly the technique
    // renderGridToGlobeCanvas's own quad-fill pass uses to stop a
    // coarse-but-smooth domain like CanSIPS reading as a mosaic of flat
    // tiles (see that function's own comment for the full rationale).
    // Each corner gets its own point's color, interpolated continuously
    // across the triangle by fillTriangle(), which replaces the first
    // pass's flat blocks with a continuously-shaded surface wherever a
    // full cell is available. Left to the first pass, deliberately not
    // overdrawn here: the window's last row/column (no "next" corner to
    // complete a cell with) and any cell touching a missing-data point -
    // the first pass already guarantees those stay covered, just not
    // smoothed.
    //
    // Unlike the globe, this runs unconditionally, at a flat stride of
    // 1, over every point in the window - there's no 100000-point gate
    // or visit-budget stride here because there's nothing to budget for:
    // this view only ever has a handful to a few hundred native points
    // in range in the first place (see this function's own header
    // comment), nowhere near where quad-filling becomes expensive.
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

// Marks the exact chosen center point (centerLat/centerLon, the window's
// own middle) with a horizontal and a vertical line crossing at (cx, cy)
// - the same reference-line style drawGraticule uses for the globe's own
// lat/lon grid (same color, same size-relative line width), so the two
// views read as a matching pair rather than one having a different kind
// of overlay than the other. Unlike the globe's graticule this isn't a
// coordinate grid - just the one crosshair - since a local view has no
// other fixed lines of latitude/longitude worth drawing at this scale;
// it mainly exists so the chosen point stays visually anchored as the
// radius changes (zooming in or out around it shouldn't make it look
// like the view recentered on something else). Drawn after
// putImageData, directly on the canvas via the ordinary Canvas 2D API
// (not into `img` with the rest of this function's own pixels), since a
// stroked line is exactly what that API is for and there's no need to
// hand-rasterize one into the raw buffer the way fillTriangle has to.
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
// drawLocalContour and drawGlobeContour below: given one cell's 4
// corner values and already-projected screen positions, adds this
// cell's own contour segment(s) - wherever its corners cross threshold
// - to ctx's current (already-begun) path. Does nothing for a cell with
// a NaN corner value (isNaN also catches `undefined`, e.g. past a
// sparse array's end) or a null corner position (the globe's far side -
// see drawGlobeContour's own comment; never happens for the flat/local
// views, which always have a real position for every corner). Having
// this written once, rather than three times over, matters most for
// the one genuinely tricky part - the 4-edge "saddle" case's asymptotic
// decider (compare the cell's own average value against the threshold,
// rather than always picking the same diagonal, which would otherwise
// visibly disconnect the line at some saddle cells and not others
// depending on which way the threshold happens to straddle them) - so
// all three views are guaranteed to resolve it the same way.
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

// Same marching-squares idea as drawFlatContour (traces every point
// where a field crosses valueThreshold as a black line), but for a
// local panel's own tangent-plane projection instead of #plot's row/
// column raster - a grid point's screen position has to go through the
// same lon/lat -> local east/north offset -> pixel transform the panel
// itself was drawn with (makeLocalProjector), rather than a destRow-
// based pixel-center lookup, and runs over the exact same index window
// renderGridToLocalCanvas itself used (computeLocalIndexWindow) so the
// line can never drift out of sync with what's actually drawn beneath
// it. Pass null to just clear any previous line - see drawFlatContour's
// own comment for why that doubles as this canvas's resize handling
// too. Unlike drawFlatContour there's no letterboxing to account for:
// renderLocal sets localFitCanvas/localWindowCanvas's own backing
// resolution to exactly their frame's CSS size, so this overlay's CSS
// box (the same square, see its own CSS comment) is already the right
// coordinate space with no further scale/offset needed beyond the
// projector itself.
//
// valueThreshold is a PHYSICAL value (the field's own real units), not
// a 0..1 ratio - see drawFlatContour's own comment for why, and for
// what that means for a genuine ensemble (one fainter line per member,
// rather than one line through the already-blended fill).
//
// Corner screen positions (posAt below) are cached across the whole
// window rather than recomputed per cell: unlike the values compared
// against valueThreshold, a corner's screen position never depends on
// which member is being traced, so for an ensemble (many members, each
// walking this same window) computing each one only once up front - a
// getLonLat lookup plus a trig-based toScreen call apiece - avoids
// redoing that work nMembers times over.
function drawLocalContour (contourCanvasEl, grid, centerLat, centerLon, radiusKm, valueThreshold) {
    var ctx = contourCanvasEl.getContext("2d");
    var rect = contourCanvasEl.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var w = Math.max(1, Math.round(rect.width * dpr));
    var h = Math.max(1, Math.round(rect.height * dpr));
    if (contourCanvasEl.width !== w || contourCanvasEl.height !== h) {
        contourCanvasEl.width = w;
        contourCanvasEl.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    if (valueThreshold === null || !grid) return;

    var win = computeLocalIndexWindow(grid, centerLat, centerLon, radiusKm);
    if (!win) return;

    var projector = makeLocalProjector(centerLat, centerLon, radiusKm, rect.width);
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

// Bundles up the orthographic projection's own center/rotation setup
// (the same lon0/lat0/sinLat0/.../cosPitch/sinPitch block
// renderGridToGlobeCanvas computes for itself) into one reusable
// toScreen(lonDeg, latDeg) closure, built around projectToScreen - the
// exact same top-level function the fill renderer's splat loop and its
// quad-shading pass both already call, so a contour traced with this
// can never drift from what renderGridToGlobeCanvas itself draws.
// Deliberately NOT reusing renderGridToGlobeCanvas's own `size`
// (its offscreen canvas is rendered at size * GLOBE_AA_SUPERSAMPLE,
// then box-filtered down): a contour is one thin stroked line, not a
// per-pixel fill, so it doesn't need that supersampling - it's
// computed directly at the overlay canvas's own CSS display size
// (`size` here), which also keeps cx/cy/radius in the same coordinate
// space drawGlobeContour's own canvas-sizing code already uses.
function makeGlobeProjector (grid, pitch, roll, yaw, size) {
    var nx = grid.Nx;
    var ny = grid.Ny;
    var midLonLat = grid.getLonLat(Math.floor((nx - 1) / 2), Math.floor((ny - 1) / 2));
    var lon0 = midLonLat[0] * Math.PI / 180 + yaw;
    var lat0 = midLonLat[1] * Math.PI / 180;
    var sinLat0 = Math.sin(lat0);
    var cosLat0 = Math.cos(lat0);
    var cosRoll = Math.cos(roll);
    var sinRoll = Math.sin(roll);
    var cosPitch = Math.cos(pitch);
    var sinPitch = Math.sin(pitch);
    var cx = size / 2;
    var cy = size / 2;
    var margin = Math.max(2, Math.round(size / 300));
    var radius = size / 2 - margin;

    function toScreen (lonDeg, latDeg) {
        return projectToScreen(lonDeg, latDeg, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
    }

    return { cx: cx, cy: cy, radius: radius, toScreen: toScreen };
}

// Same marching-squares idea as drawFlatContour/drawLocalContour (both
// via the shared traceContourCell), now over the globe's own
// orthographic projection (makeGlobeProjector above) instead of a flat
// raster or a local tangent-plane one. Reuses the exact same stride
// renderGridToGlobeCanvas itself computes for its splat loop (nx*ny
// capped to the same ~200000-point visit budget), so a global, multi-
// million-point domain (GDPS, GEPS, ...) costs about the same to trace
// a contour over as it does to fill - this is one of two things this
// function has to think about that drawFlatContour/drawLocalContour
// don't (the flat view is always one pass over its own native
// resolution, and the local view's own index window is always small).
// The other is the horizon: unlike a flat raster or a small local
// patch, a sphere only ever shows one hemisphere at a time, and a cell
// can straddle that edge - one or more corners facing the viewer, one
// or more facing away. makeGlobeProjector's own toScreen returns null
// for a point facing away (exactly renderGridToGlobeCanvas's own
// projectToScreen behavior); traceContourCell already skips a cell with
// any null corner position, same as the quad-shading pass just above in
// renderGridToGlobeCanvas does for a triangle under the identical
// condition.
// A global grid that tiles the full 360 degrees of longitude (CanSIPS,
// at stride 1) gets one extra pass stitching the antimeridian seam
// (nx-1 paired with column 0), mirroring renderGridToGlobeCanvas's own
// isGlobalLonWrap pass for exactly the same reason: the main loop never
// pairs those two columns on its own, since it only ever steps forward
// by stride.
function drawGlobeContour (contourCanvasEl, grid, pitch, roll, yaw, valueThreshold) {
    var ctx = contourCanvasEl.getContext("2d");
    var rect = contourCanvasEl.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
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
    var projector = makeGlobeProjector(grid, pitch, roll, yaw, rect.width);
    var nMembers = grid.DataValues.length;
    var alpha = nMembers > 1 ? 0.2 : 0.85;

    // Corner screen positions, cached for the whole sphere (not just one
    // member's own pass) for the same reason drawLocalContour's own
    // posAt caches them - a corner's screen position never depends on
    // which member is being traced, only its value does, so for an
    // ensemble this avoids nMembers-many repeats of the same
    // getLonLat+toScreen work. Keyed sparsely (a plain object, not a
    // dense array) since the strided/wrap loops below only ever visit a
    // small, scattered subset of a potentially multi-million-point
    // grid's own index space.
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

    // Same visit-budget stride renderGridToGlobeCanvas itself computes
    // (see that function's own comment) - deliberately recomputed here
    // rather than threaded through as a parameter, so this always
    // matches whatever that function just drew regardless of how its
    // own formula might change in the future.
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

// Everything below is page wiring, not decoder logic: load bytes (either
// a bundled sample under samples/, fetched relative to this page, or a
// user-picked file via <input type="file">), decode with grib2class the
// same way README.md's own browser example does, render, and show a
// couple of basic facts (grid size, corner coordinates) so the canvas
// isn't the only thing on the page.
(function () {
    var canvas = document.getElementById("plot");
    var globeCanvas = document.getElementById("globe");
    var globeFrame = globeCanvas.parentElement;
    // Two side-by-side copies of the same place (see renderLocal below) -
    // one "fit" panel, one "windowed" panel - sharing one set of
    // lat/lon/radius inputs, so they're always looking at exactly the
    // same window and only ever differ in how they color it.
    var localFitCanvas = document.getElementById("localFit");
    var localFitFrame = localFitCanvas.parentElement;
    var localFitContourCanvas = document.getElementById("localFitContour");
    var localFitColorbar = document.getElementById("localFitColorbar");
    var localFitColorbarMin = document.getElementById("localFitColorbarMin");
    var localFitColorbarMid = document.getElementById("localFitColorbarMid");
    var localFitColorbarMax = document.getElementById("localFitColorbarMax");
    var localWindowCanvas = document.getElementById("localWindow");
    var localWindowFrame = localWindowCanvas.parentElement;
    var localWindowContourCanvas = document.getElementById("localWindowContour");
    var localWindowColorbar = document.getElementById("localWindowColorbar");
    var localWindowColorbarMin = document.getElementById("localWindowColorbarMin");
    var localWindowColorbarMid = document.getElementById("localWindowColorbarMid");
    var localWindowColorbarMax = document.getElementById("localWindowColorbarMax");
    var localLatInput = document.getElementById("localLat");
    var localLonInput = document.getElementById("localLon");
    var localRadiusInput = document.getElementById("localRadiusKm");
    var info = document.getElementById("info");
    var errorBox = document.getElementById("error");
    var sampleSelect = document.getElementById("sampleSelect");
    var fileInput = document.getElementById("fileInput");
    var hoverTooltip = document.getElementById("hoverTooltip");
    var colorbarCanvas = document.getElementById("colorbar");
    var colorbarMin = document.getElementById("colorbarMin");
    var colorbarMid = document.getElementById("colorbarMid");
    var colorbarMax = document.getElementById("colorbarMax");
    var plotContourCanvas = document.getElementById("plotContour");
    var globeContourCanvas = document.getElementById("globeContour");

    // Grid-independent (colorscale() takes only a 0..1 ratio - see its
    // own comment), so this runs once here rather than on every decode;
    // decodeAndRender below only ever updates the three text labels
    // beside it. The local view's "Fit" panel key is identically
    // grid-independent and gets the same one-time treatment (see
    // updateLocalColorbar, which only ever touches its labels) - it's
    // drawn here, not declared next to localFitCanvas above, simply
    // because this is where renderColorbar's own one-time-ness is
    // already established and explained. localWindowColorbar is NOT
    // drawn here - unlike the other two, it isn't grid-independent (see
    // renderColorbar's own header comment on the "Windowed" panel), so
    // renderLocal draws it fresh every time, starting blank until the
    // first renderLocal() call below has an actual grid and window to
    // read a range from.
    renderColorbar(colorbarCanvas);
    renderColorbar(localFitColorbar);

    // demo/index.html loads grib2class.browser.min.js as a plain,
    // synchronous <script> right before this one (no defer/async), so by
    // the time this IIFE runs, that bundle's own top-level code has
    // already executed and set window.grib2class - unless its own
    // <script> tag's request itself failed (most often a dropped/flaky
    // connection, seen in practice on mobile far more than desktop; a
    // stale service-worker/proxy cache or an ad/script blocker can do
    // the same). Previously nothing checked for that here: the very
    // first thing this IIFE's own last line does is call loadSample(),
    // which calls decodeAndRender(), which calls `new grib2class(...)` -
    // and with no global grib2class, that's a bare ReferenceError whose
    // own message ("grib2class is not defined") then got wrapped by
    // decodeAndRender's catch into "Could not decode GDPS.grib2: grib2class
    // is not defined", reading exactly like GDPS.grib2 itself was the
    // problem (as if it were some PNG-packed-product case, decodeAndRender's
    // own catch comment's usual explanation) rather than the real cause:
    // the decoder library never loaded at all. Checking once, up front,
    // replaces that with an accurate message and returns immediately,
    // skipping the rest of this IIFE entirely (no point wiring up
    // sample/file/drag handlers that would all hit the exact same
    // missing global).
    //
    // Deliberately not retried automatically: a dropped connection or a
    // stale cache both go away by a plain page reload, which also means
    // trying again here would mostly just duplicate what the browser's
    // own reload already does, plus a doomed retry when the real cause
    // is a build that never produced this file at all. Reporting the
    // real cause and pointing at the one simple fix is more useful.
    if (typeof grib2class === "undefined") {
        errorBox.textContent =
            "grib2class.browser.min.js failed to load, so nothing here can be decoded. " +
            "This is almost always a dropped network connection partway through loading the page " +
            "(common on a slow or spotty mobile connection) rather than a problem with this browser " +
            "or any particular file - reloading the page usually fixes it.";
        errorBox.hidden = false;
        return;
    }

    // The currently-decoded grid, cached so a window resize - or a
    // drag, see below - can redraw the globe alone (no re-fetch/re-
    // decode) rather than needing the source file again.
    var currentGrid = null;
    var currentRatios = null;
    // This file's own actual decoded min/max in physical units (see
    // computeDisplayRange's own comment) - cached alongside currentRatios
    // so the local view's "windowed" panel (see pickWindowRatioRange and
    // renderLocal below) and both panels' own colorbar labels can convert
    // a ratio back to a physical value without recomputing it.
    var currentDisplayRange = null;
    // Whatever ratio the main colorbar is currently being hovered at, or
    // null when it isn't - drives BOTH drawFlatContour (#plotContour)
    // and drawGlobeContour (#globeContour), since the Flat and Globe
    // views share this one colorbar rather than each having their own
    // (unlike the two Local panels, which do, and so track their own
    // ratio each - see currentLocalFitContourRatio/
    // currentLocalWindowContourRatio below). Kept around only so a
    // window resize (see the ResizeObservers below) can redraw either
    // line at its same threshold instead of it staying stretched to the
    // old size until the next mousemove; the Globe view never needs a
    // redraw-on-drag the same way, since dragging it only starts once
    // the pointer has already left the colorbar (triggering
    // pointerleave below, which clears this back to null first).
    var currentContourRatio = null;
    // The local view's own last-rendered {ratioMin, ratioMax} per panel
    // (renderGridToLocalCanvas's own return value, cached by renderLocal
    // below) plus whatever bar-fraction (0..1, or null) each panel's own
    // colorbar is currently being hovered at - together enough to redraw
    // either panel's drawLocalContour line (the bar-fraction converts to
    // an actual ratio threshold via that panel's own current range, the
    // same conversion updateLocalColorbar already does for its labels)
    // after a center/radius change or a frame resize, same idea as
    // currentContourRatio above.
    var currentLocalFitRange = null;
    var currentLocalWindowRange = null;
    var currentLocalFitContourRatio = null;
    var currentLocalWindowContourRatio = null;

    // Current view orientation, in radians - reset to centered/unrotated
    // whenever a new domain is decoded (see decodeAndRender), so each
    // domain always starts from the same view regardless of how the
    // previous one was left; within one domain it persists across
    // window resizes, which only re-render, not re-decode. roll stays
    // fixed at 0 - the drag handler below only ever changes pitch and
    // yaw - keeping the globe's own Z (vertical/up) axis pointing
    // straight up on screen at all times; projectToScreen still accepts
    // roll generally, this page just never drives it away from zero.
    // yaw spins the view around the N-S polar axis (longitude); see
    // renderGridToGlobeCanvas for how it's applied.
    var pitch = 0;
    var roll = 0;
    var yaw = 0;

    // #plot and #globe are both fixed, equally-sized squares purely via
    // CSS now (see demo/index.html's own comment on .plot-frame) - no JS
    // needed to keep their displayed sizes in sync with each other.
    // #globe still needs its backing-store (pixel buffer) resolution
    // set in JS, since that's a canvas property, not a CSS one; this
    // reads its own frame's current size directly, rather than
    // #plot's, since the two are already the same size by construction.
    //
    // This is set to exactly the frame's own CSS size, not a multiple of
    // it: #globe's backing store and its displayed size are always the
    // same, so the browser never has to scale this canvas at all to
    // paint it (pixelated, set on #globe in index.html, covers the only
    // scaling case left - magnifying for a high-DPI screen's extra
    // device pixels - reliably). Any anti-aliasing the globe wants is
    // produced internally, inside renderGridToGlobeCanvas itself (see
    // its own comment), rather than by handing the browser an
    // oversized backing store and letting its own downscale soften the
    // result - that used to be how this worked, but a browser's
    // minify-scaling behavior isn't guaranteed to stay nearest-neighbor
    // under image-rendering: pixelated the way magnification is, so it
    // was quietly blending colorscale()'s already-correct per-pixel
    // colors together on display, for every field, not just a visually
    // noisier ensemble-derived one.
    function renderGlobe () {
        if (!currentGrid) return;
        var displaySize = globeFrame.clientWidth;
        if (displaySize <= 0) return;

        globeCanvas.width = displaySize;
        globeCanvas.height = displaySize;
        renderGridToGlobeCanvas(currentGrid, currentRatios, globeCanvas, pitch, roll, yaw);
        // Keeps #globeContour's own backing store in sync with its CSS
        // size on every redraw (resize, drag-rotate, a fresh decode -
        // renderGlobe's own callers), the same way drawFlatContour
        // already does for #plotContour. currentContourRatio is only
        // ever non-null while the main colorbar is actively being
        // hovered, which a drag can't be happening during at the same
        // time (dragging starts on #globe itself, only reachable once
        // the pointer has already left the colorbar and cleared this
        // back to null) - so this never actually draws a fresh line
        // mid-drag, just keeps the (usually empty) overlay correctly
        // sized.
        drawGlobeContour(globeContourCanvas, currentGrid, pitch, roll, yaw,
            currentContourRatio === null ? null : ratioToValue(currentContourRatio));
    }

    // Picks which half of the shared ratio scale the "windowed" panel
    // (see renderGridToLocalCanvas's own header comment) should color
    // against: whichever half contains the value exactly at the chosen
    // center point (lat/lon, averaged across members the same way
    // sampleGlobeValues reports them individually - a single scalar is
    // needed here to pick ONE of the 2 halves, so an ensemble's spread
    // isn't meaningful to preserve at this step the way it is for the
    // hover tooltip). Taken straight from colorscale()'s own
    // black-blue-white-red-black gradient (see renderColorbar's and
    // colorFor's own comments) with no remap, the lower half {0, 0.5}
    // always reads dark-blue-white and the upper half {0.5, 1} always
    // reads white-red-dark - "dark" is always the end nearest the file's
    // overall min or max, "white" is always the end nearest its overall
    // midpoint, whichever half is picked. Falls back to the lower half
    // when there's no usable value
    // at the chosen point at all - the point sits outside every member's
    // own coverage, or the file's whole range is degenerate
    // (displayRange.max === displayRange.min, nothing to zoom into
    // anyway) - an arbitrary but fixed choice, same reasoning as any
    // other "has to pick something" default on this page (see e.g.
    // index.html's own comment on the local view's default lat/lon).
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

    // Updates one local panel's own colorbar labels from the
    // {ratioMin, ratioMax} renderGridToLocalCanvas actually used (null if
    // it drew nothing at all, e.g. the window missed the grid's coverage
    // entirely). The key itself (colorbarCanvas's actual gradient
    // pixels) was already drawn once, up above where renderColorbar is
    // first called, and never needs redrawing - see that function's own
    // comment for why it's always the same full gradient regardless of
    // this panel's own range. Only the three labels change here,
    // converting ratio back to a physical value via currentDisplayRange's
    // own min/max and delta, the same affine mapping computeRatios/
    // computeDisplayRange already share for a single-member domain (an
    // approximation for a genuine ensemble, the same one the page's main
    // shared colorbar already makes - see computeDisplayRange's own
    // comment).
    function updateLocalColorbar (minEl, midEl, maxEl, ratioRange, unit) {
        if (!ratioRange || !currentDisplayRange) {
            minEl.textContent = midEl.textContent = maxEl.textContent = "no data";
            return;
        }
        var delta = currentDisplayRange.max - currentDisplayRange.min;
        var physMin = currentDisplayRange.min + ratioRange.ratioMin * delta;
        var physMax = currentDisplayRange.min + ratioRange.ratioMax * delta;
        minEl.textContent = formatHoverValue(physMin, unit);
        midEl.textContent = formatHoverValue((physMin + physMax) / 2, unit);
        maxEl.textContent = formatHoverValue(physMax, unit);
    }

    // This view's own lat/lon/radius inputs, read fresh every call rather
    // than cached - decodeAndRender, a window resize, and the inputs'
    // own "change" handler below all just call this, with no need to
    // separately track whether the inputs or the frame size are what
    // actually changed. Radius is floored at a tiny positive number
    // rather than 0 - a 0 or negative value would divide by zero (or
    // flip the projection) inside renderGridToLocalCanvas's own scale
    // calculation - and NaN (an emptied input box mid-edit) falls back
    // to the same floor rather than passing NaN straight through.
    // Drives both of the view's two side-by-side panels - same place,
    // same radius, only the color mapping differs (see
    // renderGridToLocalCanvas's own header comment) - and each panel's
    // own colorbar key underneath it.
    // Redraws one local panel's own contour line from whatever bar-
    // fraction (0..1, or null if that colorbar isn't currently being
    // hovered) its colorbar is at, converting that fraction - via this
    // panel's own CURRENT {ratioMin, ratioMax} (the same conversion
    // updateLocalColorbar already does for that panel's own labels),
    // then via ratioToValue - all the way to a physical value, since
    // drawLocalContour (like drawFlatContour/drawGlobeContour) traces
    // each member's own raw values against one shared physical
    // threshold, not a ratio. Recomputing fresh here (rather than
    // caching an already-converted value) is what keeps the line
    // correct across a center/radius change: "fit" mode's own range can
    // shift on every single render, so a threshold computed against last
    // render's range would silently drift from what the colorbar itself
    // is now showing.
    function redrawLocalContour (contourCanvasEl, range, barRatio, lat, lon, radiusKm) {
        if (barRatio === null || !range) {
            drawLocalContour(contourCanvasEl, null, lat, lon, radiusKm, null);
            return;
        }
        var actualRatio = range.ratioMin + barRatio * (range.ratioMax - range.ratioMin);
        drawLocalContour(contourCanvasEl, currentGrid, lat, lon, radiusKm, ratioToValue(actualRatio));
    }

    function renderLocal () {
        if (!currentGrid) return;
        var fitSize = localFitFrame.clientWidth;
        var windowSize = localWindowFrame.clientWidth;
        if (fitSize <= 0 || windowSize <= 0) return;

        var lat = parseFloat(localLatInput.value);
        var lon = parseFloat(localLonInput.value);
        var radiusKm = parseFloat(localRadiusInput.value);
        if (isNaN(lat) || isNaN(lon)) return;
        if (isNaN(radiusKm) || radiusKm < 0.1) radiusKm = 0.1;

        var unit = describeUnit(currentGrid);

        localFitCanvas.width = fitSize;
        localFitCanvas.height = fitSize;
        var fitRange = renderGridToLocalCanvas(currentGrid, currentRatios, localFitCanvas, lat, lon, radiusKm, "fit");
        updateLocalColorbar(localFitColorbarMin, localFitColorbarMid, localFitColorbarMax, fitRange, unit);
        currentLocalFitRange = fitRange;
        redrawLocalContour(localFitContourCanvas, fitRange, currentLocalFitContourRatio, lat, lon, radiusKm);

        var windowRatioRange = pickWindowRatioRange(currentGrid, lat, lon, currentDisplayRange);
        // Redrawn every call, not just once like localFitColorbar above -
        // see renderColorbar's own header comment on why the "Windowed"
        // key isn't grid-independent the way the other two are: this is
        // the one place the picked half's own {min, max} actually changes
        // which slice of colorscale() gets drawn.
        renderColorbar(localWindowColorbar, windowRatioRange.min, windowRatioRange.max);
        localWindowCanvas.width = windowSize;
        localWindowCanvas.height = windowSize;
        var windowRange = renderGridToLocalCanvas(currentGrid, currentRatios, localWindowCanvas, lat, lon, radiusKm, "windowed", windowRatioRange);
        updateLocalColorbar(localWindowColorbarMin, localWindowColorbarMid, localWindowColorbarMax, windowRange, unit);
        currentLocalWindowRange = windowRange;
        redrawLocalContour(localWindowContourCanvas, windowRange, currentLocalWindowContourRatio, lat, lon, radiusKm);
    }

    // Dragging the globe tilts it (pitch) and spins it around the N-S
    // polar axis (yaw/longitude), but never rolls it - the Z axis (the
    // globe's own vertical/up direction, as drawn by the graticule's
    // meridians) always stays pointing straight up on screen; roll
    // stays permanently 0. Pointer events cover mouse, touch and pen
    // with one code path; #globe's own touch-action: none
    // (demo/index.html) keeps a touch-drag here from also scrolling the
    // page.
    var dragging = false;
    var lastPointerX = 0;
    var lastPointerY = 0;
    var DRAG_SENSITIVITY = 0.002; // radians per CSS pixel dragged
    var MAX_PITCH = Math.PI / 2 - 0.001; // stop just short of edge-on, never flip upside down

    globeCanvas.addEventListener("pointerdown", function (e) {
        // Without this, Chrome (unlike Firefox) can treat a mouse-drag
        // starting on a canvas as the start of a native image-drag or
        // text-selection gesture, which swallows the pointermove events
        // this handler needs - preventDefault here heads that off.
        e.preventDefault();
        dragging = true;
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        globeCanvas.setPointerCapture(e.pointerId);
        // The hover pointermove handler below skips its own work while
        // dragging (a live readout during rotation would be more
        // distracting than useful), but that means whatever tooltip was
        // showing before the drag started would otherwise just sit
        // there, frozen and increasingly wrong, for the whole gesture.
        hideHoverTooltip();
    });

    globeCanvas.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        var dx = e.clientX - lastPointerX;
        var dy = e.clientY - lastPointerY;
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;

        // Vertical drag maps to pitch, clamped so the pole can't pass
        // overhead and flip the view upside down. Horizontal drag maps
        // to yaw (unclamped - it's a full rotation around the polar
        // axis, so it just wraps around naturally via sin/cos); sign
        // chosen so content tracks the cursor (drag right brings
        // content on the right further into view, like spinning a
        // globe by hand) rather than appearing to move opposite it.
        // Re-renders directly from the cached grid/ratios, no re-fetch
        // or re-decode.
        pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch + dy * DRAG_SENSITIVITY));
        yaw -= dx * DRAG_SENSITIVITY;
        renderGlobe();
    });

    function endGlobeDrag () {
        dragging = false;
    }
    globeCanvas.addEventListener("pointerup", endGlobeDrag);
    globeCanvas.addEventListener("pointercancel", endGlobeDrag);

    // blocks is the list hoverLines() builds: plain text lines plus,
    // for an ensemble point, the normals/members tables. Built with
    // createElement/textContent throughout (never innerHTML) - same as
    // the old plain-text tooltip, every value here is a number or a
    // fixed label string we wrote ourselves, never raw file bytes
    // echoed as markup, but there's no reason to introduce an HTML-
    // string code path when a DOM-node one is just as easy and remains
    // immune to that class of bug by construction.
    // A small rotated-glyph span for a direction value (see
    // formatMemberValues/directionArrowRotationDeg) - arrowDeg is
    // already the "points where it's headed" angle, so this just
    // applies it as a CSS rotation; styling (size/spacing) lives in
    // index.html's .hover-arrow rule, since only the angle is per-value.
    function buildArrowSpan (arrowDeg) {
        var arrow = document.createElement("span");
        arrow.className = "hover-arrow";
        arrow.textContent = "\u2191";
        arrow.style.transform = "rotate(" + arrowDeg + "deg)";
        return arrow;
    }

    function showHoverTooltip (clientX, clientY, blocks) {
        hoverTooltip.replaceChildren();
        blocks.forEach(function (block) {
            if (block.type === "table") {
                var table = document.createElement("table");
                table.className = block.className;
                block.rows.forEach(function (rowCells) {
                    var tr = document.createElement("tr");
                    rowCells.forEach(function (cell) {
                        var td = document.createElement("td");
                        if (cell && typeof cell === "object" && "label" in cell) {
                            var label = document.createElement("span");
                            label.className = "hover-stat-label";
                            label.textContent = cell.label;
                            var value = document.createElement("span");
                            value.className = "hover-stat-value";
                            value.textContent = cell.value;
                            td.appendChild(label);
                            td.appendChild(value);
                        } else if (cell && typeof cell === "object" && "text" in cell) {
                            // A per-member direction cell: number, then
                            // the arrow, then the trailing "," (if any) -
                            // see formatMemberValues' own comment for why
                            // this needs its own shape instead of one
                            // concatenated string.
                            td.appendChild(document.createTextNode(cell.text));
                            if (cell.arrowDeg !== undefined) td.appendChild(buildArrowSpan(cell.arrowDeg));
                            if (cell.suffix) td.appendChild(document.createTextNode(cell.suffix));
                        } else {
                            td.textContent = cell;
                        }
                        tr.appendChild(td);
                    });
                    table.appendChild(tr);
                });
                hoverTooltip.appendChild(table);
            } else {
                var div = document.createElement("div");
                div.appendChild(document.createTextNode(block.text));
                if (block.arrowDeg !== undefined) div.appendChild(buildArrowSpan(block.arrowDeg));
                hoverTooltip.appendChild(div);
            }
        });
        hoverTooltip.hidden = false;
        // Offset a little past the cursor tip so the tooltip doesn't
        // sit directly under the pointer (which would make it flicker
        // as the pointer ends up "over" the tooltip instead of the
        // canvas) - pointer-events:none on the tooltip (demo/index.html)
        // is the other half of preventing that.
        hoverTooltip.style.left = (clientX + 14) + "px";
        hoverTooltip.style.top = (clientY + 14) + "px";
    }

    function hideHoverTooltip () {
        hoverTooltip.hidden = true;
    }

    // #plot is drawn one canvas pixel per native grid point, but
    // DISPLAYED via object-fit: contain inside a square frame
    // (demo/index.html's own comment on #plot) - for any domain whose
    // Nx:Ny aspect ratio isn't square (virtually all of them), contain
    // letterboxes/pillarboxes the actual drawn content within that
    // square, centered, rather than stretching it to fill the square on
    // both axes independently. getBoundingClientRect() still reports the
    // full square box regardless (object-fit changes how the content is
    // painted inside the box, never the box itself), so naively scaling
    // by canvas.width/rect.width and canvas.height/rect.height
    // separately - as if the content filled the box on both axes - is
    // only correct for a perfectly square grid; for every other grid it
    // silently maps clicks in the letterboxed margin to some wrong-but-
    // still-in-range grid cell instead of recognizing them as off the
    // drawn content, and distorts the mapping everywhere else by however
    // much the two axes' assumed scale factors disagree with the single
    // uniform one object-fit: contain actually used. This mirrors
    // object-fit: contain's own placement algorithm (uniform scale =
    // the smaller of the two axis ratios, content centered in the
    // larger axis) to recover the correct grid index, or null if the
    // position falls in the letterboxed margin rather than on the
    // drawn content.
    function flatCanvasColRow (canvasEl, grid, clientX, clientY) {
        var rect = canvasEl.getBoundingClientRect();
        var scale = Math.min(rect.width / grid.Nx, rect.height / grid.Ny);
        var contentLeft = rect.left + (rect.width - grid.Nx * scale) / 2;
        var contentTop = rect.top + (rect.height - grid.Ny * scale) / 2;

        var col = Math.floor((clientX - contentLeft) / scale);
        var destRow = Math.floor((clientY - contentTop) / scale);
        if (col < 0 || col >= grid.Nx || destRow < 0 || destRow >= grid.Ny) return null;
        return { col: col, destRow: destRow };
    }

    canvas.addEventListener("pointermove", function (e) {
        if (!currentGrid) return;

        var hit = flatCanvasColRow(canvas, currentGrid, e.clientX, e.clientY);
        if (!hit) {
            hideHoverTooltip();
            return;
        }

        var row = flatRowIsFlipped(currentGrid) ? (currentGrid.Ny - 1 - hit.destRow) : hit.destRow;
        var lonLat = currentGrid.getLonLat(hit.col, row);
        var values = sampleFlatValues(currentGrid, hit.col, row);
        var declinationDeg = isCircularDirectionVariable(currentGrid) ? flatScreenUpBearingDeg(currentGrid, hit.col, row) : undefined;

        showHoverTooltip(e.clientX, e.clientY, hoverLines(currentGrid, lonLat, values, declinationDeg));
    });
    canvas.addEventListener("pointerleave", hideHoverTooltip);

    // Right-click on the flat (rectangular) map accepts the clicked point
    // as the Local view's new center, instead of popping up the browser's
    // native context menu - the same shortcut as the globe's own
    // contextmenu handler below, just using this view's direct pixel-to-
    // grid-index lookup (flatCanvasColRow, shared with the pointermove
    // handler just above) rather than the globe's inverse projection,
    // since #plot is a 1:1 pixel grid and the globe isn't.
    canvas.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        if (!currentGrid) return;

        var hit = flatCanvasColRow(canvas, currentGrid, e.clientX, e.clientY);
        if (!hit) return; // clicked the letterboxed margin, not the drawn content

        var row = flatRowIsFlipped(currentGrid) ? (currentGrid.Ny - 1 - hit.destRow) : hit.destRow;
        var lonLat = currentGrid.getLonLat(hit.col, row);
        var values = sampleFlatValues(currentGrid, hit.col, row);
        var anyValid = values.some(function (v) {
            return v !== null;
        });
        if (!anyValid) return; // clicked a missing/masked point

        localLatInput.value = lonLat[1].toFixed(4);
        localLonInput.value = lonLat[0].toFixed(4);
        renderLocal();
    });

    // Draws a black contour line on #plotContour (an otherwise-empty
    // overlay sitting right on top of #plot - see its own CSS comment)
    // tracing every point where the flat view crosses valueThreshold -
    // a PHYSICAL value, in the field's own real units - via marching
    // squares (the shared traceContourCell) over each 2x2 cell of
    // native grid points. Pass null to just clear any previous line
    // (mouse left the colorbar, or nothing's loaded yet); also doubles
    // as the one place this canvas's own backing resolution gets kept
    // in sync with its CSS size, so it's safe to call after a resize
    // even with threshold null.
    //
    // Traces each of currentGrid.DataValues' own members separately,
    // directly against their own raw values - NOT currentRatios, the
    // single blended-and-averaged field renderGridToCanvas colors every
    // pixel with - rather than re-deriving a separate physical-value
    // grid. For an ordinary single-member domain that's one line, drawn
    // solid (85% opacity): exactly the one honest isoline the fill
    // underneath implies. For a genuine ensemble (GEPS/REPS) it's one
    // fainter (20%-opacity) line per member instead - a "spaghetti
    // plot": wherever members agree, their lines sit on top of each
    // other and the overlapping 20%-opacity strokes compound into a
    // visibly darker, more solid-looking line (each member gets its own
    // beginPath()/stroke() call specifically so that compounding
    // happens - a single shared path's self-overlaps would not double
    // up this way); wherever they disagree, the lines fan out and read
    // as lighter and more spread apart. That is a literally true picture
    // of ensemble agreement at this one physical value, unlike
    // thresholding the already-blended ratio field itself, which - since
    // computeRatios normalizes each member by its OWN min/max before
    // averaging - answers a vaguer question ("where do members agree on
    // their own relative extremity", not "where do they agree on this
    // value").
    //
    // Corner/edge geometry mirrors flatCanvasColRow's own screen<->grid
    // mapping (object-fit: contain's centered, uniform-scale placement),
    // just running it forwards (grid index -> screen position) instead
    // of backwards - see that function's own comment for why a naive
    // per-axis scale would be wrong here for the same reason. A grid
    // point (col, srcRow) is treated as sitting at its own pixel's
    // center, exactly as renderGridToCanvas draws it: screenPos() is an
    // affine map, so interpolating its two corners' already-transformed
    // screen positions (rather than interpolating in grid space and
    // transforming the result) gives the identical answer with less
    // work.
    function drawFlatContour (valueThreshold) {
        var ctx = plotContourCanvas.getContext("2d");
        var rect = plotContourCanvas.getBoundingClientRect();
        var dpr = window.devicePixelRatio || 1;
        var w = Math.max(1, Math.round(rect.width * dpr));
        var h = Math.max(1, Math.round(rect.height * dpr));
        if (plotContourCanvas.width !== w || plotContourCanvas.height !== h) {
            plotContourCanvas.width = w;
            plotContourCanvas.height = h;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, rect.width, rect.height);

        if (valueThreshold === null || !currentGrid) return;

        var nx = currentGrid.Nx;
        var ny = currentGrid.Ny;
        var flipRows = flatRowIsFlipped(currentGrid);
        var scale = Math.min(rect.width / nx, rect.height / ny);
        var offsetX = (rect.width - nx * scale) / 2;
        var offsetY = (rect.height - ny * scale) / 2;
        var nMembers = currentGrid.DataValues.length;
        var alpha = nMembers > 1 ? 0.2 : 0.85;

        function screenPos (col, srcRow) {
            var destRow = flipRows ? (ny - 1 - srcRow) : srcRow;
            return [offsetX + (col + 0.5) * scale, offsetY + (destRow + 0.5) * scale];
        }

        ctx.lineWidth = Math.max(1, Math.min(rect.width, rect.height) / 400);

        for (var m = 0; m < nMembers; m++) {
            var values = currentGrid.DataValues[m];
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

    // The single physical value (the field's own real units) a hovered
    // colorbar ratio (0..1) corresponds to, via currentDisplayRange -
    // shared by colorbarHoverBlocks (the tooltip text) and every
    // drawXContour call site (the threshold those functions actually
    // trace against), so the number shown and the line drawn can never
    // disagree about what ratio means what value.
    function ratioToValue (ratio) {
        return currentDisplayRange.min + ratio * (currentDisplayRange.max - currentDisplayRange.min);
    }

    // Just the variable's own name (no level - unlike hoverLines' point
    // tooltip, this isn't naming a specific place/level on the grid, so
    // the shorter "Temperature (K)" reads better than repeating
    // "@ Specified Height Level Above Ground" on every single hover),
    // followed by the single physical value this ratio converts to.
    function colorbarHoverBlocks (ratio) {
        var blocks = [];
        var variable = describeVariable(currentGrid);
        if (variable) blocks.push({ type: "text", text: variable });
        blocks.push({ type: "text", text: formatHoverValue(ratioToValue(ratio), describeUnit(currentGrid)) });
        return blocks;
    }

    // Hovering the main colorbar traces the exact value under the cursor
    // back onto BOTH the flat view (drawFlatContour, above) and the
    // globe (drawGlobeContour) - they share this one colorbar, so one
    // hover drives both overlays at once - and shows that same value as
    // a regular hover tooltip (showHoverTooltip, shared with #plot's and
    // the globe's own hover handling). ratio is just the fraction of the
    // way across the bar's own width, since renderColorbar draws
    // colorscale()'s full 0..1 gradient edge to edge with no margin.
    colorbarCanvas.addEventListener("pointermove", function (e) {
        var rect = colorbarCanvas.getBoundingClientRect();
        var ratio = (e.clientX - rect.left) / rect.width;
        currentContourRatio = Math.max(0, Math.min(1, ratio));

        if (currentGrid && currentDisplayRange) {
            var value = ratioToValue(currentContourRatio);
            drawFlatContour(value);
            drawGlobeContour(globeContourCanvas, currentGrid, pitch, roll, yaw, value);
            showHoverTooltip(e.clientX, e.clientY, colorbarHoverBlocks(currentContourRatio));
        } else {
            drawFlatContour(null);
            drawGlobeContour(globeContourCanvas, currentGrid, pitch, roll, yaw, null);
            hideHoverTooltip();
        }
    });
    colorbarCanvas.addEventListener("pointerleave", function () {
        currentContourRatio = null;
        drawFlatContour(null);
        drawGlobeContour(globeContourCanvas, currentGrid, pitch, roll, yaw, null);
        hideHoverTooltip();
    });

    // Same idea as the main colorbar's own pointermove/pointerleave pair
    // just above, for one of the local view's two panels - getRange/
    // setBarRatio parameterize over which panel (Fit or Windowed) so
    // this only has to be written once. A local colorbar's own
    // 0..1 bar-fraction isn't directly a ratio into currentRatios the
    // way the main colorbar's is: it first has to be re-expanded through
    // that panel's own CURRENT {ratioMin, ratioMax} window (exactly what
    // redrawLocalContour already does for the contour line) before
    // colorbarHoverBlocks - which expects a ratio in that same "global"
    // 0..1 space the main colorbar and currentDisplayRange both use -
    // can turn it into a physical value for the tooltip.
    function wireLocalColorbarHover (colorbarCanvasEl, contourCanvasEl, getRange, setBarRatio) {
        colorbarCanvasEl.addEventListener("pointermove", function (e) {
            if (!currentGrid) return;
            var lat = parseFloat(localLatInput.value);
            var lon = parseFloat(localLonInput.value);
            var radiusKm = parseFloat(localRadiusInput.value);
            if (isNaN(lat) || isNaN(lon)) return;
            if (isNaN(radiusKm) || radiusKm < 0.1) radiusKm = 0.1;

            var rect = colorbarCanvasEl.getBoundingClientRect();
            var barRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            setBarRatio(barRatio);

            var range = getRange();
            redrawLocalContour(contourCanvasEl, range, barRatio, lat, lon, radiusKm);

            if (range && currentDisplayRange) {
                var actualRatio = range.ratioMin + barRatio * (range.ratioMax - range.ratioMin);
                showHoverTooltip(e.clientX, e.clientY, colorbarHoverBlocks(actualRatio));
            } else {
                hideHoverTooltip();
            }
        });
        colorbarCanvasEl.addEventListener("pointerleave", function () {
            setBarRatio(null);
            var lat = parseFloat(localLatInput.value);
            var lon = parseFloat(localLonInput.value);
            var radiusKm = parseFloat(localRadiusInput.value);
            if (!isNaN(lat) && !isNaN(lon)) {
                if (isNaN(radiusKm) || radiusKm < 0.1) radiusKm = 0.1;
                drawLocalContour(contourCanvasEl, null, lat, lon, radiusKm, null);
            }
            hideHoverTooltip();
        });
    }
    wireLocalColorbarHover(localFitColorbar, localFitContourCanvas,
        function () {
            return currentLocalFitRange;
        },
        function (r) {
            currentLocalFitContourRatio = r;
        });
    wireLocalColorbarHover(localWindowColorbar, localWindowContourCanvas,
        function () {
            return currentLocalWindowRange;
        },
        function (r) {
            currentLocalWindowContourRatio = r;
        });

    // The globe is a continuous projection rather than a 1:1 pixel grid,
    // so recovering a grid value takes the actual inverse projection
    // (unprojectFromScreen) rather than a direct index lookup - see that
    // function's own comment. cx/cy/radius here are recomputed exactly
    // as renderGridToGlobeCanvas computes them from the same
    // canvas.width, so this always matches whatever was last drawn.
    // Shown only while not dragging - a continuously-updating readout
    // while also spinning the globe would be more distracting than
    // useful, and the exact same screen position means something
    // different (a new lon/lat) on every frame of a drag anyway.
    globeCanvas.addEventListener("pointermove", function (e) {
        if (dragging || !currentGrid) return;

        var rect = globeCanvas.getBoundingClientRect();
        var scale = globeCanvas.width / rect.width;
        var screenX = (e.clientX - rect.left) * scale;
        var screenY = (e.clientY - rect.top) * scale;

        var size = globeCanvas.width;
        var cx = size / 2;
        var cy = size / 2;
        var margin = Math.max(2, Math.round(size / 300));
        var radius = size / 2 - margin;

        var midLonLat = currentGrid.getLonLat(Math.floor((currentGrid.Nx - 1) / 2), Math.floor((currentGrid.Ny - 1) / 2));
        var lon0 = midLonLat[0] * Math.PI / 180 + yaw;
        var lat0 = midLonLat[1] * Math.PI / 180;

        var lonLat = unprojectFromScreen(
            screenX, screenY, lon0, Math.sin(lat0), Math.cos(lat0),
            Math.cos(roll), Math.sin(roll), Math.cos(pitch), Math.sin(pitch),
            radius, cx, cy
        );
        if (lonLat === null) {
            hideHoverTooltip(); // off the sphere entirely (space)
            return;
        }

        var values = sampleGlobeValues(currentGrid, lonLat[0], lonLat[1]);
        var anyValid = values.some(function (v) {
            return v !== null;
        });
        if (!anyValid) {
            hideHoverTooltip(); // on the sphere, but outside this grid's own coverage
            return;
        }

        var declinationDeg;
        if (isCircularDirectionVariable(currentGrid)) {
            declinationDeg = globeTrueNorthScreenAngleDeg(
                lonLat[0], lonLat[1], lon0, Math.sin(lat0), Math.cos(lat0),
                Math.cos(roll), Math.sin(roll), Math.cos(pitch), Math.sin(pitch),
                radius, cx, cy
            );
        }

        showHoverTooltip(e.clientX, e.clientY, hoverLines(currentGrid, lonLat, values, declinationDeg));
    });
    globeCanvas.addEventListener("pointerleave", hideHoverTooltip);

    // Right-click on the globe accepts the clicked point as the Local
    // view's new center, instead of popping up the browser's native
    // context menu - a quicker way to jump the local viewport to
    // somewhere of interest than typing lat/lon into the inputs by hand.
    // Shares its screen-to-lon/lat inversion with the hover handler just
    // above (same unprojectFromScreen call, same sphere/coverage checks):
    // a point that can't be hovered (off the sphere, or on the sphere but
    // outside this grid's coverage) isn't a valid center either, so the
    // click is simply ignored rather than moving the local view somewhere
    // with nothing to show.
    globeCanvas.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        if (!currentGrid) return;

        var rect = globeCanvas.getBoundingClientRect();
        var scale = globeCanvas.width / rect.width;
        var screenX = (e.clientX - rect.left) * scale;
        var screenY = (e.clientY - rect.top) * scale;

        var size = globeCanvas.width;
        var cx = size / 2;
        var cy = size / 2;
        var margin = Math.max(2, Math.round(size / 300));
        var radius = size / 2 - margin;

        var midLonLat = currentGrid.getLonLat(Math.floor((currentGrid.Nx - 1) / 2), Math.floor((currentGrid.Ny - 1) / 2));
        var lon0 = midLonLat[0] * Math.PI / 180 + yaw;
        var lat0 = midLonLat[1] * Math.PI / 180;

        var lonLat = unprojectFromScreen(
            screenX, screenY, lon0, Math.sin(lat0), Math.cos(lat0),
            Math.cos(roll), Math.sin(roll), Math.cos(pitch), Math.sin(pitch),
            radius, cx, cy
        );
        if (lonLat === null) return; // clicked off the sphere entirely (space)

        var values = sampleGlobeValues(currentGrid, lonLat[0], lonLat[1]);
        var anyValid = values.some(function (v) {
            return v !== null;
        });
        if (!anyValid) return; // on the sphere, but outside this grid's own coverage

        localLatInput.value = lonLat[1].toFixed(4);
        localLonInput.value = lonLat[0].toFixed(4);
        renderLocal();
    });

    // The local view's own inverse projection - screen position back to
    // lon/lat - mirrors renderGridToLocalCanvas's forward one exactly
    // (same center/scale, solved backward), rather than calling
    // grid.getIxIy: that would answer "which native grid cell is this
    // geographic point in", a question about the DATA's own coordinate
    // system, whereas what's needed here is "what geographic point is
    // under the cursor on THIS rendered picture" - a question about the
    // view, answered by this view's own projection alone, independent
    // of whatever grid happens to be loaded. grid.getValue (below) is
    // what actually reads the data at that point, the same bilinear/
    // nearest/circular lookup sampleGlobeValues above uses, for the same
    // reasons given on its own comment - a hovered screen pixel only
    // rarely lands exactly on a native grid vertex here either.
    //
    // No declinationDeg is passed to hoverLines for a direction field
    // here, unlike the flat and globe views: this view is built to be
    // north-up by construction (see renderGridToLocalCanvas's own
    // comment), so "screen up" already *is* true north at every point in
    // it, not just approximately near its center - directionArrowRotationDeg's
    // own `declinationDeg || 0` default is exactly the correction this
    // view needs (none).
    // Shared by both of the view's panels (see renderLocal) - the
    // inverse projection and the sampled value are identical either way,
    // since both panels always show the same place/radius and differ
    // only in color, not geometry. canvasEl is whichever of
    // localFitCanvas/localWindowCanvas the event actually fired on.
    function handleLocalPointerMove (canvasEl, e) {
        if (!currentGrid) return;

        var lat = parseFloat(localLatInput.value);
        var lon = parseFloat(localLonInput.value);
        var radiusKm = parseFloat(localRadiusInput.value);
        if (isNaN(lat) || isNaN(lon)) return;
        if (isNaN(radiusKm) || radiusKm < 0.1) radiusKm = 0.1;

        var rect = canvasEl.getBoundingClientRect();
        var scalePx = canvasEl.width / rect.width;
        var sx = (e.clientX - rect.left) * scalePx;
        var sy = (e.clientY - rect.top) * scalePx;

        var size = canvasEl.width;
        var cx = size / 2;
        var cy = size / 2;
        var scale = size / (2 * radiusKm);
        var cosLat = Math.cos(lat * Math.PI / 180);
        var kmPerDegLon = 111.32 * Math.max(0.01, cosLat);

        var eastKm = (sx - cx) / scale;
        var northKm = (cy - sy) / scale;
        var lonDeg = lon + eastKm / kmPerDegLon;
        var latDeg = lat + northKm / 111.32;

        var values = sampleGlobeValues(currentGrid, lonDeg, latDeg);
        var anyValid = values.some(function (v) {
            return v !== null;
        });
        if (!anyValid) {
            hideHoverTooltip(); // in the view's own window, but outside this grid's own coverage
            return;
        }

        showHoverTooltip(e.clientX, e.clientY, hoverLines(currentGrid, [lonDeg, latDeg], values));
    }
    [localFitCanvas, localWindowCanvas].forEach(function (canvasEl) {
        canvasEl.addEventListener("pointermove", function (e) {
            handleLocalPointerMove(canvasEl, e);
        });
        canvasEl.addEventListener("pointerleave", hideHoverTooltip);
    });

    // #plot is scaled down (never up) to fit entirely within its square
    // frame and centered there by CSS (see demo/index.html's own
    // comments on .plot-frame and #plot) - the full extent is always
    // visible, so unlike the globe there's nothing here to drag or pan.

    // Redraws the globe whenever its own frame's size changes - a
    // window resize, or the page reflowing for any other reason - not
    // just once at load. No longer needs to watch #plot at all, since
    // the two frames are sized purely by (the same) CSS now.
    if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(renderGlobe).observe(globeFrame);
        new ResizeObserver(renderLocal).observe(localFitFrame);
        new ResizeObserver(renderLocal).observe(localWindowFrame);
        // #plot itself needs no JS on resize (plain CSS scaling of a
        // fixed raster), but #plotContour's backing store has to track
        // its own CSS size, and only drawFlatContour knows how to do
        // that - redraw at whatever ratio (if any) is currently hovered,
        // same idea as the three observers just above.
        new ResizeObserver(function () {
            drawFlatContour(currentContourRatio === null ? null : ratioToValue(currentContourRatio));
        }).observe(canvas.parentElement);
    } else {
        window.addEventListener("resize", renderGlobe);
        window.addEventListener("resize", renderLocal);
    }

    // Re-centers/re-sizes the local view the moment any of its own three
    // inputs change, without touching the sample selector, the currently
    // decoded grid, or the globe's own camera - "input" (not "change")
    // so a spinner click or an arrow-key nudge updates live rather than
    // only once the field loses focus.
    localLatInput.addEventListener("input", renderLocal);
    localLonInput.addEventListener("input", renderLocal);
    localRadiusInput.addEventListener("input", renderLocal);

    function showError (message) {
        errorBox.textContent = message;
        errorBox.hidden = !message;
    }

    // grid.meta.ParameterNumberByProductDisciplineAndParameterCategory
    // (set by grib2class/info.js's own lookup tables, keyed off Section
    // 4's parameter category+number - the same two bytes
    // countGribMessages reads, see its own comment) is a human-readable
    // "Name(unit)" string, e.g. "Temperature(K)" - this just splits that
    // back into its two parts for display. A WMO table entry
    // occasionally carries a trailing asterisk on the name itself (a
    // footnote marker in the official table, not part of the unit) or a
    // non-physical "unit" such as "Code table 4.222" for a categorical
    // field - both are shown verbatim here, exactly as grib2class's own
    // tables describe them, rather than reinterpreted. grid.meta is
    // only populated this way for a recognized Meteorological-discipline
    // category AND a parameter number grib2class.js's own lookup table
    // for that category recognizes; for anything else (e.g. a center's
    // local-use parameter number, like Discipline 0/Category 1/Number
    // 251 on CanSIPS's probability-of-near-normal products, which isn't
    // in the public WMO moisture table) that lookup falls back to just
    // the bare numeric code (grib2class.js's own info.js: `nf0(key)`),
    // a number rather than a "Name(unit)" string - so this can't assume
    // nameAndUnit is always a string, even once the `!nameAndUnit`
    // check below has passed. grid.ParameterNameAndUnit is the same
    // kind of fallback, used only when grid.meta isn't populated at
    // all (non-Meteorological discipline). Failing all of that, this
    // returns null so the caller can just omit the line rather than
    // show "undefined".
    function describeVariable (grid) {
        var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
        if (!nameAndUnit) return null;
        if (typeof nameAndUnit !== "string") return "Parameter " + nameAndUnit + " (unrecognized/local-use code)";

        var match = nameAndUnit.match(/^(.*?)\s*\(([^()]*)\)$/);
        return match ? (match[1] + " (" + match[2] + ")") : nameAndUnit;
    }

    // grid.meta.TypeOfFirstFixedSurface (set the same way as
    // describeVariable's own field, same lookup-table mechanism) names
    // the KIND of level this field is on, e.g. "Specified Height Level
    // Above Ground" or "Isobaric Surface" - grib2class.js only reads
    // Section 4's level-TYPE byte, not the scale/value bytes right after
    // it (the actual height or pressure number, e.g. "2m" vs "10m"), so
    // two domains both at "Specified Height Level Above Ground" can't be
    // told apart any further than that here.
    function describeLevel (grid) {
        return (grid.meta && grid.meta.TypeOfFirstFixedSurface) || null;
    }

    function pad2 (n) {
        return (n < 10 ? "0" : "") + n;
    }

    // grid.Year/Month/Day/Hour (Section 1) are the model's own reference
    // ("run") time - plain numbers on the instance, not looked up
    // through info.js since there's no code table involved.
    function formatRunTime (grid) {
        if (grid.Year === null) return null;
        return grid.Year + "-" + pad2(grid.Month) + "-" + pad2(grid.Day) + " " + pad2(grid.Hour) + "Z";
    }

    // grib2class.js works out IndicatorOfUnitOfTimeRange's own human-
    // readable text only to log it (see its own switch statement, right
    // before it reads ForecastTimeInDefinedUnits) - never stored back
    // onto the instance or into meta, so there's nothing to read here.
    // This is the same lookup, kept as its own small table so the demo
    // can show a forecast lead time too without reaching into the
    // library's internals to get at it.
    var FORECAST_TIME_UNITS = {
        0: "Minute", 1: "Hour", 2: "Day", 3: "Month", 4: "Year",
        5: "Decade (10 years)", 6: "Normal (30 years)", 7: "Century (100 years)",
        10: "3 hours", 11: "6 hours", 12: "12 hours", 13: "Second"
    };

    function formatForecastTime (grid) {
        if (grid.ForecastTimeInDefinedUnits === null) return null;
        var unit = FORECAST_TIME_UNITS[grid.IndicatorOfUnitOfTimeRange];
        return "+" + grid.ForecastTimeInDefinedUnits + (unit ? " " + unit : " (unit code " + grid.IndicatorOfUnitOfTimeRange + ")");
    }

    // grid.meta.TypeOfData (Section 1, octet 21 - see grib2class.js's
    // own Section 1 parse) is "Analysis products", "Forecast products",
    // "Perturbed forecast products" for an ensemble member, and so on -
    // directly answers "is this a forecast or an analysis".
    function describeType (grid) {
        return (grid.meta && grid.meta.TypeOfData) || null;
    }

    // run time (Section 1's own reference time) plus the forecast lead
    // time is the "valid" time - the actual moment this field describes
    // (for an analysis, ForecastTimeInDefinedUnits is normally 0, so
    // valid time just equals run time). grid.ForecastConvertedTime
    // (grib2class.js's own field, computed right alongside
    // ForecastTimeInDefinedUnits) is the lead time already converted to
    // hours - exact for a plain hour/day/minute/second unit, only
    // approximate for a Month/Year/Decade/Normal/Century one (none of
    // those have a fixed length; grib2class.js's own conversion uses an
    // average, e.g. 30.5 days/month) - reusing that rather than
    // recomputing a separate, possibly-inconsistent calendar estimate.
    function formatValidTime (grid) {
        if (grid.Year === null || grid.ForecastConvertedTime === null) return null;
        var runMs = Date.UTC(grid.Year, grid.Month - 1, grid.Day, grid.Hour, grid.Minute || 0, grid.Second || 0);
        var valid = new Date(runMs + grid.ForecastConvertedTime * 3600 * 1000);
        return valid.getUTCFullYear() + "-" + pad2(valid.getUTCMonth() + 1) + "-" + pad2(valid.getUTCDate()) + " " + pad2(valid.getUTCHours()) + "Z";
    }

    // Same "Name(unit)" string describeVariable reads, just keeping the
    // unit half alone - for appending to a hovered value (e.g. "276.3
    // K") rather than the variable's own name, which is shown once for
    // the whole domain already (see decodeAndRender's info.textContent).
    // Same not-always-a-string caveat as describeVariable above applies
    // here too - an unrecognized/local-use parameter number has no unit
    // to extract, so this just returns null rather than crashing on it.
    function describeUnit (grid) {
        var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
        if (!nameAndUnit || typeof nameAndUnit !== "string") return null;

        var match = nameAndUnit.match(/\(([^()]*)\)$/);
        return match ? match[1] : null;
    }

    // A categorical field's own code numbers aren't a physical quantity -
    // they're an arbitrary index into some GRIB2 code table (e.g.
    // Categorical Rain/Freezing Rain/Ice Pellets/Snow, info.js's own
    // Code table 4.222: 1/2/3/4 with no ordering or magnitude between
    // them). Averaging two of those between grid points the way
    // sampleGlobeValues' bilinear interpolation does for every other
    // (physical) field would produce something like 2.5 sitting "between"
    // Freezing Rain and Ice Pellets - a value the table doesn't define
    // and that doesn't mean "a bit of both". info.js's own unit string
    // already marks this for us: a physical field's own unit is something
    // like "K" or "Pa", but every code-table field's own unit describeUnit
    // extracts reads "Code table 4.219"/"Code table 4.222" - see info.js's
    // own entries for exactly this phrasing - rather than a physical
    // unit, so checking for that one substring covers every one of them
    // (present or future) without needing a hardcoded parameter-number
    // list of our own.
    function isCategoricalVariable (grid) {
        var unit = describeUnit(grid);
        return !!unit && unit.indexOf("Code table") === 0;
    }

    // Wind/wave/current direction etc: name says "direction" and unit is
    // a plain degree unit (not e.g. "degree per day" or a coordinate's
    // "(deg)") - needs circular-mean interpolation, not plain bilinear.
    function isCircularDirectionVariable (grid) {
        var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
        if (!nameAndUnit || typeof nameAndUnit !== "string") return false;
        var match = nameAndUnit.match(/^(.*?)\s*\(([^()]*)\)$/);
        if (!match) return false;
        var name = match[1].toLowerCase();
        var unit = match[2].trim().toLowerCase();
        if (name.indexOf("direction") === -1) return false;
        return unit === "true" || unit === "deg" || unit === "degree" || unit === "degree true" || unit === "°";
    }

    // The flat view is drawn one canvas pixel per native grid point (see
    // renderGridToCanvas), so a hovered pixel's value is a direct index,
    // not an interpolation. Unlike the single averaged value this used
    // to return, this keeps every member's own value (null for one
    // that's NaN at this exact point, e.g. right at a land/sea bitmap
    // boundary) - an ensemble (GEPS, REPS, ...) is 21 genuinely
    // different forecasts, not one number, and formatMemberValues below
    // is what decides how to display that.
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
    // (grib2class.js's own coordinate lookup, see README.md's
    // "Coordinate lookups" section) bilinearly interpolates the 4
    // surrounding vertices by default, which reads better under the
    // mouse than snapping to "nearest" would for an ordinary physical
    // field. Two exceptions: a categorical field (isCategoricalVariable)
    // has no "in-between" code number, so this uses { method: "nearest" }
    // instead; a circular/angular field (isCircularDirectionVariable,
    // e.g. wind direction) wraps at 0/360, so this uses
    // { method: "circular" } instead. Per-member, same reason as
    // sampleFlatValues above.
    function sampleGlobeValues (grid, lonDeg, latDeg) {
        var method = isCategoricalVariable(grid) ? "nearest" : (isCircularDirectionVariable(grid) ? "circular" : "bilinear");
        var values = [];
        for (var m = 0; m < grid.DataValues.length; m++) {
            var v = grid.getValue(lonDeg, latDeg, { member: m, method: method });
            values.push((v === undefined || isNaN(v)) ? null : v);
        }
        return values;
    }

    // Great-circle initial bearing from (lon1,lat1) to (lon2,lat2), in
    // degrees true (0 = north, clockwise) - the standard formula, used
    // below to work out what a screen direction actually points at in
    // real-world compass terms.
    function greatCircleBearingDeg (lon1, lat1, lon2, lat2) {
        var phi1 = lat1 * Math.PI / 180;
        var phi2 = lat2 * Math.PI / 180;
        var dLon = (lon2 - lon1) * Math.PI / 180;
        var y = Math.sin(dLon) * Math.cos(phi2);
        var x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
        return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    }

    // Angle (degrees) of screen vector (dx, dy) - pixels, Y growing
    // downward, same as clientX/clientY - using "0 = up (-Y), clockwise
    // positive" convention, i.e. exactly what buildArrowSpan's rotate()
    // transform expects for a glyph that points up at rotate(0deg).
    function screenAngleDeg (dx, dy) {
        return (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
    }

    // What true compass bearing "screen up" actually represents at this
    // exact flat-view pixel (col, row) - needed because a projected
    // grid's own row axis (the direction renderGridToCanvas/
    // flatRowIsFlipped draws "up" in) isn't aligned with true north
    // except by coincidence: a Rotated Lat/Lon grid like HRDPS's own
    // (TypeOfProjection 1) can be tens of degrees off from true north
    // away from its rotated "equator", and Polar Stereographic/Lambert
    // Conformal/Mercator all have their own, differently-shaped
    // distortion. Approximated as the real-world bearing of one native
    // grid row step in the "up" direction (flatRowIsFlipped's own
    // step), which is an excellent local tangent approximation given
    // how fine actual grid spacing is - falls back to the backward
    // difference at the one row where the forward step would run off
    // the grid's own edge (still the same local "up" direction, just
    // read from the other side of this same point).
    function flatScreenUpBearingDeg (grid, col, row) {
        var step = flatRowIsFlipped(grid) ? 1 : -1;
        var row2 = row + step;
        if (row2 < 0 || row2 >= grid.Ny) {
            var rowPrev = row - step;
            var pPrev = grid.getLonLat(col, rowPrev);
            var pHere = grid.getLonLat(col, row);
            return greatCircleBearingDeg(pPrev[0], pPrev[1], pHere[0], pHere[1]);
        }
        var p0 = grid.getLonLat(col, row);
        var p1 = grid.getLonLat(col, row2);
        return greatCircleBearingDeg(p0[0], p0[1], p1[0], p1[1]);
    }

    // What screen-space angle represents "pointing toward true north" at
    // this exact hovered point on the globe, under whatever pitch/roll/
    // yaw the view is currently at - projectToScreen already carries the
    // full camera transform, so this just projects the hovered point and
    // a point a hair further north, and reads the on-screen angle
    // between them (same screenAngleDeg convention as the flat view's
    // declination above). EPS_LAT is small enough to be a good local
    // tangent approximation (only the local direction matters, not an
    // exact great-circle) yet far enough from latDeg to avoid float
    // noise. Falls back to stepping south (and flipping 180 degrees)
    // if the northward step lands just past the visible limb - the
    // hovered point itself is always visible here (the caller only
    // reaches this after unprojectFromScreen already found it), so at
    // least one of the two directions is too, except exactly at a pole.
    function globeTrueNorthScreenAngleDeg (lonDeg, latDeg, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy) {
        var EPS_LAT = 0.05;
        var p0 = projectToScreen(lonDeg, latDeg, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
        if (!p0) return null;

        var north = projectToScreen(lonDeg, Math.min(89.9, latDeg + EPS_LAT), lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
        if (north) return screenAngleDeg(north[0] - p0[0], north[1] - p0[1]);

        var south = projectToScreen(lonDeg, Math.max(-89.9, latDeg - EPS_LAT), lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
        if (south) return (screenAngleDeg(south[0] - p0[0], south[1] - p0[1]) + 180) % 360;

        return null; // shouldn't happen in practice - both neighbors hidden
    }

    // value is already a plain number; 3 significant-ish decimal places
    // reads fine for both small percentages and large Pascal values
    // alike without this needing to know the variable's own typical
    // magnitude.
    function roundForDisplay (value) {
        return (Math.round(value * 1000) / 1000).toString();
    }

    // value is a plain number (or null - "no data" - handled by the
    // caller before this is reached).
    function formatHoverValue (value, unit) {
        var text = roundForDisplay(value);
        return unit ? text + " " + unit : text;
    }

    // A direction value is "the direction FROM which it's blowing/
    // flowing" (GRIB2 convention) - the arrow should point where it's
    // headed, i.e. the opposite way, so +180. declinationDeg (from
    // flatScreenUpBearingDeg/globeTrueNorthScreenAngleDeg, passed down
    // from hoverLines) is the true bearing "screen up" actually
    // represents at this hovered point - without it (0 for a plain
    // unrotated Lat/Lon grid dead center) the rotation below would
    // silently assume screen-up is always true north, which isn't so
    // for a Rotated Lat/Lon, Polar Stereographic or Lambert Conformal
    // grid, or for a tilted/panned globe - see those two functions' own
    // comments. Subtracting it re-expresses the true compass bearing as
    // a rotation relative to whatever "up" actually is on screen here.
    // The extra +360 before the final %360 keeps the result positive
    // regardless of how negative value+180-declinationDeg gets.
    function directionArrowRotationDeg (value, declinationDeg) {
        return ((value + 180 - (declinationDeg || 0)) % 360 + 360) % 360;
    }

    // values is one entry per ensemble member (null where that member is
    // missing/masked at this exact point) - see sampleFlatValues/
    // sampleGlobeValues above. A single-member domain (GDPS, GFS, ...)
    // shows just like before: one value, no member labels, since there's
    // only ever one to show. An ensemble (GEPS, REPS, ...) instead shows
    // computeNormals' 9 representative values (normal.js) as a 3x3
    // table, then every raw member value as a 3-column table below it.
    //
    // isDirection (isCircularDirectionVariable(grid), passed down from
    // hoverLines) adds a little rotated-arrow glyph next to the single
    // value and next to every raw per-member value below - real
    // readings, always meaningful to point an arrow at. The 3x3 normals
    // table deliberately never gets one: computeNormals (normal.js) does
    // plain linear min/max/percentile/average math, which isn't circular-
    // aware - an "average" of members at 350 and 10 degrees comes out
    // 180, backwards for a direction. Fixing that is a separate, bigger
    // change; until then those 9 cells stay numbers-only even for a
    // direction field.
    //
    // Builds the hover tooltip's content as a list of "blocks" -
    // {type:"text", text} for an ordinary line, {type:"table", ...} for
    // the two ensemble tables below - rather than plain lines of text,
    // so showHoverTooltip can render the tables as real <table>
    // elements (see its own comment for why: a 3x3/3-column grid reads
    // far better as actual table cells than as space-padded text).
    function formatMemberValues (values, unit, isDirection, declinationDeg) {
        if (values.length <= 1) {
            var only = values.length === 1 ? values[0] : null;
            if (only === null) return [{ type: "text", text: "no data" }];
            var block = { type: "text", text: formatHoverValue(only, unit) };
            if (isDirection) block.arrowDeg = directionArrowRotationDeg(only, declinationDeg);
            return [block];
        }

        var normals = computeNormals(values);
        if (normals === null) return [{ type: "text", text: "no data (" + values.length + " members)" }];

        var blocks = [{ type: "text", text: values.length + " members" + (unit ? " (" + unit + ")" : "") + ":" }];

        // The 9 normals as a 3x3 table, one cell per STAT_N_Title entry,
        // in the same row grouping normal.pde's own comment uses:
        // [MidLow, Middle, MidHigh] / [M25, M50, M75] / [Min, Ave, Max].
        // No arrowDeg here - see this function's own doc comment above.
        blocks.push({
            type: "table",
            className: "hover-normals",
            rows: [
                [
                    { label: "Leaning Low", value: roundForDisplay(normals.midLow) },
                    { label: "Well-tempered", value: roundForDisplay(normals.middle) },
                    { label: "Leaning High", value: roundForDisplay(normals.midHigh) }
                ],
                [
                    { label: "25th Percentile", value: roundForDisplay(normals.m25) },
                    { label: "50th P.(Median)", value: roundForDisplay(normals.m50) },
                    { label: "75th Percentile", value: roundForDisplay(normals.m75) }
                ],
                [
                    { label: "Minimum", value: roundForDisplay(normals.min) },
                    { label: "Average", value: roundForDisplay(normals.ave) },
                    { label: "Maximum", value: roundForDisplay(normals.max) }
                ]
            ]
        });

        // The raw per-member values as a 3-column table (so 21 members,
        // GEPS/REPS, comes out 3 columns x 7 rows), filled left-to-right
        // top-to-bottom, same reading order the old 4-per-line text used.
        // Each cell is {text, suffix, arrowDeg} rather than one
        // concatenated string whenever isDirection, so showHoverTooltip
        // can insert the arrow glyph between the number and the trailing
        // comma instead of after it.
        var perRow = 3;
        var memberRows = [];
        for (var start = 0; start < values.length; start += perRow) {
            var row = [];
            for (var j = start; j < Math.min(start + perRow, values.length); j++) {
                var v = values[j];
                var suffix = j < values.length - 1 ? "," : "";
                if (isDirection && v !== null) {
                    row.push({ text: "m" + j + ": " + roundForDisplay(v), suffix: suffix, arrowDeg: directionArrowRotationDeg(v, declinationDeg) });
                } else {
                    row.push("m" + j + ": " + (v === null ? "-" : roundForDisplay(v)) + suffix);
                }
            }
            memberRows.push(row);
        }
        blocks.push({ type: "table", className: "hover-members", rows: memberRows });

        return blocks;
    }

    // Shared by both canvases' pointermove handlers: the variable name
    // and level identify *what* is being hovered (same for every pixel,
    // so shown first), then the lon/lat and per-member value(s) say
    // *where* and *what value(s)* at the cursor. describeVariable/
    // describeLevel just read fields info.js already filled in at
    // decode time, so recomputing them on every pointermove costs
    // nothing extra.
    // declinationDeg - the true bearing "screen up" represents at this
    // exact hovered point (see directionArrowRotationDeg's own comment)
    // - is optional: the two callers below only compute and pass it for
    // a direction field (no reason to do that trig for an ordinary
    // physical field it'll never be used for).
    function hoverLines (grid, lonLat, values, declinationDeg) {
        var blocks = [];
        var variable = describeVariable(grid);
        var level = describeLevel(grid);
        if (variable) blocks.push({ type: "text", text: variable + (level ? " @ " + level : "") });
        blocks.push({ type: "text", text: "Longitude " + lonLat[0].toFixed(3) + ", Latitude " + lonLat[1].toFixed(3) });
        Array.prototype.push.apply(blocks, formatMemberValues(values, describeUnit(grid), isCircularDirectionVariable(grid), declinationDeg));
        return blocks;
    }

    function decodeAndRender (bytes, label) {
        showError("");
        try {
            var data = new Uint8Array(bytes);

            // jpeg2000decoder is bundled with grib2class itself and only
            // actually used if the file's Section 5 needs it (see
            // README.md's "Options" table) - harmless to always pass.
            // numMembers is however many GRIB2 messages are actually in
            // this file (see countGribMessages's own comment) - 1 for a
            // deterministic model, 21 for GEPS/REPS - rather than always
            // just 1, which would silently show only an ensemble's first
            // member instead of the real multi-member average
            // computeRatios already does.
            var grid = new grib2class({
                numMembers: countGribMessages(data),
                jpeg2000decoder: grib2class.jpeg2000decoder
            });
            grid.parse(data);

            var ratios = computeRatios(grid);
            renderGridToCanvas(grid, ratios, canvas);
            // A fresh domain's own cells don't line up with whatever
            // ratio the cursor happened to be over on the PREVIOUS
            // domain's colorbar, so any contour line left over from it
            // would be stale/meaningless here - clear it rather than
            // letting it linger until the next colorbar hover. Resetting
            // currentContourRatio itself (not just the visible line)
            // matters too: renderGlobe() (called a little further down,
            // once pitch/roll/yaw are reset for the new domain) redraws
            // #globeContour at whatever currentContourRatio currently
            // holds, so leaving it at a stale non-null value here would
            // have that redraw immediately put a stale line back.
            currentContourRatio = null;
            drawFlatContour(null);

            // The gradient itself (renderColorbar) is grid-independent
            // and was already drawn once at page load - only the end
            // labels need refreshing per file, with this grid's own
            // actual decoded range and unit (see computeDisplayRange's
            // own comment on what that means for an ensemble).
            var displayRange = computeDisplayRange(grid);
            var displayUnit = describeUnit(grid);
            if (displayRange) {
                colorbarMin.textContent = formatHoverValue(displayRange.min, displayUnit);
                colorbarMid.textContent = formatHoverValue((displayRange.min + displayRange.max) / 2, displayUnit);
                colorbarMax.textContent = formatHoverValue(displayRange.max, displayUnit);
            } else {
                colorbarMin.textContent = colorbarMid.textContent = colorbarMax.textContent = "no data";
            }

            currentGrid = grid;
            currentRatios = ratios;
            currentDisplayRange = displayRange;

            // A new domain starts from the same centered, unrotated
            // globe view every time, regardless of how the previous
            // domain's was left - dragging is a per-domain exploration,
            // not a standing camera setting that should carry over.
            pitch = 0;
            roll = 0;
            yaw = 0;
            renderGlobe();
            // Unlike the globe's camera, the local view's own center/
            // radius aren't reset here - they're a place the person
            // picked, not a per-domain exploration state, so switching
            // samples or uploading a new file keeps looking at the same
            // spot (most useful exactly when comparing how several
            // domains cover - or don't cover - that one location).
            renderLocal();

            var variable = describeVariable(grid);
            var level = describeLevel(grid);
            var type = describeType(grid);
            var runTime = formatRunTime(grid);
            var forecastTime = formatForecastTime(grid);
            var validTime = formatValidTime(grid);
            var centre = grid.meta && grid.meta.IdentificationOfCentre;

            var corner0 = grid.getLonLat(0, 0);
            var cornerN = grid.getLonLat(grid.Nx - 1, grid.Ny - 1);
            info.textContent =
                label + "\n" +
                (variable ? variable + "\n" : "") +
                (level ? "level: " + level + "\n" : "") +
                (type ? "type: " + type + "\n" : "") +
                (runTime ? "run: " + runTime + (forecastTime ? "  forecast: " + forecastTime : "") + (validTime ? "  valid: " + validTime : "") + "\n" : "") +
                (centre ? "centre: " + centre + "\n" : "") +
                grid.Nx + " x " + grid.Ny + " grid points\n" +
                "corner (0,0): lon " + corner0[0].toFixed(3) + ", lat " + corner0[1].toFixed(3) + "\n" +
                "corner (Nx-1,Ny-1): lon " + cornerN[0].toFixed(3) + ", lat " + cornerN[1].toFixed(3);
        } catch (e) {
            // Most likely cause here is a file packed with PNG (Template
            // 5.41, e.g. CMC's HRDPA/RDPA precip-analysis products) -
            // this demo deliberately doesn't wire up a pngdecoder (see
            // README.md's note on why it's not bundled), so those files
            // throw rather than silently rendering nothing.
            showError("Could not decode " + label + ": " + e.message);
            info.textContent = "";
        }
    }

    function loadSample (name) {
        fetch("samples/" + name)
            .then(function (response) {
                if (!response.ok) throw new Error(response.status + " " + response.statusText);
                return response.arrayBuffer();
            })
            .then(function (arrayBuffer) {
                decodeAndRender(arrayBuffer, name);
            })
            .catch(function (e) {
                showError("Could not fetch " + name + ": " + e.message);
            });
    }

    // Shared by both #fileInput's own "change" (the file picker) and the
    // page-wide drag-and-drop below - either way a File object is all
    // that's needed from here on.
    function loadFile (file) {
        var reader = new FileReader();
        reader.onload = function () {
            decodeAndRender(reader.result, file.name);
        };
        reader.onerror = function () {
            showError("Could not read " + file.name);
        };
        reader.readAsArrayBuffer(file);
    }

    // Deep-linking: lets a URL name a sample directly (so a link like
    // archmoj.github.io/grib2class/HRDPS, or this page's own
    // ?sample=HRDPS / #HRDPS, loads straight into that sample instead
    // of the dropdown's default). GitHub Pages is a static host with
    // no server-side routing, so a "pretty" path with no matching file
    // - /grib2class/HRDPS - comes back as a 404, and demo/404.html
    // (see its own comment) is what turns that into a real load: it
    // forwards the path's last segment here as ?sample=HRDPS before
    // this script ever runs. The ?sample=/#hash forms need no such
    // redirect - they're the same index.html request either way - so
    // they're read directly, mainly for convenience while testing
    // locally or linking without relying on 404.html.
    function normalizeSampleName (s) {
        return s.toLowerCase().replace(/\.grib2$/, "").replace(/[^a-z0-9]/g, "");
    }

    // Matches by either the <option>'s value (its real file name, e.g.
    // "HRDPS.grib2") or its visible label (e.g. "Lake Erie", which
    // differs from its value "Lake-Erie.grib2" by a dash vs a space) -
    // normalizeSampleName strips punctuation and the extension from
    // both sides so "HRDPS", "hrdps.grib2", "Lake-Erie" and
    // "lake erie" all resolve the same way.
    function findSampleOptionValue (requestedName) {
        if (!requestedName) return null;
        var target = normalizeSampleName(requestedName);
        for (var i = 0; i < sampleSelect.options.length; i++) {
            var opt = sampleSelect.options[i];
            if (normalizeSampleName(opt.value) === target || normalizeSampleName(opt.textContent) === target) {
                return opt.value;
            }
        }
        return null;
    }

    // Captured once, right here at page load, BEFORE updateUrlForSample()
    // below ever gets to rewrite location.pathname. Either a plain visit
    // or a 404.html deep-link redirect (see that file's own comment)
    // both land on a real request for ".../index.html" - that's the one
    // point in this page's life location.pathname is guaranteed to still
    // end in "index.html", so this is the only safe place to strip it.
    // Deriving this fresh from location.pathname on every
    // updateUrlForSample() call instead (as an earlier version of this
    // did) breaks after the first call: once the address bar has been
    // rewritten to ".../GDPS", it no longer ends in "index.html", so the
    // next call's own strip is a no-op and the whole previous path -
    // "GDPS" included - gets used as the base to append the next sample
    // name onto, piling up into ".../GDPSGDWPSGEFS..." with every
    // further selection instead of replacing it.
    var baseUrlPath = location.pathname.replace(/index\.html$/, "");

    // Keeps the address bar in sync with whichever sample is currently
    // selected, so the URL is always something that can be copied and
    // shared/reopened straight back into the same sample - not just
    // right after landing on a deep link, but after every later
    // dropdown change too. history.replaceState only changes what's
    // displayed, not what's loaded, so this never triggers a reload.
    // Not called for a locally loaded file (the file picker or a
    // dropped file) - there's no URL that could reopen an arbitrary
    // local file, so the address bar is deliberately left alone there,
    // still showing whatever sample it last pointed at.
    //
    // Takes the selected <option>'s own LABEL (e.g. "Lake Erie"), not
    // its value (e.g. "Lake-Erie.grib2") - an earlier version of this
    // instead stripped a trailing ".grib2" off the value with
    // name.replace(/\.grib2$/, ""), which only works for as long as
    // every sample's value happens to end in exactly that literal
    // string. The label was never built with a file extension in the
    // first place, so there's nothing to strip here and nothing that
    // could misbehave if a future sample's own name legitimately
    // contained "grib2" as a non-extension substring (e.g. some
    // American models' own raw naming conventions). encodeURIComponent
    // guards against any other character a future label might contain
    // that isn't safe to put straight into a URL path segment.
    function updateUrlForSample (label) {
        history.replaceState(null, "", baseUrlPath + encodeURIComponent(label.replace(/\s+/g, "-")));
    }

    function selectedSampleLabel () {
        return sampleSelect.options[sampleSelect.selectedIndex].textContent;
    }

    // Applied once, at page load, before the initial loadSample() call
    // below - a later change via the dropdown is instead kept in sync
    // by updateUrlForSample() in the "change" handler just below.
    function applyDeepLinkedSample () {
        var requestedName = new URLSearchParams(location.search).get("sample") || location.hash.replace(/^#/, "");
        var matchedValue = findSampleOptionValue(requestedName);
        if (!matchedValue) return;
        sampleSelect.value = matchedValue;
        updateUrlForSample(selectedSampleLabel());
    }

    sampleSelect.addEventListener("change", function () {
        fileInput.value = "";
        updateUrlForSample(selectedSampleLabel());
        loadSample(sampleSelect.value);
    });

    fileInput.addEventListener("change", function () {
        var file = fileInput.files[0];
        if (!file) return;
        loadFile(file);
    });

    // Dropping a file anywhere on the page is a shortcut for the file
    // picker: after downloading a .grib2 from one of the links above,
    // there's no need to open "Choose file" and navigate back to the
    // Downloads folder by hand - the downloaded file can just be dragged
    // straight from there onto this page instead. preventDefault on
    // dragover is required for drop to fire at all (the browser's
    // default action for a dropped file, with no handler, is to
    // navigate away to it); body.drag-over (demo/index.html) gives a
    // visible cue that a drop will be accepted while one is in progress.
    document.addEventListener("dragover", function (e) {
        e.preventDefault();
        document.body.classList.add("drag-over");
    });

    document.addEventListener("dragleave", function (e) {
        // Fires on every child the pointer crosses while dragging, not
        // just on leaving the page - only clear the cue once the drag
        // has actually left the window (relatedTarget is null there;
        // for a child-to-child move it points at the element entered).
        if (e.relatedTarget === null) document.body.classList.remove("drag-over");
    });

    document.addEventListener("drop", function (e) {
        e.preventDefault();
        document.body.classList.remove("drag-over");

        var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!file) return;

        fileInput.value = ""; // so re-picking this same file via "Choose file" later still fires change
        loadFile(file);
    });

    applyDeepLinkedSample();
    loadSample(sampleSelect.value);
}());
