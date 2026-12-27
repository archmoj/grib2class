"use strict";

// JSON equivalent of grib2_solarchvision's own station-sampling export
// (App.exportRunSamplesXML / Grib2RingSelection / Grib2Geodesy), ported
// here as JSON instead of XML, and scoped to one already-parsed
// grib2class grid (one GRIB2 message - one parameter/level/time, with
// possibly several ensemble members in its own DataValues) rather than
// the Java tool's whole multi-file/multi-domain run. A caller combining
// several parameters, levels or times calls this once per parsed
// message and merges the results, the same way exportRunSamplesXML
// itself merges separate invocations into one file (see its own
// "existingLines" comment).
//
// Ring geometry, km semantics and the ring0 snap/interpolate choice are
// ported unchanged from Grib2RingSelection.java and the body of
// exportRunSamplesXML:
//
//   km === 0            -> ring0 only   (1 point)
//   km === -1            -> ring0+ring1 (5 points), never ring2 - the
//                            one recognized negative sentinel
//   any other km < 0     -> behaves the same as km === 0 (ring0 only)
//   km > 0, ensemble      -> ring0+ring1 (5 points) - ring2 stays capped
//                            off on an ensemble grid regardless of km,
//                            since each ring2 point there already costs
//                            one sample per member
//   km > 0, deterministic -> ring0+ring1+ring2 (13 points)
//
// ring0 is one of three things: the raw value at the nearest grid vertex
// (if the requested point lands within GRID_SNAP_EPSILON_KM of one);
// for a categorical field (e.g. a precipitation-type code table), the
// raw value at whichever of the 4 surrounding vertices is actually
// closest, since a code number has no meaningful "in-between" to
// interpolate; otherwise, the bilinear interpolation of the 4
// surrounding vertices - or, for a circular/angular field (e.g. wind
// direction), their circular mean rather than a plain bilinear blend of
// the raw degree numbers, since 0 and 360 are the same heading. See
// isCategoricalVariable/isCircularDirectionVariable below, which match
// demo/render.js's own functions of the same name. ring1 is either that
// vertex's 4 cardinal neighbors (snapped case) or the same 4 corners
// ring0 was built from (every other case) - so a caller can always see
// exactly what ring0 was built from. ring2 is 8 points on a
// true circle at the requested km radius (N, NE, E, SE, S, SW, W, NW),
// placed with real great-circle geodesy (destinationPoint below) and
// independent of grid spacing or projection, then snapped to their
// nearest grid vertex.

// Mean Earth radius in km - matches Grib2Geodesy.EARTH_RADIUS_KM
// exactly (and, through it, grib2_solarchvision's own FLOAT_r_Earth_km
// field). This is a general-purpose great-circle radius for
// station-to-sample distance/bearing, deliberately not the
// shapeOfTheEarth-specific radius grib2class.js's own projection math
// uses internally (that one varies per domain; this one does not need
// to, since it is never compared against a projection's own forward/
// inverse formulas - only against other great-circle distances).
var EARTH_RADIUS_KM = 6367.470;

// How close (in real km, not grid-index units) a requested point has to
// land to an actual grid vertex to use that vertex's raw value directly
// instead of bilinearly interpolating. Same value and same reasoning as
// grib2_solarchvision's own GRID_SNAP_EPSILON_KM: deliberately tiny
// (1m), and a physical distance rather than a fraction of a grid cell,
// so it behaves the same regardless of a domain's resolution.
var GRID_SNAP_EPSILON_KM = 0.001;

// Bearings for ring2's 8 circle points (degrees clockwise from north).
var CIRCLE_BEARINGS = [0, 45, 90, 135, 180, 225, 270, 315];

// sinDeg/cosDeg/asinDeg/atan2Deg live in trigDeg.js, shared with
// grib2class.js and windDerive.js rather than redefined here.
var trigDeg = require("./trigDeg.js");
var sinDeg = trigDeg.sinDeg;
var cosDeg = trigDeg.cosDeg;
var asinDeg = trigDeg.asinDeg;
var atan2Deg = trigDeg.atan2Deg;

// Great-circle distance in km between two lon/lat points (haversine).
function distanceKm (lon1, lat1, lon2, lat2) {
    var dLon = lon2 - lon1;
    var dLat = lat2 - lat1;
    var a = sinDeg(dLon / 2);
    var b = sinDeg(dLat / 2) * sinDeg(dLat / 2) + cosDeg(lat1) * cosDeg(lat2) * a * a;
    return 2 * Math.atan2(Math.sqrt(b), Math.sqrt(1 - b)) * EARTH_RADIUS_KM;
}

// The lon/lat reached by travelling distanceKm from (lon1, lat1) along
// compass bearing bearingDeg, along a great circle.
function destinationPoint (lon1, lat1, bearingDeg, distanceKmValue) {
    var angularDistanceDeg = (distanceKmValue / EARTH_RADIUS_KM) * (180 / Math.PI);
    var lat2 = asinDeg(
        sinDeg(lat1) * cosDeg(angularDistanceDeg) +
        cosDeg(lat1) * sinDeg(angularDistanceDeg) * cosDeg(bearingDeg)
    );
    var lon2 = lon1 + atan2Deg(
        sinDeg(bearingDeg) * sinDeg(angularDistanceDeg) * cosDeg(lat1),
        cosDeg(angularDistanceDeg) - sinDeg(lat1) * sinDeg(lat2)
    );
    return [lon2, lat2];
}

// The compass bearing (0-360, 0 = north) from (lon1, lat1) toward
// (lon2, lat2) - the geometric inverse of destinationPoint.
function bearingBetween (lon1, lat1, lon2, lat2) {
    var deltaLon = lon2 - lon1;
    var bearingDeg = atan2Deg(
        sinDeg(deltaLon) * cosDeg(lat2),
        cosDeg(lat1) * sinDeg(lat2) - sinDeg(lat1) * cosDeg(lat2) * cosDeg(deltaLon)
    );
    return (bearingDeg + 360) % 360;
}

// ring1 is wanted whenever km > 0 OR km === -1 (the "ring1, never
// ring2" sentinel) - it only needs the grid's own adjacency, not the
// requested km itself.
function wantsRing1 (stationKm) {
    return (stationKm > 0) || (stationKm === -1);
}

// ring2 is wanted only when km > 0 on a non-ensemble grid - never for
// km === -1, and never on an ensemble grid regardless of km (each ring2
// point there already costs one sample per member).
function wantsRing2 (stationKm, isEnsemble) {
    return (stationKm > 0) && !isEnsemble;
}

// Total point count a call will return per member: ring0 (always 1)
// plus ring1 (4, if wantsRing1) plus ring2 (8, if wantsRing2) - i.e. 1,
// 5, or 13 - before any point is actually dropped for falling outside
// the grid or landing on a masked/undefined value.
function ringPointCount (stationKm, isEnsemble) {
    var count = 1; // ring0
    if (wantsRing1(stationKm)) count += 4;
    if (wantsRing2(stationKm, isEnsemble)) count += 8;
    return count;
}

function buildSample (grid, station, member, ix, iy, ring, snapped) {
    if (ix < 0 || ix >= grid.Nx || iy < 0 || iy >= grid.Ny) return null;

    var q = iy * grid.Nx + ix;
    var value = grid.DataValues[member][q];
    if (isNaN(value)) return null;

    var lonLat = grid.getLonLat(ix, iy);
    var lon = lonLat[0];
    var lat = lonLat[1];

    var sample = {
        lon: lon,
        lat: lat,
        distKm: distanceKm(station.lon, station.lat, lon, lat),
        distRing: ring,
        member: member,
        value: value
    };

    if (ring > 0) { // ring0's distance is ~0 - no meaningful bearing to report there
        sample.distAngle = bearingBetween(station.lon, station.lat, lon, lat);
    }

    if (snapped) sample.snapped = true;

    return sample;
}

// Same name/unit convention demo/render.js's own describeUnit/
// describeVariable read from - see those for why grid.meta's field is
// checked first.
function nameAndUnitOf (grid) {
    return (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
}

// A categorical field's own code numbers (e.g. precipitation-type code
// table) have no meaningful "in-between" - see demo/render.js's own
// isCategoricalVariable, which this matches exactly.
function isCategoricalVariable (grid) {
    var nameAndUnit = nameAndUnitOf(grid);
    if (!nameAndUnit || typeof nameAndUnit !== "string") return false;
    var match = nameAndUnit.match(/\(([^()]*)\)$/);
    return !!match && match[1].indexOf("Code table") === 0;
}

// A circular/angular field (wind/wave/current direction) wraps at
// 0/360 - see demo/render.js's own isCircularDirectionVariable, which
// this matches exactly (name says "direction" AND unit is a plain
// degree unit).
function isCircularDirectionVariable (grid) {
    var nameAndUnit = nameAndUnitOf(grid);
    if (!nameAndUnit || typeof nameAndUnit !== "string") return false;
    var match = nameAndUnit.match(/^(.*?)\s*\(([^()]*)\)$/);
    if (!match) return false;
    var name = match[1].toLowerCase();
    var unit = match[2].trim().toLowerCase();
    if (name.indexOf("direction") === -1) return false;
    return unit === "true" || unit === "deg" || unit === "degree" || unit === "degree true" || unit === "°";
}

function buildNearestRing0Sample (grid, station, member, nearestIx, nearestIy) {
    if (nearestIx < 0 || nearestIx >= grid.Nx || nearestIy < 0 || nearestIy >= grid.Ny) return null;
    var value = grid.DataValues[member][nearestIy * grid.Nx + nearestIx];
    if (isNaN(value)) return null;

    return {
        lon: station.lon,
        lat: station.lat,
        distKm: 0,
        distRing: 0,
        member: member,
        value: value
    };
}

function buildInterpolatedSample (grid, station, member, ix0, iy0, fracX, fracY, circular) {
    var ix1 = ix0 + 1;
    var iy1 = iy0 + 1;
    if (ix0 < 0 || ix1 >= grid.Nx || iy0 < 0 || iy1 >= grid.Ny) return null;

    var values = grid.DataValues[member];
    var v00 = values[iy0 * grid.Nx + ix0];
    var v10 = values[iy0 * grid.Nx + ix1];
    var v01 = values[iy1 * grid.Nx + ix0];
    var v11 = values[iy1 * grid.Nx + ix1];
    if (isNaN(v00) || isNaN(v10) || isNaN(v01) || isNaN(v11)) return null;

    var value;
    if (circular) {
        // Blend unit vectors, not the raw degree numbers - see
        // grib2class.js's own getValue({method:"circular"}) for why.
        var sinBar = sinDeg(v00) * (1 - fracX) * (1 - fracY) + sinDeg(v10) * fracX * (1 - fracY) + sinDeg(v01) * (1 - fracX) * fracY + sinDeg(v11) * fracX * fracY;
        var cosBar = cosDeg(v00) * (1 - fracX) * (1 - fracY) + cosDeg(v10) * fracX * (1 - fracY) + cosDeg(v01) * (1 - fracX) * fracY + cosDeg(v11) * fracX * fracY;
        value = (atan2Deg(sinBar, cosBar) + 360) % 360;
    } else {
        value = v00 * (1 - fracX) * (1 - fracY) +
            v10 * fracX * (1 - fracY) +
            v01 * (1 - fracX) * fracY +
            v11 * fracX * fracY;
    }

    return {
        lon: station.lon,
        lat: station.lat,
        distKm: 0,
        distRing: 0,
        member: member,
        value: value
    };
}

// grid    - an already-parsed grib2class instance (one GRIB2 message).
// station - { name, lat, lon, km } - km follows the sentinel table in
//           this file's own header comment.
// options - { members: [memberID, ...] } - which of grid.DataValues'
//           members to sample; defaults to every member.
//
// Returns { name, latitude, longitude, notes, samples }, where notes
// documents the distAngle/distRing convention (the JSON analog of
// grib2_solarchvision's own self-describing <field> elements in its XML
// <head>), and samples is a flat array across every requested member
// and every ring point that fell inside the grid on a defined value.
module.exports = function ringSamples (grid, station, options) {
    options = options || {};

    var result = {
        name: station.name,
        latitude: station.lat,
        longitude: station.lon,
        notes: {
            distAngle: "degrees clockwise from true north (N=0 E=90 S=180 W=270) - bearing from the requested point to this sample",
            distRing: "0 = nearest/interpolated point, 1 = grid-adjacent, 2 = circle around the requested point at the requested km radius"
        },
        samples: []
    };

    var nMembers = (grid.DataValues || []).length;
    if (nMembers === 0) return result;

    var isEnsemble = nMembers > 1;
    var members = options.members;
    if (!members) {
        members = [];
        for (var m = 0; m < nMembers; m++) members.push(m);
    }

    var ixiy = grid.getIxIy(station.lon, station.lat);
    var fx = ixiy[0];
    var fy = ixiy[1];
    if (fx === undefined || fy === undefined || isNaN(fx) || isNaN(fy)) return result;

    var nearestIx = Math.round(fx);
    var nearestIy = Math.round(fy);
    var nearestLonLat = grid.getLonLat(nearestIx, nearestIy);
    var snapDistKm = distanceKm(station.lon, station.lat, nearestLonLat[0], nearestLonLat[1]);
    var stationSnapped = snapDistKm < GRID_SNAP_EPSILON_KM;

    var cornerIx0 = Math.floor(fx);
    var cornerIy0 = Math.floor(fy);
    var fracX = fx - cornerIx0;
    var fracY = fy - cornerIy0;

    var categorical = isCategoricalVariable(grid);
    var circularDirection = isCircularDirectionVariable(grid);

    var needRing1 = wantsRing1(station.km);
    var needRing2 = wantsRing2(station.km, isEnsemble);

    var points = []; // {ix, iy, ring} - ring1/ring2 grid points only; ring0 is built directly below.

    if (needRing1) {
        if (stationSnapped) {
            points.push({ ix: nearestIx, iy: nearestIy + 1, ring: 1 });
            points.push({ ix: nearestIx + 1, iy: nearestIy, ring: 1 });
            points.push({ ix: nearestIx, iy: nearestIy - 1, ring: 1 });
            points.push({ ix: nearestIx - 1, iy: nearestIy, ring: 1 });
        } else {
            points.push({ ix: cornerIx0, iy: cornerIy0, ring: 1 });
            points.push({ ix: cornerIx0 + 1, iy: cornerIy0, ring: 1 });
            points.push({ ix: cornerIx0, iy: cornerIy0 + 1, ring: 1 });
            points.push({ ix: cornerIx0 + 1, iy: cornerIy0 + 1, ring: 1 });
        }
    }

    if (needRing2) {
        CIRCLE_BEARINGS.forEach(function (bearing) {
            var dest = destinationPoint(station.lon, station.lat, bearing, station.km);
            var pd = grid.getIxIy(dest[0], dest[1]);
            if (pd[0] === undefined || pd[1] === undefined || isNaN(pd[0]) || isNaN(pd[1])) return;
            points.push({ ix: Math.round(pd[0]), iy: Math.round(pd[1]), ring: 2 });
        });
    }

    members.forEach(function (member) {
        var ring0Sample;
        if (stationSnapped) {
            ring0Sample = buildSample(grid, station, member, nearestIx, nearestIy, 0, true);
        } else if (categorical) {
            ring0Sample = buildNearestRing0Sample(grid, station, member, nearestIx, nearestIy);
        } else {
            ring0Sample = buildInterpolatedSample(grid, station, member, cornerIx0, cornerIy0, fracX, fracY, circularDirection);
        }
        if (ring0Sample) result.samples.push(ring0Sample);

        points.forEach(function (pt) {
            var sample = buildSample(grid, station, member, pt.ix, pt.iy, pt.ring, false);
            if (sample) result.samples.push(sample);
        });
    });

    return result;
};

module.exports.distanceKm = distanceKm;
module.exports.destinationPoint = destinationPoint;
module.exports.bearingBetween = bearingBetween;
module.exports.wantsRing1 = wantsRing1;
module.exports.wantsRing2 = wantsRing2;
module.exports.ringPointCount = ringPointCount;
module.exports.GRID_SNAP_EPSILON_KM = GRID_SNAP_EPSILON_KM;
module.exports.EARTH_RADIUS_KM = EARTH_RADIUS_KM;
module.exports.isCategoricalVariable = isCategoricalVariable;
module.exports.isCircularDirectionVariable = isCircularDirectionVariable;
