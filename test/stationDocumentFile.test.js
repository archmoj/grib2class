"use strict";

// stationDocumentFile.js is the thin fs wrapper around
// stationDocument.js's pure build/merge functions - the JSON analog of
// App.exportRunSamplesXML's own read-existing-file/merge/write-back
// behavior. These tests exercise the real file on disk (a scratch file
// under os.tmpdir(), cleaned up after each test), not just the in-memory
// merge already covered by stationDocument.test.js.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var os = require("os");
var path = require("path");
var grib2class = require("../grib2class.js");
var exportStationDocumentToFile = require("../stationDocumentFile.js");

function loadSample (name) {
    return fs.readFileSync(path.join(__dirname, "grib2_samples", name + ".grib2"));
}

function parseGfs () {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(loadSample("GFS"));
    return g;
}

function scratchFile () {
    return path.join(os.tmpdir(), "grib2class-station-export-test-" + process.pid + "-" + Date.now() + ".json");
}

test("exportStationDocumentToFile(): writes a fresh file when none exists yet", function () {
    var g = parseGfs();
    var lonLat = g.getLonLat(100, 50);
    var filePath = scratchFile();

    try {
        var result = exportStationDocumentToFile(filePath, g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 });

        assert.ok(fs.existsSync(filePath));
        assert.equal(result.body.length, 1);

        var onDisk = JSON.parse(fs.readFileSync(filePath, "utf8"));
        // JSON drops keys whose value is undefined (modelId/center/id
        // here, since no modelId/centerName option was supplied) - so
        // compare against the same round trip, not the in-memory object
        // directly.
        assert.deepEqual(onDisk, JSON.parse(JSON.stringify(result)));
    } finally {
        fs.unlinkSync(filePath);
    }
});

test("exportStationDocumentToFile(): re-running the exact same export doesn't duplicate the sample on disk", function () {
    var g = parseGfs();
    var lonLat = g.getLonLat(100, 50);
    var filePath = scratchFile();

    try {
        exportStationDocumentToFile(filePath, g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 });
        var result = exportStationDocumentToFile(filePath, g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 });

        assert.equal(result.body.length, 1);

        var onDisk = JSON.parse(fs.readFileSync(filePath, "utf8"));
        assert.equal(onDisk.body.length, 1);
    } finally {
        fs.unlinkSync(filePath);
    }
});

test("exportStationDocumentToFile(): a second forecast-hour window merges into the same file instead of overwriting it", function () {
    var g = parseGfs();
    var lonLat = g.getLonLat(100, 50);
    var filePath = scratchFile();

    try {
        exportStationDocumentToFile(filePath, g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 });
        var result = exportStationDocumentToFile(filePath, g, { name: "Test Station", lon: lonLat[0], lat: lonLat[1], km: 0 }, {
            forecastHour: 12, validTime: "2026121112"
        });

        assert.equal(result.body.length, 2);

        var onDisk = JSON.parse(fs.readFileSync(filePath, "utf8"));
        assert.equal(onDisk.body.length, 2);
    } finally {
        fs.unlinkSync(filePath);
    }
});
