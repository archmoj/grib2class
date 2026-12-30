"use strict";

// getIxIy() used to read `this.gridTypeOfProjection`, a field never set
// anywhere in grib2class.js (only `this.TypeOfProjection` is), so every
// one of its four branches was dead code and it always returned
// [undefined, undefined] regardless of projection - and even with that
// fixed, its Polar Stereographic branch (type 20) called
// `_fromLambertConformal` instead of the already-implemented
// `_fromPolarStereographic`. Both are now fixed in grib2class.js; this
// file guards against either regressing, and covers getValue(), the new
// convenience method built on top of getIxIy.
//
// Round-trip (getIxIy(getLonLat(ix, iy)) ~= [ix, iy]) is normally a weak
// check - a symmetric bug in both directions can cancel out (see
// grib2Projection.test.js's own comment on exactly this) - but it's the
// right check here specifically because getIxIy's bug made it return
// [undefined, undefined] unconditionally: no symmetric-cancellation risk
// exists when one side of the round trip simply never ran. getLonLat
// itself already has real-geography corner coverage in
// grib2Projection.test.js for every projection these real samples use.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var grib2class = require("../grib2class.js");

function loadSample (name) {
    return fs.readFileSync(path.join(__dirname, "grib2_samples", name + ".grib2"));
}

function parseSample (name, options) {
    var g = new grib2class(Object.assign({ numMembers: 1, log: false }, options));
    g.parse(loadSample(name));
    return g;
}

// GFS: TypeOfProjection 0 (plain latitude/longitude), Data Representation
// Template that needs no jpeg2000/png decoder ("none" in
// imageRenderSamples.test.js's own DOMAINS table), so DataValues comes
// back fully populated with real numbers straight out of the box -
// useful both for the round-trip check and for getValue()'s real-value
// assertions below.
var GFS = "GFS";

// HRRR: TypeOfProjection 30 (Lambert Conformal) - the projection
// getIxIy's dead-field bug affected identically to every other
// projection, so this is the one that would have caught it immediately
// had it been tested before.
var HRRR = "HRRR";

test("getIxIy(): round-trips through getLonLat() on a lat/lon grid (GFS)", function () {
    var g = parseSample(GFS);
    [[0, 0], [1, 0], [5, 3], [1439, 0], [0, 720], [1439, 720]].forEach(function (p) {
        var lonLat = g.getLonLat(p[0], p[1]);
        var back = g.getIxIy(lonLat[0], lonLat[1]);
        assert.ok(Math.abs(back[0] - p[0]) < 1e-6, "ix round trip for " + p);
        assert.ok(Math.abs(back[1] - p[1]) < 1e-6, "iy round trip for " + p);
    });
});

test("getIxIy(): round-trips through getLonLat() on a Lambert Conformal grid (HRRR)", function () {
    var g = parseSample(HRRR);
    [[0, 0], [500, 300], [1798, 1058]].forEach(function (p) {
        var lonLat = g.getLonLat(p[0], p[1]);
        var back = g.getIxIy(lonLat[0], lonLat[1]);
        assert.ok(Math.abs(back[0] - p[0]) < 1e-6, "ix round trip for " + p);
        assert.ok(Math.abs(back[1] - p[1]) < 1e-6, "iy round trip for " + p);
    });
});

test("getIxIy(): round-trips through getLonLat() on a synthetic Polar Stereographic grid", function () {
    // None of this project's 21 real sample domains use Polar
    // Stereographic (TypeOfProjection 20), so there is no real .grib2
    // fixture to parse here - this builds a bare, otherwise-unused
    // grib2class instance and sets its Section-3 fields directly,
    // mirroring HRRR-like real-world parameters (see
    // _toPolarStereographic/_fromPolarStereographic just above/below
    // getLonLat/getIxIy in grib2class.js for the fields they read).
    var g = new grib2class({ numMembers: 1, log: false });
    g.TypeOfProjection = 20;
    g.Nx = 100;
    g.Ny = 100;
    g.Dx = 3000;
    g.Dy = 3000;
    g.La1 = 60;
    g.Lo1 = 230;
    g.LaD = 60;
    g.LoV = 250;
    g.PCF = 0;
    g.ScanX = 1;
    g.ScanY = 0;

    [[0, 0], [10, 20], [55, 77], [99, 99]].forEach(function (p) {
        var lonLat = g.getLonLat(p[0], p[1]);
        var back = g.getIxIy(lonLat[0], lonLat[1]);
        assert.ok(Math.abs(back[0] - p[0]) < 1e-6, "ix round trip for " + p);
        assert.ok(Math.abs(back[1] - p[1]) < 1e-6, "iy round trip for " + p);
    });
});

test("getIxIy(): round-trips through getLonLat() on a synthetic Polar Stereographic grid with PCF !== 0 (southern-hemisphere convention)", function () {
    // FIXED (2026-12): PCF !== 0 selects the "southern hemisphere"
    // pole-centering convention (h = -1, LoV -= 180 inside
    // _toPolarStereographic/_fromPolarStereographic). Unlike the PCF
    // === 0 case covered just above, _fromPolarStereographic used to
    // fail to correctly invert _toPolarStereographic here - instead of
    // recovering the original (ix, iy), it returned a reflection:
    // back[0] = CONST_X - ix, back[1] = CONST_Y - iy, for a constant
    // depending only on the grid. Root cause: the quadrant-
    // disambiguation step compared (lon + 180) % 360 against the
    // already h-shifted LoV using an un-wrapped difference, which
    // happened to coincide with the correct test only when h = 1. See
    // _fromPolarStereographic's own comment on the fix. Also fixed
    // identically in the sibling Java decoder
    // (grib2_solarchvision's Grib2Projection.getIxIy), where this exact
    // bug was found first.
    //
    // No real .grib2 fixture in this project's samples uses PCF !== 0
    // (every real Polar Stereographic domain - REFS-AK - has PCF = 0),
    // so this is a synthetic grid, same as the PCF === 0 test above.
    var g = new grib2class({ numMembers: 1, log: false });
    g.TypeOfProjection = 20;
    g.Nx = 100;
    g.Ny = 100;
    g.Dx = 3000;
    g.Dy = 3000;
    g.La1 = 60;
    g.Lo1 = 230;
    g.LaD = 60;
    g.LoV = 250;
    g.PCF = 1;
    g.ScanX = 1;
    g.ScanY = 0;

    [[0, 0], [10, 20], [55, 77], [99, 99]].forEach(function (p) {
        var lonLat = g.getLonLat(p[0], p[1]);
        var back = g.getIxIy(lonLat[0], lonLat[1]);
        assert.ok(Math.abs(back[0] - p[0]) < 1e-6, "ix round trip for " + p);
        assert.ok(Math.abs(back[1] - p[1]) < 1e-6, "iy round trip for " + p);
    });
});

test("getValue(): nearest and bilinear both return the exact decoded value at a real grid vertex (GFS)", function () {
    var g = parseSample(GFS);
    var ix = 100;
    var iy = 50;
    var lonLat = g.getLonLat(ix, iy);
    var expected = g.DataValues[0][iy * g.Nx + ix];

    assert.equal(g.getValue(lonLat[0], lonLat[1], { method: "nearest" }), expected);
    assert.ok(Math.abs(g.getValue(lonLat[0], lonLat[1], { method: "bilinear" }) - expected) < 1e-3);
    assert.ok(Math.abs(g.getValue(lonLat[0], lonLat[1]) - expected) < 1e-3); // bilinear is the default
});

test("getValue(): bilinear blends the 4 surrounding vertices at a fractional point (GFS)", function () {
    var g = parseSample(GFS);
    var ix0 = 200;
    var iy0 = 80;
    var v00 = g.DataValues[0][iy0 * g.Nx + ix0];
    var v10 = g.DataValues[0][iy0 * g.Nx + ix0 + 1];
    var v01 = g.DataValues[0][(iy0 + 1) * g.Nx + ix0];
    var v11 = g.DataValues[0][(iy0 + 1) * g.Nx + ix0 + 1];

    // Exact midpoint between the 4 corners - fracX = fracY = 0.5, so the
    // expected bilinear blend is just their plain average.
    var midLonLat0 = g.getLonLat(ix0, iy0);
    var midLonLat1 = g.getLonLat(ix0 + 1, iy0 + 1);
    var midLon = (midLonLat0[0] + midLonLat1[0]) / 2;
    var midLat = (midLonLat0[1] + midLonLat1[1]) / 2;

    var expected = (v00 + v10 + v01 + v11) / 4;
    var actual = g.getValue(midLon, midLat, { method: "bilinear" });
    assert.ok(Math.abs(actual - expected) < 1e-3, "expected " + expected + ", got " + actual);
});

test("getValue(): returns undefined outside the grid", function () {
    var g = parseSample(GFS);
    assert.equal(g.getValue(0, 95), undefined); // GFS only covers -90..90
});

test("getValue(): returns undefined at a masked/undefined grid point, nearest and bilinear alike", function () {
    var g = parseSample(GFS);
    var ix = 300;
    var iy = 150;
    g.DataValues[0][iy * g.Nx + ix] = NaN; // simulate a bitmap-masked point

    var lonLat = g.getLonLat(ix, iy);
    assert.equal(g.getValue(lonLat[0], lonLat[1], { method: "nearest" }), undefined);

    // Bilinear also refuses once any one of its 4 corners is masked -
    // check from a point just off that vertex, so the vertex is one of
    // the 4 bilinear corners rather than being snapped to directly.
    var nearby = g.getLonLat(ix - 1, iy - 1);
    var fracPoint = [(lonLat[0] + nearby[0]) / 2, (lonLat[1] + nearby[1]) / 2];
    assert.equal(g.getValue(fracPoint[0], fracPoint[1], { method: "bilinear" }), undefined);
});

test("getValue(): honors the member option on a multi-member grid", function () {
    var g = parseSample(GFS);
    // Fabricate a second member with different values, since GFS's own
    // sample file only has one - getValue()'s member option just indexes
    // DataValues, so this is a faithful test of that indexing.
    g.DataValues[1] = new Float64Array(g.DataValues[0].length);
    for (var i = 0; i < g.DataValues[0].length; i++) g.DataValues[1][i] = g.DataValues[0][i] + 1000;

    var lonLat = g.getLonLat(10, 10);
    var v0 = g.getValue(lonLat[0], lonLat[1], { member: 0, method: "nearest" });
    var v1 = g.getValue(lonLat[0], lonLat[1], { member: 1, method: "nearest" });
    assert.ok(Math.abs(v1 - v0 - 1000) < 1e-3);
});

// method: "circular" - for a 0-360 angle (e.g. wind direction), where
// plain bilinear blending gets the 0/360 wraparound backwards (averaging
// 350 and 10 gives 180, not ~0). See demo/render.js's own
// isCircularDirectionVariable for which parameters this applies to.

test("getValue(): circular averages 350/10 toward 0/360, not toward 180 like plain bilinear would", function () {
    var g = parseSample(GFS);
    var ix0 = 200;
    var iy0 = 80;
    g.DataValues[0][iy0 * g.Nx + ix0] = 350;
    g.DataValues[0][iy0 * g.Nx + ix0 + 1] = 10;
    g.DataValues[0][(iy0 + 1) * g.Nx + ix0] = 350;
    g.DataValues[0][(iy0 + 1) * g.Nx + ix0 + 1] = 10;

    var midLonLat0 = g.getLonLat(ix0, iy0);
    var midLonLat1 = g.getLonLat(ix0 + 1, iy0 + 1);
    var midLon = (midLonLat0[0] + midLonLat1[0]) / 2;
    var midLat = (midLonLat0[1] + midLonLat1[1]) / 2;

    var circular = g.getValue(midLon, midLat, { method: "circular" });
    var plain = g.getValue(midLon, midLat, { method: "bilinear" });
    var distFromNorth = Math.min(circular, 360 - circular);

    assert.ok(distFromNorth < 1e-3, "circular result " + circular + " should be ~0/360");
    assert.ok(Math.abs(plain - 180) < 1e-3, "plain bilinear should still (wrongly) give ~180");
});

test("getValue(): circular matches plain bilinear away from the 0/360 seam", function () {
    var g = parseSample(GFS);
    var ix0 = 200;
    var iy0 = 80;
    g.DataValues[0][iy0 * g.Nx + ix0] = 80;
    g.DataValues[0][iy0 * g.Nx + ix0 + 1] = 100;
    g.DataValues[0][(iy0 + 1) * g.Nx + ix0] = 80;
    g.DataValues[0][(iy0 + 1) * g.Nx + ix0 + 1] = 100;

    var midLonLat0 = g.getLonLat(ix0, iy0);
    var midLonLat1 = g.getLonLat(ix0 + 1, iy0 + 1);
    var midLon = (midLonLat0[0] + midLonLat1[0]) / 2;
    var midLat = (midLonLat0[1] + midLonLat1[1]) / 2;

    var circular = g.getValue(midLon, midLat, { method: "circular" });
    assert.ok(Math.abs(circular - 90) < 0.1, "expected ~90, got " + circular);
});

test("getValue(): circular returns undefined at a masked/undefined grid point", function () {
    var g = parseSample(GFS);
    var ix = 300;
    var iy = 150;
    g.DataValues[0][iy * g.Nx + ix] = NaN;

    var lonLat = g.getLonLat(ix, iy);
    var nearby = g.getLonLat(ix - 1, iy - 1);
    var fracPoint = [(lonLat[0] + nearby[0]) / 2, (lonLat[1] + nearby[1]) / 2];
    assert.equal(g.getValue(fracPoint[0], fracPoint[1], { method: "circular" }), undefined);
});
