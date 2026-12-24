"use strict";

// ringSamples.js is a JSON port of grib2_solarchvision's own station
// sampling export (App.exportRunSamplesXML / Grib2RingSelection /
// Grib2Geodesy) - see ringSamples.js's own header comment for the full
// km/ring semantics this ports unchanged. Two kinds of coverage here:
//
//  1. The geodesy helpers (distanceKm/destinationPoint/bearingBetween),
//     checked against the exact same independently-known reference
//     values grib2_solarchvision's own Grib2GeodesyTest.java uses (a
//     known ~111.1 km-per-degree equatorial longitude spacing,
//     destinationPoint/bearingBetween checked as inverses of each
//     other) - not re-derived here, deliberately kept numerically
//     comparable to that file.
//  2. ringPointCount/wantsRing1/wantsRing2, checked against
//     Grib2RingSelection.java's own doc-comment table.
//  3. A full ringSamples() integration run against a real sample file
//     (GFS - TypeOfProjection 0, no jpeg2000/png decoder needed, fully
//     populated DataValues - see getValueAndIxIy.test.js's own comment
//     on why GFS is convenient for this), covering both the "station
//     lands exactly on a grid vertex" (snapped) and "station lands
//     between grid vertices" (bilinear) branches, and all three km
//     regimes (0, -1, >0).

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var grib2class = require("../grib2class.js");
var ringSamples = require("../ringSamples.js");

var EPS = 1e-4;

test("distanceKm(): same point is zero", function () {
    assert.equal(ringSamples.distanceKm(45, 45, 45, 45), 0);
});

test("distanceKm(): one equatorial degree is about 111.1 km", function () {
    var d = ringSamples.distanceKm(0, 0, 1, 0);
    assert.ok(Math.abs(d - 111.13) < 0.1, "got " + d);
});

test("destinationPoint(): due east, one equatorial degree", function () {
    var oneDegKm = (2 * Math.PI * ringSamples.EARTH_RADIUS_KM) / 360;
    var dest = ringSamples.destinationPoint(0, 0, 90, oneDegKm);
    assert.ok(Math.abs(dest[0] - 1.0) < EPS);
    assert.ok(Math.abs(dest[1] - 0.0) < 1e-5);
});

test("destinationPoint(): due north, one equatorial degree", function () {
    var oneDegKm = (2 * Math.PI * ringSamples.EARTH_RADIUS_KM) / 360;
    var dest = ringSamples.destinationPoint(10, 0, 0, oneDegKm);
    assert.ok(Math.abs(dest[0] - 10.0) < EPS);
    assert.ok(Math.abs(dest[1] - 1.0) < EPS);
});

test("bearingBetween(): inverse of destinationPoint, due east", function () {
    var oneDegKm = (2 * Math.PI * ringSamples.EARTH_RADIUS_KM) / 360;
    var dest = ringSamples.destinationPoint(0, 0, 90, oneDegKm);
    assert.ok(Math.abs(ringSamples.bearingBetween(0, 0, dest[0], dest[1]) - 90) < EPS);
});

test("bearingBetween(): inverse of destinationPoint, due north", function () {
    var oneDegKm = (2 * Math.PI * ringSamples.EARTH_RADIUS_KM) / 360;
    var dest = ringSamples.destinationPoint(10, 0, 0, oneDegKm);
    assert.ok(Math.abs(ringSamples.bearingBetween(10, 0, dest[0], dest[1]) - 0) < EPS);
});

test("round trip: destinationPoint then distanceKm recovers the original distance", function () {
    var dest = ringSamples.destinationPoint(-79.4, 43.7, 230, 50);
    var roundTripDist = ringSamples.distanceKm(-79.4, 43.7, dest[0], dest[1]);
    assert.ok(Math.abs(roundTripDist - 50) < 0.01, "got " + roundTripDist);
});

test("ring selection: km table matches Grib2RingSelection.java", function () {
    // km === 0 -> ring0 only
    assert.equal(ringSamples.wantsRing1(0), false);
    assert.equal(ringSamples.wantsRing2(0, false), false);
    assert.equal(ringSamples.ringPointCount(0, false), 1);

    // km === -1 -> ring0+ring1, never ring2, regardless of ensemble
    assert.equal(ringSamples.wantsRing1(-1), true);
    assert.equal(ringSamples.wantsRing2(-1, false), false);
    assert.equal(ringSamples.wantsRing2(-1, true), false);
    assert.equal(ringSamples.ringPointCount(-1, false), 5);
    assert.equal(ringSamples.ringPointCount(-1, true), 5);

    // any other km < 0 -> behaves like km === 0
    assert.equal(ringSamples.wantsRing1(-5), false);
    assert.equal(ringSamples.ringPointCount(-5, false), 1);

    // km > 0, ensemble -> ring0+ring1 (ring2 capped off)
    assert.equal(ringSamples.wantsRing1(10), true);
    assert.equal(ringSamples.wantsRing2(10, true), false);
    assert.equal(ringSamples.ringPointCount(10, true), 5);

    // km > 0, deterministic -> ring0+ring1+ring2
    assert.equal(ringSamples.wantsRing2(10, false), true);
    assert.equal(ringSamples.ringPointCount(10, false), 13);
});

function loadSample (name) {
    return fs.readFileSync(path.join(__dirname, "grib2_samples", name + ".grib2"));
}

function parseGfs () {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(loadSample("GFS"));
    return g;
}

test("ringSamples(): km=0 on a grid-aligned station returns only the snapped ring0 point", function () {
    var g = parseGfs();
    var lonLat = g.getLonLat(100, 50);
    var expectedValue = g.DataValues[0][50 * g.Nx + 100];

    var result = ringSamples(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 });

    assert.equal(result.name, "Test Station");
    assert.equal(result.samples.length, 1);
    assert.equal(result.samples[0].distRing, 0);
    assert.equal(result.samples[0].snapped, true);
    assert.ok(Math.abs(result.samples[0].value - expectedValue) < 1e-3);
    assert.ok(result.samples[0].distKm < 1e-6);
    assert.equal(result.samples[0].distAngle, undefined); // never reported for ring0
});

test("ringSamples(): km=-1 on a grid-aligned station adds ring1's 4 cardinal neighbors, never ring2", function () {
    var g = parseGfs();
    // Away from the poles (iy=300 is lat ~15deg on GFS's 0.25deg grid),
    // so east/west grid spacing in km isn't squeezed down by a cos(lat)
    // factor the way it would be near iy=50's lat ~77.5deg.
    var lonLat = g.getLonLat(400, 300);

    var result = ringSamples(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: -1 });

    assert.equal(result.samples.length, 5); // ring0 + 4 ring1 points
    var ring0 = result.samples.filter(function (s) {
        return s.distRing === 0;
    });
    var ring1 = result.samples.filter(function (s) {
        return s.distRing === 1;
    });
    var ring2 = result.samples.filter(function (s) {
        return s.distRing === 2;
    });
    assert.equal(ring0.length, 1);
    assert.equal(ring1.length, 4);
    assert.equal(ring2.length, 0);

    // ring1 points are the 4 grid-adjacent vertices - each one cell away
    // on GFS's 0.25deg grid, so ~0.25*111.1 =~ 27.8 km (at this
    // latitude, a little less in the east/west direction).
    ring1.forEach(function (s) {
        assert.ok(s.distKm > 10 && s.distKm < 30, "ring1 distKm out of expected range: " + s.distKm);
        assert.ok(typeof s.distAngle === "number");
    });
});

test("ringSamples(): km>0 deterministic adds ring2's 8 true-circle points at the requested radius", function () {
    var g = parseGfs();
    var lonLat = g.getLonLat(400, 300); // away from poles, so east/west distances aren't degenerate
    var km = 50;

    var result = ringSamples(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: km });

    var ring2 = result.samples.filter(function (s) {
        return s.distRing === 2;
    });
    assert.equal(ring2.length, 8, "GFS is not ensemble, so all 8 ring2 points should be present");

    // Each ring2 point is snapped to its nearest grid vertex after being
    // placed at the true requested km distance, so its own distKm won't
    // be exactly 50 - but it should be close, within a bit more than
    // half a grid cell's worth of slack (~0.25deg =~ 27km diagonal
    // worst case, generously bounded here).
    ring2.forEach(function (s) {
        assert.ok(Math.abs(s.distKm - km) < 20, "ring2 distKm too far from requested " + km + ": " + s.distKm);
    });
});

test("ringSamples(): km>0 on an ensemble grid caps out at ring0+ring1, never ring2", function () {
    var g = parseGfs();
    g.DataValues[1] = g.DataValues[0]; // fabricate a 2nd member purely to make isEnsemble true
    var lonLat = g.getLonLat(100, 50);

    var result = ringSamples(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 50 });

    var ring2 = result.samples.filter(function (s) {
        return s.distRing === 2;
    });
    assert.equal(ring2.length, 0);
    // 2 members x (ring0 + ring1's 4) = 10 samples total.
    assert.equal(result.samples.length, 10);
    assert.deepEqual(result.samples.map(function (s) {
        return s.member;
    }).sort(), [0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
});

test("ringSamples(): a station between grid vertices uses bilinear ring0 and the 4 surrounding corners as ring1", function () {
    var g = parseGfs();
    var c0 = g.getLonLat(100, 50);
    var c1 = g.getLonLat(101, 51);
    var midLon = (c0[0] + c1[0]) / 2;
    var midLat = (c0[1] + c1[1]) / 2;

    var result = ringSamples(g, { name: "Midpoint Station", lon: midLon, lat: midLat, km: -1 });

    var ring0 = result.samples.filter(function (s) {
        return s.distRing === 0;
    })[0];
    assert.equal(ring0.snapped, undefined); // only the snapped branch sets this
    assert.equal(ring0.lon, midLon); // interpolated ring0 reports the requested point itself, not a vertex
    assert.equal(ring0.lat, midLat);
    assert.ok(Math.abs(ring0.distKm) < 1e-6);

    var expectedRing0 = g.getValue(midLon, midLat, { method: "bilinear" });
    assert.ok(Math.abs(ring0.value - expectedRing0) < 1e-3);

    var ring1 = result.samples.filter(function (s) {
        return s.distRing === 1;
    });
    assert.equal(ring1.length, 4); // the 4 corners ring0 interpolated from
});

test("ringSamples(): a station off the grid entirely returns no samples", function () {
    var g = parseGfs();
    var result = ringSamples(g, { name: "Off grid", lon: 0, lat: 95, km: 0 }); // GFS only covers -90..90
    assert.equal(result.samples.length, 0);
});

// isCategoricalVariable/isCircularDirectionVariable: same strings
// demo/render.js's own functions of the same name are tested against
// (confirmed via grep against App.java/info.js at the time this was
// written) - kept in sync with those, not re-derived independently.

test("isCategoricalVariable(): true for a code-table unit", function () {
    assert.equal(ringSamples.isCategoricalVariable({ ParameterNameAndUnit: "Categorical Rain(Code table 4.222)" }), true);
});

test("isCategoricalVariable(): false for a physical unit", function () {
    assert.equal(ringSamples.isCategoricalVariable({ ParameterNameAndUnit: "Temperature(K)" }), false);
});

test("isCircularDirectionVariable(): true for wind direction", function () {
    assert.equal(ringSamples.isCircularDirectionVariable({ ParameterNameAndUnit: "Wind Direction (from which blowing)(true)" }), true);
});

test("isCircularDirectionVariable(): false for a directional width (right name, wrong unit)", function () {
    assert.equal(ringSamples.isCircularDirectionVariable({ ParameterNameAndUnit: "Wave Directional Width(-)" }), false);
});

test("isCircularDirectionVariable(): false for a coordinate in degrees (right unit, wrong name)", function () {
    assert.equal(ringSamples.isCircularDirectionVariable({ ParameterNameAndUnit: "Latitude of Presure Point(deg)" }), false);
});

test("isCircularDirectionVariable(): false for a temperature trend (contains \"degree\" but isn't a plain degree unit)", function () {
    assert.equal(ringSamples.isCircularDirectionVariable({ ParameterNameAndUnit: "Surface Temperature Trend(degree per day)" }), false);
});

// Integration: ring0 selection actually branches on these, via a
// fabricated ParameterNameAndUnit (GFS's own real parameter is an
// ordinary physical field, so this overrides it the same way
// getValueAndIxIy.test.js's own circular tests fabricate corner values).

test("ringSamples(): categorical field uses nearest-corner ring0, not bilinear", function () {
    var g = parseGfs();
    g.meta.ParameterNumberByProductDisciplineAndParameterCategory = "Categorical Rain(Code table 4.222)";
    var c0 = g.getLonLat(100, 50);
    var c1 = g.getLonLat(101, 51);
    g.DataValues[0][50 * g.Nx + 100] = 2;
    g.DataValues[0][50 * g.Nx + 101] = 3;
    g.DataValues[0][51 * g.Nx + 100] = 2;
    g.DataValues[0][51 * g.Nx + 101] = 3;

    // Closer to (100, 50)/(100, 51) than to the ix=101 column.
    var lon = c0[0] + (c1[0] - c0[0]) * 0.1;
    var lat = c0[1] + (c1[1] - c0[1]) * 0.5;

    var result = ringSamples(g, { name: "Cat Station", lon: lon, lat: lat, km: 0 });
    var ring0 = result.samples[0];
    assert.equal(ring0.value, 2); // the nearest corner's raw value, not e.g. 2.1
    assert.equal(ring0.snapped, undefined);
});

test("ringSamples(): circular-direction field uses circular-mean ring0, not plain bilinear", function () {
    var g = parseGfs();
    g.meta.ParameterNumberByProductDisciplineAndParameterCategory = "Wind Direction (from which blowing)(true)";
    var c0 = g.getLonLat(100, 50);
    var c1 = g.getLonLat(101, 51);
    g.DataValues[0][50 * g.Nx + 100] = 350;
    g.DataValues[0][50 * g.Nx + 101] = 10;
    g.DataValues[0][51 * g.Nx + 100] = 350;
    g.DataValues[0][51 * g.Nx + 101] = 10;

    var midLon = (c0[0] + c1[0]) / 2;
    var midLat = (c0[1] + c1[1]) / 2;

    var result = ringSamples(g, { name: "Wind Station", lon: midLon, lat: midLat, km: 0 });
    var ring0 = result.samples[0];
    var distFromNorth = Math.min(ring0.value, 360 - ring0.value);
    assert.ok(distFromNorth < 1e-3, "expected ~0/360, got " + ring0.value);
});
