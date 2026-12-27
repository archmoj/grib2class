"use strict";

// Turns a decoded grib2class grid's own Section 1/4 metadata fields
// (set by info.js's lookup tables at decode time - ParameterNumberBy...,
// TypeOfFirstFixedSurface, TypeOfData, ...) into the human-readable text
// a caller building a UI around this library would otherwise have to
// re-derive from those raw fields themselves - what variable this is,
// what level it's on, what kind of product it is, its run/forecast/
// valid times, its unit - plus two small, library-wide display-
// formatting helpers (roundForDisplay/formatValueWithUnit) used wherever a
// plain sampled value needs to become a short, consistent string.
// Split out of demo/render.js (the same "shared, tested and reusable
// instead of living only inside one browser demo page" reasoning
// postprocess.js's own header comment gives) once it became clear the
// demo's hover tooltip and its static info panel both needed the exact
// same describers.
//
// Every function here is pure - a grid (or a plain value) in, a string
// or null out - with no DOM/canvas reference and no dependency on any
// particular caller's own page state, unlike demo/render.js's own
// formatMemberValues/hoverLines, which stay in the demo precisely
// because they build that one page's own hover-tooltip content shape
// rather than returning plain text.

// grid.meta.ParameterNumberByProductDisciplineAndParameterCategory is
// only populated this way for a recognized Meteorological-discipline
// category AND a parameter number grib2class.js's own lookup table for
// that category recognizes; for anything else (e.g. a center's
// local-use parameter number, like Discipline 0/Category 1/Number 251
// on CanSIPS's probability-of-near-normal products, which isn't in the
// public WMO moisture table) that lookup falls back to just the bare
// numeric code (grib2class.js's own info.js: `nf0(key)`), a number
// rather than a "Name(unit)" string - so this can't assume nameAndUnit
// is always a string, even once the `!nameAndUnit` check below has
// passed. grid.ParameterNameAndUnit is the same kind of fallback, used
// only when grid.meta isn't populated at all (non-Meteorological
// discipline). Failing all of that, this returns null so the caller can
// just omit the line rather than show "undefined".
function describeVariable (grid) {
    var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
    if (!nameAndUnit) return null;
    if (typeof nameAndUnit !== "string") return "Parameter " + nameAndUnit + " (unrecognized/local-use code)";

    var match = nameAndUnit.match(/^(.*?)\s*\(([^()]*)\)$/);
    return match ? (match[1] + " (" + match[2] + ")") : nameAndUnit;
}

// grid.meta.TypeOfFirstFixedSurface (set the same way as
// describeVariable's own field, same lookup-table mechanism) names the
// KIND of level this field is on, e.g. "Specified Height Level Above
// Ground" or "Isobaric Surface" - grib2class.js only reads Section 4's
// level-TYPE byte, not the scale/value bytes right after it (the actual
// height or pressure number, e.g. "2m" vs "10m"), so two domains both
// at "Specified Height Level Above Ground" can't be told apart any
// further than that here.
function describeLevel (grid) {
    return (grid.meta && grid.meta.TypeOfFirstFixedSurface) || null;
}

function pad2 (n) {
    return (n < 10 ? "0" : "") + n;
}

// grid.Year/Month/Day/Hour (Section 1) are the model's own reference
// ("run") time - plain numbers on the instance, not looked up through
// info.js since there's no code table involved.
function formatRunTime (grid) {
    if (grid.Year === null) return null;
    return grid.Year + "-" + pad2(grid.Month) + "-" + pad2(grid.Day) + " " + pad2(grid.Hour) + "Z";
}

// grib2class.js works out IndicatorOfUnitOfTimeRange's own human-
// readable text only to log it (see its own switch statement, right
// before it reads ForecastTimeInDefinedUnits) - never stored back onto
// the instance or into meta, so there's nothing to read here. This is
// the same lookup, kept as its own small table so a caller can show a
// forecast lead time too without reaching into the library's internals
// to get at it.
var FORECAST_TIME_UNITS = {
    0: "Minute", 1: "Hour", 2: "Day", 3: "Month", 4: "Year",
    5: "Decade (10 years)", 6: "Normal (30 years)", 7: "Century (100 years)",
    10: "3 hours", 11: "6 hours", 12: "12 hours", 13: "Second"
};

function formatForecastTime (grid) {
    if (grid.ForecastTimeInDefinedUnits === null) return null;
    var unit = FORECAST_TIME_UNITS[grid.IndicatorOfUnitOfTimeRange];
    return "+" + grid.ForecastTimeInDefinedUnits + (unit ? " " + unit : " (unit code " + grid.IndicatorOfUnitOfTimeRange + ")");
}

// grid.meta.TypeOfData (Section 1, octet 21 - see grib2class.js's own
// Section 1 parse) is "Analysis products", "Forecast products",
// "Perturbed forecast products" for an ensemble member, and so on -
// directly answers "is this a forecast or an analysis".
function describeType (grid) {
    return (grid.meta && grid.meta.TypeOfData) || null;
}

// grid.IdentificationOfCentre (Section 1's raw originating/generating-
// centre code - e.g. 54 = Montreal/CMC, 7 = NCEP/NOAA, 98 = ECMWF) gets
// a short, commonly-recognized agency name for these three specifically
// - the same special-casing grib2_solarchvision's own App.java uses for
// the "Based on data of the <agency>" credit line it draws above its own
// render (CMC/NOAA/ECMWF get a friendly name there too; everything else
// falls back to the raw decoded centre name). Any other centre here
// falls back to grid.meta.IdentificationOfCentre, the long official name
// grib2class.js's own info.js lookup table already resolves (e.g. "Tokyo
// (RSMC), Japan Meteorological Agency") - every centre gets a credit
// line this way, not just these three, matching App.java's own fallback.
var CENTRE_SHORT_NAMES = {
    54: "Canadian Meteorological Centre (CMC)",
    7: "National Centers for Environmental Prediction (NCEP/NOAA)",
    98: "European Centre for Medium-Range Weather Forecasts (ECMWF)"
};

function describeAttribution (grid) {
    var centre = CENTRE_SHORT_NAMES[grid.IdentificationOfCentre] || (grid.meta && grid.meta.IdentificationOfCentre);
    if (!centre) return null;
    return "Based on data of the " + centre;
}

// run time (Section 1's own reference time) plus the forecast lead time
// is the "valid" time - the actual moment this field describes (for an
// analysis, ForecastTimeInDefinedUnits is normally 0, so valid time
// just equals run time). grid.ForecastConvertedTime (grib2class.js's
// own field, computed right alongside ForecastTimeInDefinedUnits) is
// the lead time already converted to hours - exact for a plain hour/
// day/minute/second unit, only approximate for a Month/Year/Decade/
// Normal/Century one (none of those have a fixed length; grib2class.js's
// own conversion uses an average, e.g. 30.5 days/month) - reusing that
// rather than recomputing a separate, possibly-inconsistent calendar
// estimate.
function formatValidTime (grid) {
    if (grid.Year === null || grid.ForecastConvertedTime === null) return null;
    var runMs = Date.UTC(grid.Year, grid.Month - 1, grid.Day, grid.Hour, grid.Minute || 0, grid.Second || 0);
    var valid = new Date(runMs + grid.ForecastConvertedTime * 3600 * 1000);
    return valid.getUTCFullYear() + "-" + pad2(valid.getUTCMonth() + 1) + "-" + pad2(valid.getUTCDate()) + " " + pad2(valid.getUTCHours()) + "Z";
}

// Same "Name(unit)" string describeVariable reads, just keeping the
// unit half alone - for appending to a hovered or sampled value (e.g.
// "276.3 K") rather than the variable's own name, which a caller
// typically only needs to show once per domain rather than once per
// value. Same not-always-a-string caveat as describeVariable above
// applies here too - an unrecognized/local-use parameter number has no
// unit to extract, so this just returns null rather than crashing on
// it.
function describeUnit (grid) {
    var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
    if (!nameAndUnit || typeof nameAndUnit !== "string") return null;

    var match = nameAndUnit.match(/\(([^()]*)\)$/);
    return match ? match[1] : null;
}

// value is already a plain number; 3 significant-ish decimal places
// reads fine for both small percentages and large Pascal values alike
// without this needing to know the variable's own typical magnitude.
function roundForDisplay (value) {
    return (Math.round(value * 1000) / 1000).toString();
}

// value is a plain number (or null - "no data" - handled by the caller
// before this is reached).
function formatValueWithUnit (value, unit) {
    var text = roundForDisplay(value);
    return unit ? text + " " + unit : text;
}

module.exports = {
    describeVariable: describeVariable,
    describeLevel: describeLevel,
    describeType: describeType,
    describeAttribution: describeAttribution,
    formatRunTime: formatRunTime,
    formatForecastTime: formatForecastTime,
    formatValidTime: formatValidTime,
    describeUnit: describeUnit,
    roundForDisplay: roundForDisplay,
    formatValueWithUnit: formatValueWithUnit
};
