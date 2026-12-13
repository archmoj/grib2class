"use strict";

// Lives in test-support/, a sibling of test/, rather than inside test/
// itself: Node's test runner (`node --test`) auto-discovers every .js
// file under any directory literally named "test", not just *.test.js
// files, so a helper module placed there gets run as an (empty, always-
// passing) test of its own. test/imageRender.test.js requires this file
// by its relative path either way.
//
// Adapted from archmoj/opengrib2's own basic_plot.js (MIT, same author,
// same "based on grib2_solarchvision" lineage as this project - see this
// repo's own README header comment) - the simpler of its two rendering
// examples (the other, interactive_plot.js, draws an interactive heatmap
// via plotly.js; this one needs nothing but a 2D canvas). Copied nearly
// verbatim: only this header comment and the module.exports name differ.
// Used here (via the "canvas" npm package, a test-only devDependency -
// never a dependency of grib2class.js itself) to turn a decoded grid's
// DataValues into an actual rendered image, as a real correctness check
// on top of the numeric ones in parseIntegration.test.js: a model whose
// supported/unsupported status is being documented is also one whose
// decoded data visibly makes sense as an image, not just the right shape
// of numbers.
//
// grid.DataValues (one array per ensemble member) is averaged into a
// single 0..1 "ratio" per point (each member's own min/max normalizes
// it first, so members are comparable before averaging), then that
// ratio is colored via a small red/white/blue diverging colorscale and
// written into the canvas as image data, one pixel per grid point. A
// missing value (NaN) is drawn as mid-gray.
//
// GRIB2's own i/j scanning direction (Section 3's scanning mode flags)
// decides whether row 0 of DataValues is the grid's northern or
// southern edge - confirmed against real samples: GFS/GEFS/GLWU scan
// north-to-south (row 0 = north, jScansPositively=0), but most CMC/MSC
// products (GDPS, RDPS, RDPA, REPS, HRDPA, HRRR, the Lakes, and more)
// scan south-to-north (row 0 = south, jScansPositively=1) - grib2class.js
// itself handles this correctly already (its own La1/La2 interpolation
// in _toLongitudeLatitude etc. is scan-direction-agnostic by
// construction, confirmed by test/grib2Projection.test.js's real-corner
// checks against eccodes for all 21 domains), but this renderer, left
// alone, would draw DataValues row 0 at the canvas's own top row
// regardless - rendering roughly 18 of those 21 domains upside down
// (south at the top). Comparing the already-validated getLonLat's own
// latitude at row 0 against row Ny-1 (rather than re-reading the raw
// scanning-mode bits here) decides whether to flip, so this stays
// correct for every grid type getLonLat supports, not just plain
// lat/lon.
module.exports = function basicPlotRender (grid, canvas, call) {
    call.before();

    var i, v;
    var nx = grid.Nx;
    var ny = grid.Ny;
    var nPoints = nx * ny;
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

    canvas.width = nx;
    canvas.height = ny;
    var ctx = canvas.getContext("2d");
    var img = ctx.createImageData(nx, ny);

    // See this file's own header comment: decide, from the decoder's own
    // getLonLat, whether DataValues row 0 is north or south of row
    // Ny - 1, and flip rows on the way into the canvas if needed so the
    // image always comes out north-up.
    var midIx = Math.floor((nx - 1) / 2);
    var latAtRow0 = grid.getLonLat(midIx, 0)[1];
    var latAtLastRow = grid.getLonLat(midIx, ny - 1)[1];
    var flipRows = latAtRow0 < latAtLastRow;

    for (var destRow = 0; destRow < ny; destRow++) {
        var srcRow = flipRows ? (ny - 1 - destRow) : destRow;
        for (var col = 0; col < nx; col++) {
            var z = ratios[srcRow * nx + col];
            var q = 4 * (destRow * nx + col);
            if (z === undefined) {
                img.data[q + 0] = 127;
                img.data[q + 1] = 127;
                img.data[q + 2] = 127;
                img.data[q + 3] = 127;
            } else {
                var c = colorscale(z);
                img.data[q + 0] = 255 * c.r;
                img.data[q + 1] = 255 * c.g;
                img.data[q + 2] = 255 * c.b;
                img.data[q + 3] = 255 * c.a;
            }
        }
    }

    ctx.putImageData(img, 0, 0);

    call.after();
};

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
