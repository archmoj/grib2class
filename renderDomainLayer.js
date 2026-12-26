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

// Fixed local-view stations, from grib2_solarchvision's own
// render-sample-building / XML_config.txt station list.
var STATIONS = [
  { name: "Toronto", lat: 43.677222, lon: -79.630556 },
  { name: "Montreal", lat: 45.466667, lon: -73.75 },
  { name: "Vancouver", lat: 49.195, lon: -123.181944 }
];

var LOCAL_RADIUS_KM = 100;
var LOCAL_VIEW_SIZE = 512; // square display size, in CSS-equivalent pixels, for every local render

// Draws `grid`'s fill (via `fillFn`/`contourFn`, already bound to flat or
// local mode by the caller below) onto a freshly created canvas pair,
// composites the contour over the fill, and returns the fill canvas's
// own PNG buffer plus the display range the contour threshold was
// derived from.
function renderOneView(createCanvas, width, height, paintFill, paintContour) {
  var fillCanvas = createCanvas(width, height);
  var range = paintFill(fillCanvas);

  if (range) {
    var contourCanvas = createCanvas(width, height);
    paintContour(contourCanvas, range);
    fillCanvas.getContext("2d").drawImage(contourCanvas, 0, 0, fillCanvas.width, fillCanvas.height);
  }

  return { png: fillCanvas.toBuffer("image/png"), range: range };
}

// Renders one already-decoded grid (grib2class.parse() output - or a
// synthetic grid-shaped object with the same Nx/Ny/DataValues/getLonLat/
// flat-row-order fields, see buildWindspdGrid below) to the flat view +
// the 3 fixed local views. Returns
// { flat: {png, range}, local: { Toronto: {png, range}, Montreal: ..., Vancouver: ... } },
// `range` always a physical-unit {min, max} (or null for a local view
// whose window doesn't overlap the grid at all).
function renderFieldViews(grid, createCanvas) {
  var ratios = postprocess.computeRatios(grid);
  // The grid's own global physical-unit range - needed not just for the
  // flat view's own threshold, but to convert renderGridToLocalCanvas's
  // own {ratioMin, ratioMax} return value (a window into computeRatios'
  // GLOBAL 0..1 scale, NOT already a physical {min, max} - demo/
  // render.js's own ratioToValue()/redrawLocalContour() do exactly this
  // same conversion for the interactive local panels) back into the
  // physical units drawLocalContour's own valueThreshold needs.
  var globalRange = postprocess.computeDisplayRange(grid);

  var flat = renderOneView(createCanvas, grid.Nx, grid.Ny,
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

    local[station.name] = renderOneView(createCanvas, LOCAL_VIEW_SIZE, LOCAL_VIEW_SIZE,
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

// Builds a windspd "grid" out of two already-decoded windU/windV grids
// (same domain/run/level/time, same Nx/Ny/projection) by replacing
// DataValues with the per-point magnitude from
// windDerive.deriveWindSpeedDirection (direction is discarded here -
// only speed is rendered by this pipeline, matching the "render drybulb
// and windspd" scope agreed for this step). Every other field needed by
// the renderers above (Nx, Ny, getLonLat, flat-row order, ...) is
// shared unchanged from windUGrid, since windspd is sampled on exactly
// the same grid windU/windV already are.
function buildWindspdGrid(windUGrid, windVGrid) {
  var nx = windUGrid.Nx;
  var ny = windUGrid.Ny;
  var nPoints = nx * ny;
  var nMembers = windUGrid.DataValues.length;

  var speedValues = [];
  for (var m = 0; m < nMembers; m++) {
    var uValues = windUGrid.DataValues[m];
    var vValues = windVGrid.DataValues[m];
    var speeds = new Array(nPoints);
    for (var i = 0; i < nPoints; i++) {
      var u = uValues[i];
      var v = vValues[i];
      if (isNaN(u) || isNaN(v)) {
        speeds[i] = NaN;
        continue;
      }
      var ix = i % nx;
      var iy = Math.floor(i / nx);
      speeds[i] = windDerive.deriveWindSpeedDirection(windUGrid, ix, iy, u, v).speed;
    }
    speedValues.push(speeds);
  }

  var windspdGrid = Object.assign({}, windUGrid, { DataValues: speedValues });
  return windspdGrid;
}

module.exports = {
  STATIONS: STATIONS,
  LOCAL_RADIUS_KM: LOCAL_RADIUS_KM,
  LOCAL_VIEW_SIZE: LOCAL_VIEW_SIZE,
  renderFieldViews: renderFieldViews,
  buildWindspdGrid: buildWindspdGrid
};
