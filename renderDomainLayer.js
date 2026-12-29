"use strict";

// Renders one decoded field (drybulb, windspd, ...) to the 4 images the
// domain-render pipeline needs per (domain, field): 1 flat view + 3
// local views (Toronto, Montreal, Vancouver, fixed 100km radius). Pure
// composition of postprocess.js's existing renderers (fill +
// drawFlatContour/drawLocalContour composited over it) - no new
// rendering logic of its own.
//
// No network I/O, no filesystem writes - callers get PNG buffers back.
// Needs a `createCanvas` factory passed in (e.g. require("canvas")) so
// this file doesn't require "canvas" directly.

var postprocess = require("./postprocess.js");
var windDerive = require("./windDerive.js");
var describe = require("./describe.js");

// Fixed local-view stations, from grib2_solarchvision's own
// render-sample-building / XML_config.txt station list.
var STATIONS = [
  { name: "Toronto", lat: 43.677222, lon: -79.630556 },
  { name: "Montreal", lat: 45.466667, lon: -73.75 },
  { name: "Vancouver", lat: 49.195, lon: -123.181944 }
];

var LOCAL_RADIUS_KM = 100;
var LOCAL_VIEW_SIZE = 512; // square display size, in CSS-equivalent pixels, for every local render

// Colorscale strip appended under every output image: a plain gradient
// key plus min/mid/max labels. Always the FULL 0..1 gradient, never a
// half-gradient sub-range - correct for both views here, since every
// local view is rendered in "fit" mode, which remaps its window onto a
// fresh full 0..1 (never "windowed" mode's fixed-half-gradient case).
var COLORBAR_GRADIENT_HEIGHT = 30;
var COLORBAR_LABEL_HEIGHT = 30;
var COLORBAR_HEIGHT = COLORBAR_GRADIENT_HEIGHT + COLORBAR_LABEL_HEIGHT;

function appendColorbar (createCanvas, renderCanvas, physMin, physMax, unit) {
    var width = renderCanvas.width;
    var out = createCanvas(width, renderCanvas.height + COLORBAR_HEIGHT);
    var ctx = out.getContext("2d");

    ctx.drawImage(renderCanvas, 0, 0);

    ctx.fillStyle = "white";
    ctx.fillRect(0, renderCanvas.height, width, COLORBAR_HEIGHT);

    var gradientCanvas = createCanvas(1, 1);
    postprocess.renderColorbar(gradientCanvas);
    ctx.drawImage(gradientCanvas, 0, renderCanvas.height, width, COLORBAR_GRADIENT_HEIGHT);
    ctx.strokeStyle = "#ccc";
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, renderCanvas.height + 0.5, width - 1, COLORBAR_GRADIENT_HEIGHT - 1);

    var labelY = renderCanvas.height + COLORBAR_GRADIENT_HEIGHT + COLORBAR_LABEL_HEIGHT / 2;
    ctx.font = "14px sans-serif";
    ctx.fillStyle = "#333";
    ctx.textBaseline = "middle";

    ctx.textAlign = "left";
    ctx.fillText(describe.formatValueWithUnit(physMin, unit), 4, labelY);
    ctx.textAlign = "center";
    ctx.fillText(describe.formatValueWithUnit((physMin + physMax) / 2, unit), width / 2, labelY);
    ctx.textAlign = "right";
    ctx.fillText(describe.formatValueWithUnit(physMax, unit), width - 4, labelY);

    return out;
}

// Draws `grid`'s fill onto a fresh canvas, composites the contour over
// it, appends the colorscale strip (skipped when there's no range - a
// local window that doesn't overlap the grid), and returns the PNG
// buffer plus the display range used.
function renderOneView (createCanvas, width, height, unit, paintFill, paintContour) {
    var fillCanvas = createCanvas(width, height);
    var range = paintFill(fillCanvas);

    if (range) {
        var contourCanvas = createCanvas(width, height);
        paintContour(contourCanvas, range);
        fillCanvas.getContext("2d").drawImage(contourCanvas, 0, 0, fillCanvas.width, fillCanvas.height);
        fillCanvas = appendColorbar(createCanvas, fillCanvas, range.min, range.max, unit);
    }

    return { png: fillCanvas.toBuffer("image/png"), range: range };
}

// Renders one already-decoded grid (or a synthetic grid-shaped object,
// see buildWindDerivedGrids below) to the flat view + 3 fixed local
// views. `unit` labels the colorbar; if omitted, falls back to
// describe.describeUnit(grid) - correct for a genuinely decoded field,
// but NOT for a synthetic windspd/winddir grid (which still describes
// windU) - callers rendering one of those must pass the real unit
// explicitly. Returns
// { flat: {png, range}, local: { Toronto: {png, range}, Montreal: ..., Vancouver: ... } }.
function renderFieldViews (grid, createCanvas, unit) {
    if (unit === undefined) unit = describe.describeUnit(grid);
    var ratios = postprocess.computeRatios(grid);
    // Needed to convert renderGridToLocalCanvas's {ratioMin, ratioMax}
    // (a window into computeRatios' global 0..1 scale) back into
    // physical units for drawLocalContour's threshold.
    var globalRange = postprocess.computeDisplayRange(grid);

    var flat = renderOneView(createCanvas, grid.Nx, grid.Ny, unit,
    function (fillCanvas) {
        postprocess.renderGridToCanvas(fillCanvas, grid, ratios);
        return globalRange;
    },
    function (contourCanvas, range) {
        var threshold = (range.min + range.max) / 2;
        postprocess.drawFlatContour(contourCanvas, grid, threshold, { width: grid.Nx, height: grid.Ny });
    });

    var local = {};
    for (var i = 0; i < STATIONS.length; i++) {
        var station = STATIONS[i];
        var where = { lat: station.lat, lon: station.lon, radiusKm: LOCAL_RADIUS_KM };

        local[station.name] = renderOneView(createCanvas, LOCAL_VIEW_SIZE, LOCAL_VIEW_SIZE, unit,
      function (fillCanvas) {
          var ratioRange = postprocess.renderGridToLocalCanvas(fillCanvas, grid, ratios, where, "fit");
          if (!ratioRange || !globalRange) return null;
          var span = globalRange.max - globalRange.min;
          return {
              min: globalRange.min + ratioRange.ratioMin * span,
              max: globalRange.min + ratioRange.ratioMax * span
          };
      },
      function (contourCanvas, range) {
          var threshold = (range.min + range.max) / 2;
          postprocess.drawLocalContour(contourCanvas, grid, where, threshold, { width: LOCAL_VIEW_SIZE, height: LOCAL_VIEW_SIZE });
      });
    }

    return { flat: flat, local: local };
}

// Builds windspd AND winddir "grids" out of two already-decoded windU/
// windV grids, by replacing DataValues with the per-point
// magnitude/direction from windDerive.deriveWindSpeedDirection. Every
// other field (Nx, Ny, getLonLat, ...) is shared unchanged from
// windUGrid, so describe.describeUnit() on either synthetic grid would
// still describe windU - pass the derived field's real unit explicitly.
//
// winddir is a CIRCULAR quantity (0-360), but computeRatios/
// computeDisplayRange and the contour threshold here are plain linear
// min/max with no wraparound awareness - a region whose directions
// straddle the 0/360 seam reads as a washed-out near-maximal range with
// a meaningless midpoint threshold. Flagged here rather than silently
// rendered as if it were ordinary.
function buildWindDerivedGrids (windUGrid, windVGrid) {
    var nx = windUGrid.Nx;
    var ny = windUGrid.Ny;
    var nPoints = nx * ny;
    var nMembers = windUGrid.DataValues.length;

    var speedValues = [];
    var dirValues = [];
    for (var m = 0; m < nMembers; m++) {
        var uValues = windUGrid.DataValues[m];
        var vValues = windVGrid.DataValues[m];
        var speeds = new Array(nPoints);
        var dirs = new Array(nPoints);
        for (var i = 0; i < nPoints; i++) {
            var u = uValues[i];
            var v = vValues[i];
            if (isNaN(u) || isNaN(v)) {
                speeds[i] = NaN;
                dirs[i] = NaN;
                continue;
            }
            var ix = i % nx;
            var iy = Math.floor(i / nx);
            var derived = windDerive.deriveWindSpeedDirection(windUGrid, ix, iy, u, v);
            speeds[i] = derived.speed;
            dirs[i] = derived.direction;
        }
        speedValues.push(speeds);
        dirValues.push(dirs);
    }

    return {
        windspdGrid: Object.assign({}, windUGrid, { DataValues: speedValues }),
        winddirGrid: Object.assign({}, windUGrid, { DataValues: dirValues })
    };
}

module.exports = {
    STATIONS: STATIONS,
    LOCAL_RADIUS_KM: LOCAL_RADIUS_KM,
    LOCAL_VIEW_SIZE: LOCAL_VIEW_SIZE,
    renderFieldViews: renderFieldViews,
    buildWindDerivedGrids: buildWindDerivedGrids
};
