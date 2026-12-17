"use strict";

/* exported computeNormals */

// Port of solarchvision_bim's own NORMAL() (normal.pde) - same 9
// representative values from a set of samples, same math, just
// operating on one grid point's ensemble members instead of one
// climate variable's daily samples. Min/Max/Ave and the M25/M50/M75
// percentiles are the ordinary ones; midLow/middle/midHigh
// ("Leaning Low"/"Well-tempered"/"Leaning High" - SOLARCHVISION's
// own invented statistics, see normal.pde's own header comment for
// the full reasoning) are each a rank-weighted mean over every
// sorted value (an L-estimator - not a percentile, despite sitting
// next to M25/M50/M75): "Well-tempered" weights by a triangle
// peaking at the center rank, "Leaning High"/"Leaning Low" weight
// linearly toward the largest/smallest rank. values is one entry per
// ensemble member (null where that member is missing/masked at this
// point - see sampleFlatValues/sampleGlobeValues in render.js).
// Returns null if every member is missing at this point.
function computeNormals (values) {
    var sorted = [];
    for (var i = 0; i < values.length; i++) {
        if (values[i] !== null) sorted.push(values[i]);
    }
    sorted.sort(function (a, b) {
        return a - b;
    });
    var nv = sorted.length;
    if (nv === 0) return null;

    var sumAve = 0;
    var sumMidLow = 0; var wMidLow = 0;
    var sumMiddle = 0; var wMiddle = 0;
    var sumMidHigh = 0; var wMidHigh = 0;
    for (var idx = 0; idx < nv; idx++) {
        var rank = idx + 1; // 1-indexed, matching normal.pde
        var v = sorted[idx];
        sumAve += v;

        var wMid = (0.5 * (nv + 1)) - Math.abs((0.5 * (nv + 1)) - rank);
        sumMiddle += v * wMid;
        wMiddle += wMid;

        var wHigh = rank;
        sumMidHigh += v * wHigh;
        wMidHigh += wHigh;

        var wLow = nv + 1 - rank;
        sumMidLow += v * wLow;
        wMidLow += wLow;
    }

    var m50 = (nv % 2 === 1) ?
        sorted[Math.floor(nv / 2)] :
        0.5 * (sorted[Math.floor(nv / 2)] + sorted[Math.floor(nv / 2) - 1]);

    // normal.pde's own roundTo(a, 1): rounds to the nearest integer,
    // but an exact .5 breaks toward the floor, not JS's native
    // Math.round (which breaks the other way, toward +Infinity) -
    // matters only for an ensemble size where nv*0.75 or nv*0.25
    // lands exactly on a half-integer (nv % 4 === 2), so this stays
    // deliberately separate from an ordinary Math.round.
    function roundHalfDown (a) {
        var lo = Math.floor(a);
        var hi = Math.ceil(a);
        return (a - lo) > (hi - a) ? hi : lo;
    }
    var q75 = Math.min(nv - 1, roundHalfDown(nv * 0.75));
    var q25 = Math.max(0, roundHalfDown(nv * 0.25));

    return {
        midLow: sumMidLow / wMidLow,
        middle: sumMiddle / wMiddle,
        midHigh: sumMidHigh / wMidHigh,
        m25: sorted[q25],
        m50: m50,
        m75: sorted[q75],
        min: sorted[0],
        ave: sumAve / nv,
        max: sorted[nv - 1]
    };
}
