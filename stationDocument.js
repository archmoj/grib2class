"use strict";

// Assembles one or more ringSamples.js calls into the JSON equivalent of
// grib2_solarchvision's own station-export XML document
// (App.exportRunSamplesXML's <head>/<body> - "param"/"model" legend
// entries plus every <sample>), and merges repeated exports into one
// combined document the same way that function folds in an existing
// output file on a re-run (see its own "existingLines" comment).
//
// Deliberately dependency-free (no `fs`) - see stationDocumentFile.js
// for the thin file-read/merge/write wrapper around this, kept separate
// so building and merging documents in memory needs nothing Node-
// specific, the same reasoning ringSamples.js and grib2class.js
// themselves already follow.
//
// grib2class.js decodes raw GRIB2 fields only - it has no WMO parameter
// name/unit table and no originating-centre display-name table wired up
// (ParameterNameAndUnit, the one field that looks like it might carry a
// name, is actually left null for every real supported parameter - see
// this project's own grep of info.js, which never sets it). So unlike
// grib2_solarchvision's App.java (which has its own domain/parameter
// config to draw those from), this module can only build the *raw*,
// always-available parts of the legend - the numeric "param" composite
// id (discipline|category|number|surfaceType, exactly
// App.parameterCompositeId's own formula) and the decoded centre id -
// and leaves human-readable name/unit/centre-name/model-id as optional
// caller-supplied fields (options.parameterName/parameterUnit/modelId/
// centerName below), the same way grib2class.js's own jpeg2000decoder/
// pngdecoder options are caller-supplied rather than baked in.

var ringSamples = require("./ringSamples.js");

function pad (n, width) {
    var s = String(Math.trunc(n));
    while (s.length < width) s = "0" + s;
    return s;
}

// Same format and zero-padding as Grib2TimeFormat.formatYYYYMMDDHH
// (String.format("%04d%02d%02d%02d", ...)).
function formatYYYYMMDDHH (year, month, day, hour) {
    return pad(year, 4) + pad(month, 2) + pad(day, 2) + pad(hour, 2);
}

// forecastHour hours after the model run's start time, as YYYYMMDDHH -
// real calendar arithmetic (month/year/leap-year rollovers) via JS's own
// UTC Date, the same rollover-correctness goal
// Grib2TimeFormat.validTimeString uses java.util.Calendar in UTC for.
// forecastHour is rounded to the nearest whole hour first, matching
// grib2_solarchvision's own int forecastHour (this project's
// ForecastConvertedTime can in principle be fractional - see
// grib2class.js's own DayPortion comment - though every real sample this
// project decodes has a whole-hour value in practice).
function validTimeString (year, month, day, hour, forecastHour) {
    var ms = Date.UTC(year, month - 1, day, hour, 0, 0) + Math.round(forecastHour) * 3600000;
    var d = new Date(ms);
    return formatYYYYMMDDHH(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours());
}

// Exactly App.parameterCompositeId's own formula - every piece is a raw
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
// options - everything ringSamples() takes (e.g. members), plus:
//   parameterName, parameterUnit - see this file's own header comment;
//     left undefined on the <parameter> legend entry when not supplied.
//   modelId    - a short domain/model label, e.g. "GFS" - caller-
//     supplied, the same way grib2_solarchvision's own DOMAIN_PROPERTY01
//     config label is, not something grib2class.js decodes.
//   centerName - a WMO originating-centre display name (e.g.
//     "NOAA/NCEP (National Weather Service)"); grid.IdentificationOfCentre
//     (the raw decoded centre id) is always included regardless.
//   forecastHour, runTime, validTime - override the values this
//     otherwise derives from the grid's own decoded Year/Month/Day/Hour
//     and ForecastConvertedTime fields.
//
// Returns { name, latitude, longitude, head: { parameters, model, notes },
// body }, mirroring the XML root's own name/latitude/longitude
// attributes and <head>/<body> structure - parameters is an array (one
// entry per distinct param id merged into this document so far - see
// mergeStationDocuments), and body is a flat array of samples, each
// carrying its own param/model/time fields so every sample is self-
// contained, same as a <sample> element in the XML.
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
        if (isEnsemble) sample.member = s.member; // only reported for an ensemble grid, same as App.buildSampleXML's own "member" attribute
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

// Folds `addition` (a document from buildStationDocument) into `base`
// (an earlier such document, or null/undefined to start fresh) - the
// JSON analog of exportRunSamplesXML re-reading an existing output file
// and merging into it, so exporting the same station across several
// parameters, or re-running the same forecast-hour window twice, grows
// one combined document instead of overwriting or duplicating it.
// Mutates and returns `base`.
//
// parameters are deduped by id (first occurrence wins; a later call
// with the same id but a different name/unit logs the same kind of
// "ambiguous id" warning App.exportRunSamplesXML itself logs, since
// there is no field to tell the two apart). samples are deduped on
// exact content via JSON.stringify, the JSON equivalent of
// exportRunSamplesXML's own exact-string-line LinkedHashSet - what
// makes re-running the same forecast-hour window twice a no-op rather
// than a doubling, while two genuinely different windows (different
// forecastHour/validTime) still both get kept.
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

    // One output document is meant for one domain/location (see
    // exportRunSamplesXML's own doc comment) - the model legend is
    // written fresh from whichever call set it first; a later call is
    // only expected to repeat the same one, not change it.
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
