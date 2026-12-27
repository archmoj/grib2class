"use strict";

// Tests for describe.js (require("grib2class/describe")) - see its own
// header comment for what lives here and why. Before this file, none of
// this logic had any automated coverage at all, the same gap
// postprocess.test.js's own header comment describes for that module:
// it only ever lived in demo/render.js, exercised by hand in a real
// browser. Every function here is a plain grid (or value) in, string
// (or null) out - most cases below use a real decoded fixture, with a
// couple of hand-built fake "grid" objects (just the few fields each
// function actually reads) to reach the null/fallback branches a real
// sample file doesn't naturally hit.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var grib2class = require("../grib2class.js");
var describe = require("../describe.js");

function parseSmallFixture () {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(fs.readFileSync(path.join(__dirname, "resources", "simple-packing-ramp-496pts.grib2")));
    return g;
}

// ---- describeVariable/describeUnit ----

test("describeVariable(): splits a real grid's \"Name(unit)\" meta field into \"Name (unit)\"", function () {
    var g = parseSmallFixture();
    assert.equal(g.meta.ParameterNumberByProductDisciplineAndParameterCategory, "Temperature(K)");
    assert.equal(describe.describeVariable(g), "Temperature (K)");
});

test("describeUnit(): keeps just the unit half of that same field", function () {
    var g = parseSmallFixture();
    assert.equal(describe.describeUnit(g), "K");
});

test("describeVariable()/describeUnit(): null when neither grid.meta nor grid.ParameterNameAndUnit is set", function () {
    var fakeGrid = { meta: null, ParameterNameAndUnit: null };
    assert.equal(describe.describeVariable(fakeGrid), null);
    assert.equal(describe.describeUnit(fakeGrid), null);
});

test("describeVariable(): a non-string (local-use numeric) code is called out rather than mis-parsed, describeUnit() has no unit to extract", function () {
    var fakeGrid = { meta: { ParameterNumberByProductDisciplineAndParameterCategory: 251 } };
    assert.equal(describe.describeVariable(fakeGrid), "Parameter 251 (unrecognized/local-use code)");
    assert.equal(describe.describeUnit(fakeGrid), null);
});

// ---- describeLevel/describeType ----

test("describeLevel()/describeType(): read straight off a real grid's own meta fields", function () {
    var g = parseSmallFixture();
    assert.equal(describe.describeLevel(g), "Ground or Water Surface");
    assert.equal(describe.describeType(g), "Analysis and forecast products");
});

test("describeLevel()/describeType(): null when grid.meta itself is missing", function () {
    var fakeGrid = { meta: null };
    assert.equal(describe.describeLevel(fakeGrid), null);
    assert.equal(describe.describeType(fakeGrid), null);
});

// ---- describeAttribution ----

test("describeAttribution(): a real grid's own originating centre (ECMWF, code 98) gets the short agency name", function () {
    var g = parseSmallFixture();
    assert.equal(g.IdentificationOfCentre, 98);
    assert.equal(describe.describeAttribution(g), "Based on data of the European Centre for Medium-Range Weather Forecasts (ECMWF)");
});

test("describeAttribution(): CMC (code 54) and NOAA/NCEP (code 7) also get their own short agency names", function () {
    assert.equal(describe.describeAttribution({ IdentificationOfCentre: 54 }), "Based on data of the Canadian Meteorological Centre (CMC)");
    assert.equal(describe.describeAttribution({ IdentificationOfCentre: 7 }), "Based on data of the National Centers for Environmental Prediction (NCEP/NOAA)");
});

test("describeAttribution(): any other centre falls back to grid.meta's own resolved (long, official) name", function () {
    var fakeGrid = { IdentificationOfCentre: 34, meta: { IdentificationOfCentre: "Tokyo (RSMC), Japan Meteorological Agency" } };
    assert.equal(describe.describeAttribution(fakeGrid), "Based on data of the Tokyo (RSMC), Japan Meteorological Agency");
});

test("describeAttribution(): null when the centre is unrecognized and grid.meta has nothing to fall back to", function () {
    assert.equal(describe.describeAttribution({ IdentificationOfCentre: 34, meta: null }), null);
    assert.equal(describe.describeAttribution({ IdentificationOfCentre: 34 }), null);
});

// ---- formatRunTime/formatForecastTime/formatValidTime ----

test("formatRunTime(): zero-pads a real grid's own Section 1 reference time", function () {
    var g = parseSmallFixture();
    assert.equal(g.Year + "/" + g.Month + "/" + g.Day + "/" + g.Hour, "2007/3/23/12");
    assert.equal(describe.formatRunTime(g), "2007-03-23 12Z");
});

test("formatRunTime(): null when grid.Year is null", function () {
    assert.equal(describe.formatRunTime({ Year: null }), null);
});

test("formatForecastTime(): a 0-hour lead time on this fixture's own Hour-unit code", function () {
    var g = parseSmallFixture();
    assert.equal(g.ForecastTimeInDefinedUnits, 0);
    assert.equal(g.IndicatorOfUnitOfTimeRange, 1); // FORECAST_TIME_UNITS[1] = "Hour"
    assert.equal(describe.formatForecastTime(g), "+0 Hour");
});

test("formatForecastTime(): null lead time stays null, an unrecognized unit code falls back to the bare code", function () {
    assert.equal(describe.formatForecastTime({ ForecastTimeInDefinedUnits: null }), null);
    assert.equal(describe.formatForecastTime({ ForecastTimeInDefinedUnits: 6, IndicatorOfUnitOfTimeRange: 99 }), "+6 (unit code 99)");
});

test("formatValidTime(): run time plus a 0-hour lead time on this fixture equals its own run time", function () {
    var g = parseSmallFixture();
    assert.equal(g.ForecastConvertedTime, 0);
    assert.equal(describe.formatValidTime(g), describe.formatRunTime(g));
});

test("formatValidTime(): adds a non-zero lead time (hours) on top of the run time", function () {
    var fakeGrid = { Year: 2026, Month: 12, Day: 31, Hour: 23, Minute: 0, Second: 0, ForecastConvertedTime: 2 };
    assert.equal(describe.formatValidTime(fakeGrid), "2027-01-01 01Z");
});

test("formatValidTime(): null when either Year or ForecastConvertedTime is null", function () {
    assert.equal(describe.formatValidTime({ Year: null, ForecastConvertedTime: 0 }), null);
    assert.equal(describe.formatValidTime({ Year: 2026, ForecastConvertedTime: null }), null);
});

// ---- roundForDisplay/formatValueWithUnit ----

test("roundForDisplay(): 3 decimal places, trailing zeros dropped by Number->String", function () {
    assert.equal(describe.roundForDisplay(3.14159265), "3.142");
    assert.equal(describe.roundForDisplay(1.0005), "1.001"); // half-up across the float's own nearest representable value
    assert.equal(describe.roundForDisplay(5), "5");
    assert.equal(describe.roundForDisplay(-0.0001), "0"); // rounds to -0, which (-0).toString() already normalizes to "0"
});

test("formatValueWithUnit(): appends the unit when given one, omits it (and any separating space) when not", function () {
    assert.equal(describe.formatValueWithUnit(3.14159265, "K"), "3.142 K");
    assert.equal(describe.formatValueWithUnit(3.14159265, null), "3.142");
    assert.equal(describe.formatValueWithUnit(3.14159265, ""), "3.142");
});
