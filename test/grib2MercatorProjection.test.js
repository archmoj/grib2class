"use strict";

// Real-geometry coverage for the new Mercator (Grid Definition Template
// 3.10) support in _toMercator/_fromMercator - see their own doc
// comments in grib2class.js for the formula and how it was derived.
//
// No real Mercator sample ships with this project (the only domains
// that would need it, REFS-HI and REFS-PR, have no fixture here - see
// README's "Supported GRIB2 formats" section), so this uses the same
// real-geometry discipline grib2Projection.test.js's own corner checks
// use for the other four projections, but against eccodes-synthesized
// Mercator grids instead of a real downloaded file: a synthetic GRIB2
// message was built with Python's eccodes bindings
// (codes_grib_new_from_samples("GRIB2") + codes_set(gridType="mercator")
// + explicit La1/Lo1/LaD/Ni/Nj/Di/Dj), and codes_get_array("latitudes"/
// "longitudes") read back as ground truth - not hand-derived.
//
// Two independently chosen grids are checked, both matching to ~1e-13
// degrees - see EXPECTED_A/EXPECTED_B below for their exact parameters.
// A round trip through getIxIy() is checked too.
//
// One real limitation surfaced while building this: the eccodes
// installation used here returned byte-identical "latitudes"/
// "longitudes" arrays for all 4 scanning-mode (ScanX/ScanY) combinations
// on a freshly-synthesized (not written-to-disk-and-reread) Mercator
// message - i.e. it never actually exercised the scan-direction flip for
// this projection in this environment. So only the default/unflipped
// case (ScanX=1, ScanY=1, matching GRIB2 scanning-mode byte 0) is
// checked against eccodes below; the ScanX/ScanY flip logic itself
// follows the same already-real-sample-verified convention
// _toPolarStereographic/_toLambertConformal use (see _toMercator's own
// comment for the fuller reasoning).

var test = require("node:test");
var assert = require("node:assert/strict");
var grib2class = require("../grib2class.js");

var EPS = 1e-9;

function makeMercatorGrid (params) {
    var g = new grib2class({ numMembers: 1, log: false });
    g.TypeOfProjection = 10;
    g.Nx = params.Nx;
    g.Ny = params.Ny;
    g.La1 = params.La1;
    g.Lo1 = params.Lo1;
    g.LaD = params.LaD;
    g.Dx = params.D;
    g.Dy = params.D;
    g.ScanX = 1; // scanningMode byte 0 - the only case checked against eccodes, see this file's own header comment
    g.ScanY = 1;
    return g;
}

function normalizeLon360 (lon) {
    return ((lon % 360) + 360) % 360;
}

// eccodes ground truth: codes_set(gridType="mercator", shapeOfTheEarth=6,
// Ni=10, Nj=8, latitudeOfFirstGridPointInDegrees=10,
// longitudeOfFirstGridPointInDegrees=280, LaDInDegrees=20,
// DiInMetres=DjInMetres=50000, orientationOfTheGridInDegrees=0,
// iScansNegatively=0, jScansPositively=0 or 1 - both gave this same
// result, per this file's own header comment).
var GRID_A = { Nx: 10, Ny: 8, La1: 10.0, Lo1: 280.0, LaD: 20.0, D: 50.0 };
var EXPECTED_A = {
    "0,0": [280.0, 10.000000000000002],
    "1,0": [280.47850183233487, 10.000000000000002],
    "0,1": [280.0, 10.470885483371754],
    "9,7": [284.30651649101395, 13.280141951859228],
    "5,4": [282.3925091616744, 11.879135261223626]
};

// eccodes ground truth: a second, independently chosen grid -
// latitudeOfFirstGridPointInDegrees=40, longitudeOfFirstGridPointInDegrees=10,
// LaDInDegrees=35, DiInMetres=DjInMetres=30000, same Ni/Nj/orientation/
// shapeOfTheEarth as GRID_A.
var GRID_B = { Nx: 10, Ny: 8, La1: 40.0, Lo1: 10.0, LaD: 35.0, D: 30.0 };
var EXPECTED_B = {
    "0,0": [10.0, 40.0],
    "1,0": [10.329348850933707, 40.0],
    "0,1": [10.0, 40.25182951688246],
    "9,7": [12.964139658403354, 41.7431569100998],
    "5,4": [11.64674425466853, 41.00171117482718]
};

[["A", GRID_A, EXPECTED_A], ["B", GRID_B, EXPECTED_B]].forEach(function (row) {
    var label = row[0];
    var gridParams = row[1];
    var expected = row[2];

    test("getLonLat(): Mercator grid " + label + " matches eccodes-decoded geography", function () {
        var g = makeMercatorGrid(gridParams);

        Object.keys(expected).forEach(function (key) {
            var p = key.split(",").map(Number);
            var actual = g.getLonLat(p[0], p[1]);
            var actualLon = normalizeLon360(actual[0]);
            var expectedLon = normalizeLon360(expected[key][0]);
            var expectedLat = expected[key][1];

            assert.ok(
                Math.abs(actualLon - expectedLon) < EPS,
                label + " (" + key + ") lon: expected " + expectedLon + ", got " + actualLon
            );
            assert.ok(
                Math.abs(actual[1] - expectedLat) < EPS,
                label + " (" + key + ") lat: expected " + expectedLat + ", got " + actual[1]
            );
        });
    });

    test("getIxIy(): Mercator grid " + label + " round-trips through getLonLat()", function () {
        var g = makeMercatorGrid(gridParams);

        Object.keys(expected).forEach(function (key) {
            var p = key.split(",").map(Number);
            var lonLat = g.getLonLat(p[0], p[1]);
            var back = g.getIxIy(lonLat[0], lonLat[1]);
            assert.ok(Math.abs(back[0] - p[0]) < 1e-6, label + " (" + key + ") ix round trip");
            assert.ok(Math.abs(back[1] - p[1]) < 1e-6, label + " (" + key + ") iy round trip");
        });
    });
});

test("getIxIy(): Mercator handles a longitude given across the antimeridian from Lo1", function () {
    // Lo1 = 280 (i.e. -80 in a -180..180 convention) - querying with a
    // lon given as -79.5 (same real point as 280.5, just the other
    // branch) must not come out 360 degrees off in ix, the same domain
    // issue _fromLongitudeLatitude already guards against for its own
    // Lo1/Lo2 (see _fromMercator's own comment).
    var g = makeMercatorGrid(GRID_A);
    var lonLat = g.getLonLat(1, 0); // (280.4785..., 10)
    var asNegative = lonLat[0] - 360; // -79.52149816766513
    var back = g.getIxIy(asNegative, lonLat[1]);
    assert.ok(Math.abs(back[0] - 1) < 1e-6);
    assert.ok(Math.abs(back[1] - 0) < 1e-6);
});
