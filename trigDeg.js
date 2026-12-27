"use strict";

// Degree-based trig helpers shared by grib2class.js (projection math),
// ringSamples.js (great-circle distance/bearing) and windDerive.js
// (wind-vector rotation) - all three need the same handful of
// sin/cos/tan/asin/atan/atan2 wrappers taking/returning degrees instead
// of radians, so they live here once instead of as three separate
// copies. A leaf module on purpose: no requires of its own, so nothing
// that pulls this in needs to worry about require ordering or cycles.

function asinDeg (a) {
    return ((Math.asin(a)) * 180 / Math.PI);
}

function atanDeg (a) {
    return ((Math.atan(a)) * 180 / Math.PI);
}

function atan2Deg (a, b) {
    return ((Math.atan2(a, b)) * 180 / Math.PI);
}

function sinDeg (a) {
    return Math.sin(a * Math.PI / 180);
}

function cosDeg (a) {
    return Math.cos(a * Math.PI / 180);
}

function tanDeg (a) {
    return Math.tan(a * Math.PI / 180);
}

module.exports = {
    asinDeg: asinDeg,
    atanDeg: atanDeg,
    atan2Deg: atan2Deg,
    sinDeg: sinDeg,
    cosDeg: cosDeg,
    tanDeg: tanDeg
};
