"use strict";

// stationDocument.js assembles ringSamples.js output into a full
// <head>/<body>-equivalent JSON document (parameter/model legend plus
// every sample), mirroring grib2_solarchvision's own
// App.exportRunSamplesXML - see stationDocument.js's own header comment
// for exactly which pieces of that XML are reproduced here versus left
// to the caller (name/unit and centre-name lookups grib2class.js itself
// has no table for).

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var grib2class = require("../grib2class.js");
var buildStationDocument = require("../stationDocument.js");
var mergeStationDocuments = buildStationDocument.mergeStationDocuments;

function loadSample (name) {
    return fs.readFileSync(path.join(__dirname, "grib2_samples", name + ".grib2"));
}

function parseGfs () {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(loadSample("GFS"));
    return g;
}

// GFS's own decoded Section 1/4 fields (see getValueAndIxIy.test.js's
// own comment on why GFS is convenient: no jpeg2000/png decoder needed,
// fully populated DataValues): Year/Month/Day/Hour = 2026-12-13 00Z,
// ForecastConvertedTime = 6 (hours) - verified directly against the real
// parsed file before writing these expectations, not hand-derived.
// (test/grib2_samples/GFS.grib2 was refreshed to the 2026-12-13 00Z run;
// these two expected strings track whatever run that fixture holds, not
// a fixed calendar date - re-verify against the file if it moves again.)
var EXPECTED_PARAM_ID = "0|0|0|103";
var EXPECTED_RUN_TIME = "2026121300";
var EXPECTED_VALID_TIME = "2026121306";

test("buildStationDocument(): derives param id, run time and valid time straight from decoded grid fields", function () {
    var g = parseGfs();
    var lonLat = g.getLonLat(100, 50);
    var doc = buildStationDocument(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 });

    assert.equal(doc.name, "Test Station");
    assert.equal(doc.head.parameters.length, 1);
    assert.equal(doc.head.parameters[0].id, EXPECTED_PARAM_ID);
    assert.equal(doc.head.model.centerId, 7); // NCEP

    assert.equal(doc.body.length, 1);
    var sample = doc.body[0];
    assert.equal(sample.param, EXPECTED_PARAM_ID);
    assert.equal(sample.runTime, EXPECTED_RUN_TIME);
    assert.equal(sample.validTime, EXPECTED_VALID_TIME);
    assert.equal(sample.forecastHour, 6);
    assert.equal(sample.member, undefined); // not an ensemble grid - member is omitted entirely
});

test("buildStationDocument(): includes member on an ensemble grid, and carries parameterName/Unit/modelId/centerName through when supplied", function () {
    var g = parseGfs();
    g.DataValues[1] = g.DataValues[0]; // fabricate a 2nd member
    var lonLat = g.getLonLat(100, 50);

    var doc = buildStationDocument(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 }, {
        parameterName: "Temperature",
        parameterUnit: "K",
        modelId: "GFS",
        centerName: "NOAA/NCEP (National Weather Service)"
    });

    assert.equal(doc.head.parameters[0].name, "Temperature");
    assert.equal(doc.head.parameters[0].unit, "K");
    assert.equal(doc.head.model.id, "GFS");
    assert.equal(doc.head.model.center, "NOAA/NCEP (National Weather Service)");

    assert.equal(doc.body.length, 2);
    assert.deepEqual(doc.body.map(function (s) {
        return s.member;
    }).sort(), [0, 1]);
    doc.body.forEach(function (s) {
        assert.equal(s.modelId, "GFS");
    });
});

test("validTimeString(): handles a real calendar rollover (year/month/day)", function () {
    // 2026-12-31 18Z + 12 hours crosses into 2027-01-01 06Z - a real
    // month AND year rollover, the same class of arithmetic
    // Grib2TimeFormatTest.java's own rollover tests guard in the Java
    // port.
    assert.equal(buildStationDocument.validTimeString(2026, 12, 31, 18, 12), "2027010106");
});

test("formatYYYYMMDDHH(): zero-pads every field", function () {
    assert.equal(buildStationDocument.formatYYYYMMDDHH(2026, 1, 5, 3), "2026010503");
});

test("mergeStationDocuments(): re-merging the exact same document is a no-op, not a duplicate", function () {
    var g = parseGfs();
    var lonLat = g.getLonLat(100, 50);
    var doc = buildStationDocument(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 });

    var merged = mergeStationDocuments(null, doc);
    merged = mergeStationDocuments(merged, doc);

    assert.equal(merged.body.length, 1);
    assert.equal(merged.head.parameters.length, 1);
});

test("mergeStationDocuments(): two different parameters accumulate into one document", function () {
    var g = parseGfs();
    var lonLat = g.getLonLat(100, 50);
    var docA = buildStationDocument(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 }, {
        parameterName: "Temperature", parameterUnit: "K"
    });

    // Fabricate a second "parameter" by hand (grib2class.js decodes one
    // parameter per parsed message, so simulating a second one here
    // means forging the id fields directly, same as this project's own
    // grib2Projection.test.js fabricates grid fields when a real
    // fixture for the case under test doesn't exist).
    var g2 = parseGfs();
    g2.CategoryOfParametersByProductDiscipline = 1;
    var docB = buildStationDocument(g2, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 }, {
        parameterName: "Relative humidity", parameterUnit: "%"
    });

    var merged = mergeStationDocuments(null, docA);
    merged = mergeStationDocuments(merged, docB);

    assert.equal(merged.head.parameters.length, 2);
    assert.equal(merged.body.length, 2);
    assert.deepEqual(merged.body.map(function (s) {
        return s.param;
    }).sort(), ["0|0|0|103", "0|1|0|103"]);
});

test("mergeStationDocuments(): two different forecast-hour windows both survive, unlike a true repeat", function () {
    var g = parseGfs();
    var lonLat = g.getLonLat(100, 50);
    var hour6 = buildStationDocument(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 });
    var hour12 = buildStationDocument(g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 }, {
        forecastHour: 12, validTime: "2026121112"
    });

    var merged = mergeStationDocuments(null, hour6);
    merged = mergeStationDocuments(merged, hour12);

    assert.equal(merged.body.length, 2);
    assert.deepEqual(merged.body.map(function (s) {
        return s.forecastHour;
    }).sort(function (a, b) {
        return a - b;
    }), [6, 12]);
});
