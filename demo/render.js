"use strict";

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

// grid is a decoded grib2class instance (Nx, Ny, DataValues, getLonLat -
// see README.md's "Browser usage" section); canvas is a page <canvas>
// element. Draws grid point i to pixel i in the grid's own row-major
// order, one real pixel per grid point - the canvas is then scaled up
// for display via CSS (image-rendering: pixelated), not by rendering at
// a larger resolution, so what's on screen is still exactly what was
// decoded.
function renderGridToCanvas (grid, canvas) {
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
}

// Everything below is page wiring, not decoder logic: load bytes (either
// a bundled sample under samples/, fetched relative to this page, or a
// user-picked file via <input type="file">), decode with grib2class the
// same way README.md's own browser example does, render, and show a
// couple of basic facts (grid size, corner coordinates) so the canvas
// isn't the only thing on the page.
(function () {
    var canvas = document.getElementById("plot");
    var info = document.getElementById("info");
    var errorBox = document.getElementById("error");
    var sampleSelect = document.getElementById("sampleSelect");
    var fileInput = document.getElementById("fileInput");

    function showError (message) {
        errorBox.textContent = message;
        errorBox.hidden = !message;
    }

    function decodeAndRender (bytes, label) {
        showError("");
        try {
            // jpeg2000decoder is bundled with grib2class itself and only
            // actually used if the file's Section 5 needs it (see
            // README.md's "Options" table) - harmless to always pass.
            var grid = new grib2class({
                numMembers: 1,
                jpeg2000decoder: grib2class.jpeg2000decoder
            });
            grid.parse(new Uint8Array(bytes));

            renderGridToCanvas(grid, canvas);

            var corner0 = grid.getLonLat(0, 0);
            var cornerN = grid.getLonLat(grid.Nx - 1, grid.Ny - 1);
            info.textContent =
                label + ": " + grid.Nx + " x " + grid.Ny + " grid points\n" +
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
            .then(function (arrayBuffer) { decodeAndRender(arrayBuffer, name); })
            .catch(function (e) { showError("Could not fetch " + name + ": " + e.message); });
    }

    sampleSelect.addEventListener("change", function () {
        fileInput.value = "";
        loadSample(sampleSelect.value);
    });

    fileInput.addEventListener("change", function () {
        var file = fileInput.files[0];
        if (!file) return;

        var reader = new FileReader();
        reader.onload = function () { decodeAndRender(reader.result, file.name); };
        reader.onerror = function () { showError("Could not read " + file.name); };
        reader.readAsArrayBuffer(file);
    });

    loadSample(sampleSelect.value);
}());
