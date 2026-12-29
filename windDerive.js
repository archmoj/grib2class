"use strict";

// Derives wind speed/direction from a decoded grib2class windU/windV
// pair, the same way grib2_solarchvision's App.java does it - windspd/
// winddir are never fetched as their own GRIB2 message, only derived
// from windU+windV post-decode.
//
// Ported from App.java + Grib2Geodesy.java's atan2Ang/bearingBetween.

var trigDeg = require("./trigDeg.js");
var sinAng = trigDeg.sinDeg;
var cosAng = trigDeg.cosDeg;
var atan2Ang = trigDeg.atan2Deg;

// Shared with ringSamples.js rather than a second copy here.
var bearingBetween = require("./ringSamples.js").bearingBetween;

// True when Section 3's "Resolution and component flags" byte says u/v
// are resolved relative to the grid's own x/y axes, not true east/north.
// Read per message, never assumed from the domain name.
function windVectorsAreGridRelative (grid) {
    return grid.Flag_BitNumbers.substring(4, 5) === "1";
}

// Rotates a wind vector from grid-relative to earth-relative at grid
// point (ix, iy), only meaningful when windVectorsAreGridRelative() is
// true. Takes one small step in +iy and measures its true compass
// bearing, which is the angle between the grid's local north and true
// north at this point for any projection - no per-projection
// special-casing needed, and it comes out at ~0 on a plain lat-lon grid.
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

// Returns { speed, direction } for raw decoded u/v at grid point (ix, iy):
// speed in m/s, direction in degrees (0-360, meteorological convention -
// the direction the wind is blowing FROM). Rotates grid-relative
// components to earth-relative first when needed.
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
