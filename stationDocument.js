"use strict";

// Assembles one or more ringSamples.js calls into the JSON equivalent of
// grib2_solarchvision's own station-export XML document ("param"/"model"
// legend entries plus every sample), merging repeated exports into one
// combined document.
//
// Deliberately dependency-free (no `fs`) - see stationDocumentFile.js
// for the file read/merge/write wrapper around this.
//
// grib2class.js decodes raw GRIB2 fields only - no WMO parameter name/
// unit table or centre display-name table. So unlike grib2_solarchvision's
// App.java, this can only build the raw, always-available legend parts
// (the numeric "param" composite id, the decoded centre id), leaving
// human-readable name/unit/centre-name/model-id as optional
// caller-supplied fields (options below).

var ringSamples = require("./ringSamples.js");

function pad (n, width) {
    var s = String(Math.trunc(n));
    while (s.length < width) s = "0" + s;
    return s;
}

function formatYYYYMMDDHH (year, month, day, hour) {
    return pad(year, 4) + pad(month, 2) + pad(day, 2) + pad(hour, 2);
}

// forecastHour hours after the model run's start time, as YYYYMMDDHH -
// real calendar arithmetic (month/year/leap-year rollovers) via UTC
// Date. forecastHour is rounded to the nearest whole hour first,
// matching grib2_solarchvision's own int forecastHour.
function validTimeString (year, month, day, hour, forecastHour) {
    var ms = Date.UTC(year, month - 1, day, hour, 0, 0) + Math.round(forecastHour) * 3600000;
    var d = new Date(ms);
    return formatYYYYMMDDHH(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours());
}

// Matches App.parameterCompositeId's own formula - every piece is a raw
// decoded GRIB2 integer, no lookup table needed.
function parameterCompositeId (grid) {
    return [
        grid.DisciplineOfProcessedData,
        grid.CategoryOfParametersByProductDiscipline,
        grid.ParameterNumberByProductDisciplineAndParameterCategory,
        grid.TypeOfFirstFixedSurface
    ].join("|");
}

// grid    - an already-parsed grib2class instance (one GRIB2 message).
// station - { name, lat, lon, km } - see ringSamples.js.
// options - everything ringSamples() takes, plus optional
//   parameterName/parameterUnit, modelId (a short domain label, e.g.
//   "GFS"), centerName, and forecastHour/runTime/validTime overrides.
//
// Returns { name, latitude, longitude, head: { parameters, model, notes },
// body }, mirroring the XML root's own structure - body is a flat array
// of samples, each self-contained with its own param/model/time fields.
function buildStationDocument (grid, station, options) {
    options = options || {};

    var isEnsemble = (grid.DataValues || []).length > 1;
    var sampled = ringSamples(grid, station, options);

    var paramId = parameterCompositeId(grid);
    var forecastHour = (options.forecastHour !== undefined) ? options.forecastHour : grid.ForecastConvertedTime;
    var runTime = options.runTime || formatYYYYMMDDHH(grid.Year, grid.Month, grid.Day, grid.Hour);
    var validTime = options.validTime || validTimeString(grid.Year, grid.Month, grid.Day, grid.Hour, forecastHour);

    var body = sampled.samples.map(function (s) {
        var sample = {
            param: paramId,
            forecastHour: forecastHour,
            validTime: validTime,
            lon: s.lon,
            lat: s.lat,
            distKm: s.distKm,
            distRing: s.distRing
        };
        if (s.distAngle !== undefined) sample.distAngle = s.distAngle;
        if (s.snapped) sample.snapped = true;
        sample.modelId = options.modelId;
        sample.runTime = runTime;
        if (isEnsemble) sample.member = s.member; // only reported for an ensemble grid
        sample.value = s.value;
        return sample;
    });

    return {
        name: sampled.name,
        latitude: sampled.latitude,
        longitude: sampled.longitude,
        head: {
            parameters: [{
                id: paramId,
                name: options.parameterName,
                unit: options.parameterUnit
            }],
            model: {
                id: options.modelId,
                centerId: grid.IdentificationOfCentre,
                center: options.centerName
            },
            notes: sampled.notes
        },
        body: body
    };
}

// Folds `addition` into `base` (null/undefined to start fresh), so
// exporting the same station across several parameters, or re-running
// the same forecast-hour window twice, grows one combined document
// instead of duplicating it. Mutates and returns `base`.
//
// Parameters are deduped by id (first occurrence wins; a later call with
// a different name/unit for the same id logs an "ambiguous id"
// warning). Samples are deduped on exact content via JSON.stringify, so
// re-running the same window is a no-op while two genuinely different
// windows both get kept.
function mergeStationDocuments (base, addition) {
    if (!base) {
        return {
            name: addition.name,
            latitude: addition.latitude,
            longitude: addition.longitude,
            head: {
                parameters: addition.head.parameters.slice(),
                model: addition.head.model,
                notes: addition.head.notes
            },
            body: addition.body.slice()
        };
    }

    var paramIndex = {};
    base.head.parameters.forEach(function (p, i) {
        paramIndex[p.id] = i;
    });
    addition.head.parameters.forEach(function (p) {
        if (paramIndex[p.id] === undefined) {
            paramIndex[p.id] = base.head.parameters.length;
            base.head.parameters.push(p);
        } else {
            var existing = base.head.parameters[paramIndex[p.id]];
            if (existing.name !== p.name || existing.unit !== p.unit) {
                console.warn(
                    "mergeStationDocuments: param id " + p.id + " is ambiguous - two different " +
                    "name/unit pairs share it with no field to tell their samples apart."
                );
            }
        }
    });

    // One output document is meant for one domain/location - the model
    // legend is set from whichever call set it first.
    if (!base.head.model || base.head.model.id === undefined) base.head.model = addition.head.model;

    var seen = {};
    base.body.forEach(function (s) {
        seen[JSON.stringify(s)] = true;
    });
    addition.body.forEach(function (s) {
        var key = JSON.stringify(s);
        if (!seen[key]) {
            seen[key] = true;
            base.body.push(s);
        }
    });

    return base;
}

module.exports = buildStationDocument;
module.exports.mergeStationDocuments = mergeStationDocuments;
module.exports.parameterCompositeId = parameterCompositeId;
module.exports.formatYYYYMMDDHH = formatYYYYMMDDHH;
module.exports.validTimeString = validTimeString;
