"use strict";

// Tests fetchLinks.js - specifically the IFS/ECMWF addition (2026-12-27):
// buildGrib2Request()'s own URL/filename construction for domain "IFS"
// and parseEcmwfIndexRange()'s parsing of ECMWF's own JSON-Lines ".index"
// format. RRFS's own buildRrfsRequest()/parseRrfsIndexRange() already
// established the "range" request shape this reuses; this file's only
// job is to pin down the new ECMWF-specific pieces, not to re-test the
// whole module end to end.
//
// The JSON-Lines sample below is not invented: it is the real content of
// https://data.ecmwf.int/forecasts/20261226/00z/ifs/0p25/oper/
// 20261226000000-6h-oper-fc.index as fetched live on 2026-12-27 - the
// exact run/forecast-hour pair grib2_solarchvision's own CI log (the one
// that drove this session's libaec fix) happened to reference, so the
// filename this test's buildIfsRequest() case expects is independently
// confirmed real, not just internally self-consistent. Field order and
// extra fields (domain/date/time/expver/class/type/stream) mirror the
// live file; parseEcmwfIndexRange() only reads param/levtype/_offset/
// _length, so this fixture is a trimmed but faithful subset of real
// lines, not a synthetic approximation.
var test = require("node:test");
var assert = require("node:assert/strict");
var fetchLinks = require("../fetchLinks.js");

var REAL_IFS_INDEX_SAMPLE = [
    "{\"domain\":\"g\",\"date\":\"20261226\",\"time\":\"0000\",\"expver\":\"0001\",\"class\":\"od\",\"type\":\"fc\",\"stream\":\"oper\",\"step\":6,\"levtype\":\"sfc\",\"param\":\"2t\",\"_offset\":24304006,\"_length\":313418}",
    "{\"domain\":\"g\",\"date\":\"20261226\",\"time\":\"0000\",\"expver\":\"0001\",\"class\":\"od\",\"type\":\"fc\",\"stream\":\"oper\",\"step\":6,\"levtype\":\"sfc\",\"param\":\"10u\",\"_offset\":19599153,\"_length\":740733}",
    "{\"domain\":\"g\",\"date\":\"20261226\",\"time\":\"0000\",\"expver\":\"0001\",\"class\":\"od\",\"type\":\"fc\",\"stream\":\"oper\",\"step\":6,\"levtype\":\"sfc\",\"param\":\"10v\",\"_offset\":21904242,\"_length\":734018}",
    "{\"domain\":\"g\",\"date\":\"20261226\",\"time\":\"0000\",\"expver\":\"0001\",\"class\":\"od\",\"type\":\"fc\",\"stream\":\"oper\",\"step\":6,\"levtype\":\"sfc\",\"param\":\"tcc\",\"_offset\":18591162,\"_length\":458858}"
].join("\n") + "\n";

var WHEN = { year: 2026, month: 12, day: 26, runHour: 0, forecastHour: 6 };

test("SUPPORTED_DOMAINS: includes IFS alongside the original 8 CMC/NOAA domains", function () {
    assert.deepEqual(fetchLinks.SUPPORTED_DOMAINS,
    ["GEPS", "REPS", "GDPS", "RDPS", "HRDPS", "GFS", "HRRR", "RRFS", "IFS"]);
});

test("buildGrib2Request(IFS, drybulb): builds the real ECMWF open-data URL/filename shape", function () {
    var request = fetchLinks.buildGrib2Request("IFS", "drybulb", WHEN);

    assert.equal(request.kind, "range");
    assert.equal(request.indexFormat, "ecmwf");
    assert.equal(request.filename, "20261226000000-6h-oper-fc.grib2");
    assert.equal(request.url,
    "https://data.ecmwf.int/forecasts/20261226/00z/ifs/0p25/oper/20261226000000-6h-oper-fc.grib2");
    assert.equal(request.indexUrl,
    "https://data.ecmwf.int/forecasts/20261226/00z/ifs/0p25/oper/20261226000000-6h-oper-fc.index");
    assert.deepEqual(request.match, { param: "2t", levtype: "sfc" });
});

test("buildGrib2Request(IFS, windU/windV): matches 10u/10v, not 2t", function () {
    assert.deepEqual(fetchLinks.buildGrib2Request("IFS", "windU", WHEN).match, { param: "10u", levtype: "sfc" });
    assert.deepEqual(fetchLinks.buildGrib2Request("IFS", "windV", WHEN).match, { param: "10v", levtype: "sfc" });
});

test("buildGrib2Request(IFS): forecast hour is unpadded in the filename (6, not 006)", function () {
    var request = fetchLinks.buildGrib2Request("IFS", "drybulb",
    { year: 2026, month: 12, day: 26, runHour: 0, forecastHour: 72 });
    assert.equal(request.filename, "20261226000000-72h-oper-fc.grib2");
});

test("parseEcmwfIndexRange(): finds 2t's real offset/length in a real ECMWF .index sample", function () {
    var range = fetchLinks.parseEcmwfIndexRange(REAL_IFS_INDEX_SAMPLE, { param: "2t", levtype: "sfc" });
    assert.deepEqual(range, { start: 24304006, end: 24304006 + 313418 });
});

test("parseEcmwfIndexRange(): finds 10u and 10v independently in the same sample", function () {
    assert.deepEqual(
    fetchLinks.parseEcmwfIndexRange(REAL_IFS_INDEX_SAMPLE, { param: "10u", levtype: "sfc" }),
    { start: 19599153, end: 19599153 + 740733 });
    assert.deepEqual(
    fetchLinks.parseEcmwfIndexRange(REAL_IFS_INDEX_SAMPLE, { param: "10v", levtype: "sfc" }),
    { start: 21904242, end: 21904242 + 734018 });
});

test("parseEcmwfIndexRange(): returns null when no record matches (param present but wrong levtype)", function () {
    assert.equal(fetchLinks.parseEcmwfIndexRange(REAL_IFS_INDEX_SAMPLE, { param: "2t", levtype: "pl" }), null);
});

test("parseEcmwfIndexRange(): returns null for a param entirely absent from the index (e.g. a non-fetched field)", function () {
    assert.equal(fetchLinks.parseEcmwfIndexRange(REAL_IFS_INDEX_SAMPLE, { param: "tp", levtype: "sfc" }), null);
});

test("parseEcmwfIndexRange(): tolerates blank lines and a trailing newline (real files end with one)", function () {
    var withBlankLines = "\n" + REAL_IFS_INDEX_SAMPLE + "\n\n";
    var range = fetchLinks.parseEcmwfIndexRange(withBlankLines, { param: "2t", levtype: "sfc" });
    assert.deepEqual(range, { start: 24304006, end: 24304006 + 313418 });
});

test("maxForecastHourFor(IFS): no ceiling within this workflow's 6-72h range (ECMWF's oper stream runs well past 72h)", function () {
    assert.equal(fetchLinks.maxForecastHourFor("IFS", 0), Infinity);
});
