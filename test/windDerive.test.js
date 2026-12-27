"use strict";

// Tests windDerive.js - the pure wind grid-relative-to-earth-relative
// rotation + speed/direction derivation ported from grib2_solarchvision's
// own App.java (windVectorsAreGridRelative()/gridRelativeToEarthRelativeWind()
// + the WIND_SPEED/WIND_DIR atan2 formulas - see windDerive.js's own header
// comment). Two layers of coverage:
//
// 1. Synthetic-grid cases (no fixture needed) - exercise the rotation math
//    directly against hand-worked expected values: a plain unrotated grid
//    (rotation should be a no-op), a 90-degree-rotated grid (rotation
//    should swap/negate components predictably), and a grid whose
//    Resolution-and-component-flags bit says vectors are already
//    earth-relative (rotation must be skipped entirely).
//
// 2. A real-world ground-truth regression, against 4 real GRIB2 files
//    downloaded live from CMC's MSC Datamart (dd.weather.gc.ca) for the
//    same HRDPS run (2026-12-26 12Z, forecast hour 006): UGRD_AGL-10m,
//    VGRD_AGL-10m, and - confirmed to exist as their own published
//    fields on this domain, which grib2_solarchvision's own App.java
//    never actually fetches (see fetchLinks.js's header and
//    scripts/renderAllDomains.js, which always derive instead) -
//    WIND_AGL-10m and WDIR_AGL-10m. This is the first test in this
//    project to check windDerive.js's rotation against real, independently-
//    produced wind data rather than only against itself: deriving speed/
//    direction from UGRD/VGRD and comparing point-for-point (all
//    2540x1290 = 3,276,600 grid points, not a sample - the same
//    full-grid-not-partial philosophy parseIntegration.test.js's own
//    comment explains) against CMC's own published WIND/WDIR confirms
//    the rotation and the "blowing from" direction convention both match
//    CMC's own convention, not just grib2_solarchvision's internal
//    self-consistency.
//
//    HRDPS's grid (RLatLon0.0225, TypeOfProjection 1 - rotated lat-lon,
//    Flag_BitNumbers bit 4 = "1" i.e. genuinely grid-relative) makes this
//    a real test of the rotation, not a vacuous one: on a plain
//    (unrotated) lat-lon grid the rotation angle is ~0 everywhere and a
//    broken rotation could go undetected.
//
//    Tolerances below are sized from the actual measured error
//    distribution (see this file's own comment above the assertions):
//    residual error here is consistent with GRIB2 packing/quantization
//    noise between two independently-encoded fields, not a rotation or
//    convention mismatch, and direction is mathematically underdetermined
//    at near-zero wind speed (two independently-rounded near-zero vectors
//    can differ in angle by up to 180 degrees) - which is why the
//    direction tolerance is checked only where the natively-published
//    WIND speed is at least 1 m/s.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var grib2class = require("../grib2class.js");
var countGribMessages = require("../countGribMessages.js");
var windDerive = require("../windDerive.js");

function loadFixture (name) {
    return fs.readFileSync(path.join(__dirname, "grib2_samples", name + ".grib2"));
}

function decodeFixture (name) {
    var buf = loadFixture(name);
    var numMembers = countGribMessages(buf);
    var g = new grib2class({ numMembers: numMembers, log: false, jpeg2000decoder: grib2class.jpeg2000decoder });
    g.parse(buf);
    return g;
}

// ---------------------------------------------------------------------
// 1. Synthetic-grid cases
// ---------------------------------------------------------------------

test("bearingBetween(): due north/east/south/west steps", function () {
  // A small step due north should bear ~0; due east ~90; due south ~180;
  // due west ~270. Using a point away from the poles/dateline keeps the
  // geometry simple to hand-check.
    var lon = -79.0; var lat = 43.0;
    var eps = 0.001;
    assert.ok(Math.abs(windDerive.bearingBetween(lon, lat, lon, lat + eps) - 0) < 0.5, "due north ~0");
    assert.ok(Math.abs(windDerive.bearingBetween(lon, lat, lon + eps, lat) - 90) < 0.5, "due east ~90");
    assert.ok(Math.abs(windDerive.bearingBetween(lon, lat, lon, lat - eps) - 180) < 0.5, "due south ~180");
    assert.ok(Math.abs(windDerive.bearingBetween(lon, lat, lon - eps, lat) - 270) < 0.5, "due west ~270");
});

test("windVectorsAreGridRelative(): reads Flag_BitNumbers bit 4", function () {
    assert.equal(windDerive.windVectorsAreGridRelative({ Flag_BitNumbers: "00000000" }), false);
    assert.equal(windDerive.windVectorsAreGridRelative({ Flag_BitNumbers: "00001000" }), true);
  // Only bit 4 (0-based from the left) matters - a "1" anywhere else
  // must not trip this.
    assert.equal(windDerive.windVectorsAreGridRelative({ Flag_BitNumbers: "11110111" }), false);
});

test("gridRelativeToEarthRelativeWind(): unrotated grid is a no-op (local +y axis already points true north)", function () {
  // A synthetic plain lat-lon grid: stepping in +iy moves straight north,
  // so the grid's own local "up" axis already coincides with true north
  // everywhere - the rotation angle should come out ~0 and u/v pass
  // through unchanged.
    var grid = {
        getLonLat: function (ix, iy) {
            return [-79.0 + ix * 0.1, 43.0 + iy * 0.1];
        }
    };
    var result = windDerive.gridRelativeToEarthRelativeWind(grid, 5, 5, 3, 4);
    assert.ok(Math.abs(result[0] - 3) < 1e-3, "u unchanged, got " + result[0]);
    assert.ok(Math.abs(result[1] - 4) < 1e-3, "v unchanged, got " + result[1]);
});

test("gridRelativeToEarthRelativeWind(): grid rotated 90 degrees swaps components", function () {
  // A synthetic grid whose local +y axis points true EAST instead of
  // north (stepping +iy moves east, not north) - a 90-degree rotation.
  // Grid-relative (u=1, v=0) [along local +x, i.e. local "north" here
  // since +y is east and +x must be -north for a right-handed grid] -
  // rather than hand-reason the handedness, this checks the one
  // unambiguous case: grid-relative (u=0, v=1) ("local north", i.e.
  // along +y) must rotate to earth-relative (u=+1 east, v=0 north),
  // since the grid's +y axis itself points true east.
    var grid = {
        getLonLat: function (ix, iy) {
            return [-79.0 + iy * 0.1, 43.0];
        }
    };
    var result = windDerive.gridRelativeToEarthRelativeWind(grid, 5, 5, 0, 1);
    assert.ok(Math.abs(result[0] - 1) < 1e-2, "rotates to eastward u, got " + result[0]);
    assert.ok(Math.abs(result[1] - 0) < 1e-2, "rotates to zero v, got " + result[1]);
});

test("deriveWindSpeedDirection(): flag-off grid skips rotation entirely (already earth-relative)", function () {
  // Flag_BitNumbers says NOT grid-relative, so even a grid whose
  // getLonLat() would imply a 90-degree rotation must be ignored -
  // u/v are taken as earth-relative as-is.
    var grid = {
        Flag_BitNumbers: "00000000",
        getLonLat: function (ix, iy) {
            return [-79.0 + iy * 0.1, 43.0];
        } // would imply rotation if read
    };
    var result = windDerive.deriveWindSpeedDirection(grid, 5, 5, 0, 5);
  // u=0 (east), v=5 (north) earth-relative -> blowing toward north ->
  // meteorological "blowing FROM" direction is due south, 180 degrees.
    assert.ok(Math.abs(result.speed - 5) < 1e-6, "speed = |v| = 5, got " + result.speed);
    assert.ok(Math.abs(result.direction - 180) < 1e-6, "blowing from the south (180), got " + result.direction);
});

test("deriveWindSpeedDirection(): meteorological 'blowing from' convention on a flag-off grid", function () {
    var grid = { Flag_BitNumbers: "00000000", getLonLat: function () {
        return [0, 0];
    } };
  // Wind blowing FROM the north (southward, v = -5) reports direction 0.
    assert.ok(Math.abs(windDerive.deriveWindSpeedDirection(grid, 0, 0, 0, -5).direction - 0) < 1e-6);
  // Wind blowing FROM the east (westward, u = -5) reports direction 90.
    assert.ok(Math.abs(windDerive.deriveWindSpeedDirection(grid, 0, 0, -5, 0).direction - 90) < 1e-6);
});

// ---------------------------------------------------------------------
// 2. Real-world ground truth: HRDPS UGRD/VGRD derived vs. CMC's own
//    published WIND/WDIR, same run (2026-12-26 12Z, forecast hour 006)
// ---------------------------------------------------------------------

test("deriveWindSpeedDirection(): matches CMC's own published HRDPS WIND/WDIR across the full real grid", function () {
    var ugrd = decodeFixture("HRDPS-wind-verify-UGRD");
    var vgrd = decodeFixture("HRDPS-wind-verify-VGRD");
    var wind = decodeFixture("HRDPS-wind-verify-WIND");
    var wdir = decodeFixture("HRDPS-wind-verify-WDIR");

  // Sanity: all 4 fixtures are the same run/domain/grid, so every grid
  // must agree exactly on shape before comparing index-for-index.
    assert.equal(ugrd.Nx, 2540);
    assert.equal(ugrd.Ny, 1290);
    [vgrd, wind, wdir].forEach(function (g) {
        assert.equal(g.Nx, ugrd.Nx, "grid width must match across all 4 fixtures");
        assert.equal(g.Ny, ugrd.Ny, "grid height must match across all 4 fixtures");
    });

  // HRDPS is on a rotated lat-lon grid with genuinely grid-relative wind
  // components - if this ever flips (a CMC convention change, or this
  // fixture being swapped for a different domain by mistake), the
  // rotation below would be exercised vacuously. Guard that assumption
  // explicitly rather than letting the test silently stop meaning
  // anything.
    assert.equal(windDerive.windVectorsAreGridRelative(ugrd), true,
    "expected HRDPS's own wind components to be grid-relative (rotation must actually run for this test to be meaningful)");

    var Nx = ugrd.Nx; var Ny = ugrd.Ny;
    var uData = ugrd.DataValues[0];
    var vData = vgrd.DataValues[0];
    var windNative = wind.DataValues[0];
    var wdirNative = wdir.DataValues[0];

    var speedErrSum = 0; var speedErrCount = 0; var maxSpeedErr = 0;
    var dirErrSum = 0; var dirErrCount = 0; var maxDirErr = 0;

    for (var iy = 0; iy < Ny; iy++) {
        for (var ix = 0; ix < Nx; ix++) {
            var idx = iy * Nx + ix;
            var u = uData[idx]; var v = vData[idx];
            var wSpeedNative = windNative[idx]; var wDirNative = wdirNative[idx];

            if (!isFinite(u) || !isFinite(v) || !isFinite(wSpeedNative) || !isFinite(wDirNative)) continue;

            var derived = windDerive.deriveWindSpeedDirection(ugrd, ix, iy, u, v);

            var sErr = Math.abs(derived.speed - wSpeedNative);
            speedErrSum += sErr;
            speedErrCount++;
            if (sErr > maxSpeedErr) maxSpeedErr = sErr;

      // Direction is mathematically underdetermined at near-zero wind
      // speed (independently-rounded near-zero vectors can point almost
      // any way) - only meaningful, and only checked, where CMC's own
      // published speed is at least 1 m/s.
            if (wSpeedNative >= 1.0) {
                var dRaw = Math.abs(derived.direction - wDirNative);
                var dErr = Math.min(dRaw, 360 - dRaw); // circular distance
                dirErrSum += dErr;
                dirErrCount++;
                if (dErr > maxDirErr) maxDirErr = dErr;
            }
        }
    }

    assert.equal(speedErrCount, Nx * Ny, "every point should have been comparable (no unexpected NaNs)");
    assert.ok(dirErrCount > Nx * Ny * 0.9, "the vast majority of points should be >=1 m/s and direction-checkable");

    var meanSpeedErr = speedErrSum / speedErrCount;
    var meanDirErr = dirErrSum / dirErrCount;

  // Measured on this exact fixture set: mean speed error 0.009 m/s (max
  // 0.045 m/s), mean direction error 0.14 degrees (max dominated by a
  // single near-calm outlier, excluded above by the >=1 m/s gate).
  // Tolerances below are set a few times looser than that measurement,
  // to absorb floating-point/platform differences without masking a
  // real regression (e.g. a sign flip in the rotation, or reverting to
  // the "blowing toward" convention instead of "blowing from").
    assert.ok(meanSpeedErr < 0.05,
    "mean |derived - native WIND| speed error too high: " + meanSpeedErr.toFixed(4) + " m/s (max " + maxSpeedErr.toFixed(4) + " m/s)");
    assert.ok(maxSpeedErr < 0.5,
    "max |derived - native WIND| speed error too high: " + maxSpeedErr.toFixed(4) + " m/s");
    assert.ok(meanDirErr < 1.0,
    "mean circular direction error (where native speed >= 1 m/s) too high: " + meanDirErr.toFixed(4) + " deg (max " + maxDirErr.toFixed(4) + " deg)");
    assert.ok(maxDirErr < 10.0,
    "max circular direction error (where native speed >= 1 m/s) too high: " + maxDirErr.toFixed(4) + " deg");
});
