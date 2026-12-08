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

    var p = 0;
    for (i = 0; i < nPoints; i++) {
        var z = ratios[i];
        var q = 4 * (p++);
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
