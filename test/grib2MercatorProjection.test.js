"use strict";

// Real-geometry coverage for the new Mercator (Grid Definition Template
// 3.10) support in _toMercator/_fromMercator - see their own doc
// comments in grib2class.js for the formula and how it was derived.
//
// No real Mercator .grib2 sample file ships with this project (the only
// domains that would need one, REFS-HI and REFS-PR, have no fixture here
// - see README's "Supported GRIB2 formats" section), so this leans on two
// independent kinds of ground truth instead:
//
//   1. Two eccodes-synthesized Mercator grids (built with Python's
//      eccodes bindings: codes_grib_new_from_samples("GRIB2") +
//      codes_set(gridType="mercator") + explicit La1/Lo1/LaD/Ni/Nj/Di/Dj,
//      then codes_get_array("latitudes"/"longitudes") read back as ground
//      truth - not hand-derived), matching to ~1e-13 degrees.
//   2. REFS-HI's own real, decoded Section 3 grid parameters (recovered
//      from grib2_solarchvision's own test suite, where they'd been
//      sitting in a long-@Disabled test documenting this exact projection
//      as unsupported - see mercator_getLonLat_realRefsHiGridParameters
//      below), checked against a real-world known point near Hawaii.
//
// That second case is what actually caught a real bug in an earlier
// version of _toMercator/_fromMercator: this test file's own eccodes
// grids all used ScanX=1/ScanY=1 (eccodes' Mercator geoiterator ignores
// scanning-mode flags for freshly-synthesized grids - see this file's old
// comment, preserved in git history, for that limitation), so they never
// exercised the ScanX=1/ScanY=0 combination REFS-HI's real grid actually
// uses. An earlier _toMercator ported the ScanX/ScanY sign-flip
// convention from _toPolarStereographic/_toLambertConformal by analogy;
// against REFS-HI's real parameters that put point (160,112) 5.09 degrees
// of latitude away from its real, known answer near Hawaii. The fix
// (see grib2class.js's own comment) derives the per-step size from
// (La1,Lo1)/(La2,Lo2) directly, the same way _toLongitudeLatitude already
// does for plain Lat/Lon grids, rather than from Dx/Dy + a ScanX/ScanY
// flip - no scanning-mode guesswork needed, and it matches both this
// file's eccodes grids (unchanged) and REFS-HI's real parameters.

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
    g.La2 = params.La2;
    g.Lo2 = params.Lo2;
    g.LaD = params.LaD;
    g.Dx = params.D;
    g.Dy = params.D;
    g.ScanX = 1;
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
// result, per this file's own header comment). La2/Lo2 are the (9,7)
// corner's own eccodes-decoded value - the real "last grid point" a
// self-consistent GRIB2 message would declare for this grid.
var GRID_A = {
    Nx: 10, Ny: 8,
    La1: 10.0, Lo1: 280.0,
    La2: 13.280141951859228, Lo2: 284.30651649101395,
    LaD: 20.0, D: 50.0
};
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
// shapeOfTheEarth as GRID_A. La2/Lo2 likewise the (9,7) corner's own
// eccodes-decoded value.
var GRID_B = {
    Nx: 10, Ny: 8,
    La1: 40.0, Lo1: 10.0,
    La2: 41.7431569100998, Lo2: 12.964139658403354,
    LaD: 35.0, D: 30.0
};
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

test("getLonLat(): Mercator matches REFS-HI's real decoded grid near Hawaii", function () {
    // REFS-HI's own real Section 3 Mercator parameters - recovered from
    // grib2_solarchvision's test suite (a long-@Disabled test there,
    // written when Mercator was unsupported in both repos, documenting
    // what a real decode of this domain's grid definition looks like).
    // ScanX=1/ScanY=0 here is this project's own already-inverted
    // convention for "iScansNegatively=0, jScansPositively=1" (see
    // readGrib2Members's own Mode_BitNumbers block) - exactly the
    // combination this file's eccodes-synthesized grids above never
    // exercised, and the one that caught the real ScanX/ScanY-based bug
    // this method used to have (see this file's own header comment).
    var g = makeMercatorGrid({
        Nx: 321, Ny: 225,
        La1: 18.072699, Lo1: 198.474999,
        La2: 23.087799, Lo2: 206.13099,
        LaD: 20.0, D: 2.5
    });
    g.ScanX = 1;
    g.ScanY = 0;

    var ll = g.getLonLat(160, 112);
    var lon = ll[0] > 180 ? ll[0] - 360 : ll[0];
    // 0.001 degree tolerance: La1/Lo1/La2/Lo2 above are themselves only
    // given to 6 decimal places, and the real-world reference point
    // (-157.696986, 20.600893) was independently known to that same
    // precision, not re-derived from this formula.
    assert.ok(Math.abs(lon - -157.696986) < 0.001, "lon: got " + lon);
    assert.ok(Math.abs(ll[1] - 20.600893) < 0.001, "lat: got " + ll[1]);

    var back = g.getIxIy(lon, ll[1]);
    assert.ok(Math.abs(back[0] - 160) < 1e-3, "ix round trip: got " + back[0]);
    assert.ok(Math.abs(back[1] - 112) < 1e-3, "iy round trip: got " + back[1]);
});
