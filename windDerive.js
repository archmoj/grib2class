"use strict";

// Derives wind speed/direction from a decoded grib2class windU/windV
// pair, the same way grib2_solarchvision's own App.java does it
// (windVectorsAreGridRelative() / gridRelativeToEarthRelativeWind() /
// the WIND_SPEED/WIND_DIR formulas right after them) - windspd/winddir
// are never fetched as their own GRIB2 message (see fetchLinks.js's own
// header comment), only ever derived from windU+windV post-decode.
//
// Ported 1:1 from App.java + Grib2Geodesy.java's atan2Ang/bearingBetween,
// using grib2class's own already-decoded grid.getLonLat(ix, iy) and
// grid.Flag_BitNumbers in place of App.java's getLonLat()/
// gridResolutionAndComponentFlags - both already carry the exact same
// 8-bit "Resolution and component flags" string (bit index 4, 0-based
// from the left) App.java reads, confirmed by grib2class.js's own use of
// Flag_BitNumbers.substring(4, 5) alongside ResolutionAndComponentFlags.

// sinAng/cosAng/atan2Ang are just sinDeg/cosDeg/atan2Deg under the
// names Grib2Geodesy.java itself uses - kept as local aliases (rather
// than renaming every call site below to the trigDeg.js names) so this
// file still reads next to the Java source it was ported from; the
// implementations themselves now live in trigDeg.js, shared with
// grib2class.js and ringSamples.js rather than redefined here.
var trigDeg = require("./trigDeg.js");
var sinAng = trigDeg.sinDeg;
var cosAng = trigDeg.cosDeg;
var atan2Ang = trigDeg.atan2Deg;

// bearingBetween() itself (compass bearing, 0-360, 0 = north, from
// (lon1, lat1) toward (lon2, lat2)) is the exact same formula
// ringSamples.js already has and already publishes - reused from there
// rather than kept as a second copy here. Not re-exported under
// windDerive too: one public home for it (ringSamples.bearingBetween)
// is enough, and gridRelativeToEarthRelativeWind below is the only
// caller in this file.
var bearingBetween = require("./ringSamples.js").bearingBetween;

// True when this message's own Section 3 "Resolution and component
// flags" byte says u/v wind components are resolved relative to the
// grid's own x/y axes rather than already relative to true east/north.
// Read per message (grid.Flag_BitNumbers), never assumed from the
// domain name - mirrors App.java's own windVectorsAreGridRelative()
// comment on why (SpotWX/NAEFS checks showed domain name isn't a
// reliable predictor of this).
function windVectorsAreGridRelative (grid) {
    return grid.Flag_BitNumbers.substring(4, 5) === "1";
}

// Rotates a wind vector from grid-relative (u along the grid's local
// "increasing x" axis, v along its local "increasing y" axis) to
// earth-relative (u along true east, v along true north), at grid point
// (ix, iy). Only meaningful - and only ever needed - when
// windVectorsAreGridRelative(grid) is true for this grid. Mirrors
// App.java's gridRelativeToEarthRelativeWind(): takes one small step in
// the +iy direction and measures the true compass bearing of that step,
// which is exactly the angle between the grid's local north (+y) axis
// and true north at this point for any projection grid2class supports -
// so this one generic formula needs no per-projection special-casing,
// and naturally comes out at ~0 on a plain (unrotated) lat-lon grid.
function gridRelativeToEarthRelativeWind (grid, ix, iy, u, v) {
    var step = 0.01;
    var p0 = grid.getLonLat(ix, iy);
    var p1 = grid.getLonLat(ix, iy + step);

    var theta = bearingBetween(p0[0], p0[1], p1[0], p1[1]);

    return [
        u * cosAng(theta) + v * sinAng(theta),
        -u * sinAng(theta) + v * cosAng(theta)
    ];
}

// Given the grid a decoded (u, v) sample came from (for the resolution-
// and-component-flags check and, if needed, the rotation) and that
// sample's raw decoded u/v at grid point (ix, iy), returns
// { speed, direction }:
// speed in m/s, direction in degrees (0-360, meteorological convention -
// the direction the wind is blowing FROM, clockwise from true north).
// Rotates grid-relative components to earth-relative first when needed,
// exactly mirroring the windVectorsAreGridRelative()-gated rotation in
// App.java's own wind post-processing step.
function deriveWindSpeedDirection (grid, ix, iy, u, v) {
    if (windVectorsAreGridRelative(grid)) {
        var earthWind = gridRelativeToEarthRelativeWind(grid, ix, iy, u, v);
        u = earthWind[0];
        v = earthWind[1];
    }

    var speed = Math.sqrt(u * u + v * v);
    var direction = (atan2Ang(-u, -v) + 360) % 360;

    return { speed: speed, direction: direction };
}

module.exports = {
    windVectorsAreGridRelative: windVectorsAreGridRelative,
    gridRelativeToEarthRelativeWind: gridRelativeToEarthRelativeWind,
    deriveWindSpeedDirection: deriveWindSpeedDirection
};
