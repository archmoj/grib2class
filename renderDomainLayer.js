"use strict";

// Renders one decoded field (drybulb, windspd, ...) to the 4 images the
// domain-render pipeline needs per (domain, field): 1 flat view + 3
// local views (Toronto, Montreal, Vancouver, fixed 100km radius) - the
// "Flat + local, Toronto/Montreal/Vancouver, fixed 100km" render plan
// already agreed for this pipeline. Pure composition of postprocess.js's
// already-existing renderers (renderGridToCanvas/renderGridToLocalCanvas
// for the fill, drawFlatContour/drawLocalContour for a contour at the
// midpoint of the displayed range, drawn onto a separate canvas and
// composited over the fill) - no new rendering logic of its own.
//
// Pure in the same sense fetchLinks.js/windDerive.js are: no network
// I/O, no filesystem writes - callers (a CI script, a CLI wrapper) get
// PNG buffers back and decide what to do with them. Needs a `createCanvas`
// factory passed in (e.g. require("canvas").createCanvas in Node),
// mirroring renderGridToGlobeCanvas's own existing convention elsewhere
// in this project rather than requiring "canvas" directly here.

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

// Colorscale strip appended under every output image (flat and local
// alike) - a plain gradient key (postprocess.renderColorbar) plus
// min/mid/max value labels, the same two-piece shape
// test/postprocessImage.test.js's own appendColorbar composites for its
// baseline PNGs, just without that test's own registerFont pinning
// (this isn't a pixel-exact-match test, so whatever sans-serif font
// node-canvas's own fontconfig resolves on the runner is fine here).
//
// Always the FULL 0..1 gradient (postprocess.renderColorbar(canvas) with
// no ratio-range args), never a half-gradient sub-range: that's correct
// for BOTH views this pipeline ever appends a colorbar to - the flat
// view's own renderGridToCanvas colors its whole displayed range across
// the full gradient, and every local view here is rendered in
// renderGridToLocalCanvas's "fit" mode, which (per that function's own
// header comment) remaps its own window range onto a FRESH full 0..1
// before coloring - never "windowed" mode's own fixed-half-gradient
// case, which is the one case that would need a sub-range here instead.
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

// Draws `grid`'s fill (via `fillFn`/`contourFn`, already bound to flat or
// local mode by the caller below) onto a freshly created canvas pair,
// composites the contour over the fill, appends the colorscale strip
// underneath (skipped only when there's no range to show a key for -
// e.g. a local window that doesn't overlap this grid at all), and
// returns the finished PNG buffer plus the display range the contour
// threshold and colorbar labels were both derived from.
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

// Renders one already-decoded grid (grib2class.parse() output - or a
// synthetic grid-shaped object with the same Nx/Ny/DataValues/getLonLat/
// flat-row-order fields, see buildWindDerivedGrids below) to the flat
// view + the 3 fixed local views. `unit` labels the colorbar appended
// under each image; if omitted, falls back to describe.describeUnit(grid)
// - correct for a genuinely decoded field (drybulb), but NOT for a
// synthetic windspd/winddir grid (built by cloning windU's own metadata
// in buildWindDerivedGrids below, which still describes windU, not the
// derived field) - callers rendering one of those must pass the derived
// field's own real unit explicitly ("m s-1" for windspd, "deg" for
// winddir; see buildDomainLayers.js's own call sites). Returns
// { flat: {png, range}, local: { Toronto: {png, range}, Montreal: ..., Vancouver: ... } },
// `range` always a physical-unit {min, max} (or null for a local view
// whose window doesn't overlap the grid at all).
function renderFieldViews (grid, createCanvas, unit) {
    if (unit === undefined) unit = describe.describeUnit(grid);
    var ratios = postprocess.computeRatios(grid);
  // The grid's own global physical-unit range - needed not just for the
  // flat view's own threshold, but to convert renderGridToLocalCanvas's
  // own {ratioMin, ratioMax} return value (a window into computeRatios'
  // GLOBAL 0..1 scale, NOT already a physical {min, max} - demo/
  // render.js's own ratioToValue()/redrawLocalContour() do exactly this
  // same conversion for the interactive local panels) back into the
  // physical units drawLocalContour's own valueThreshold needs.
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
// windV grids (same domain/run/level/time, same Nx/Ny/projection) in one
// pass, by replacing DataValues with the per-point magnitude/direction
// from windDerive.deriveWindSpeedDirection. Every other field needed by
// the renderers above (Nx, Ny, getLonLat, flat-row order, ...) is shared
// unchanged from windUGrid on both synthetic grids, since windspd/
// winddir are sampled on exactly the same grid windU/windV already are -
// but that also means describe.describeUnit() on either one would still
// describe windU, not the derived field (see renderFieldViews' own
// header comment) - pass that field's own real unit explicitly when
// rendering either one.
//
// winddir is a CIRCULAR quantity (0-360, wrapping) - computeRatios/
// computeDisplayRange and the contour threshold this pipeline uses for
// every field are plain linear min/max, with no wraparound awareness.
// For a region whose true directions straddle the 0/360 seam (e.g.
// mostly-northerly wind, individual samples landing on both sides of
// due north), that reads as a near-maximal 0..360 "range" and a
// washed-out render, and a midpoint threshold (~180, due south) that
// doesn't mean what it would for a non-circular field - the same
// generic treatment every other field here gets, not a circular-aware
// one (nothing in postprocess.js's fill/contour path is circular-aware
// either - only ringSamples.js's own station-interpolation is). Flagged
// here rather than silently rendered as if it were an ordinary field.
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
