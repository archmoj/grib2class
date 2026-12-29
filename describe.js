"use strict";

// Turns a decoded grib2class grid's metadata fields into human-readable
// text - what variable this is, its level, product type, run/forecast/
// valid times, unit - plus two display-formatting helpers
// (roundForDisplay/formatValueWithUnit). Every function here is pure: a
// grid (or plain value) in, a string or null out.

// grid.meta's own lookup can fall back to a bare numeric code (a
// center's local-use parameter number not in the public WMO table)
// rather than a "Name(unit)" string, so this can't assume nameAndUnit is
// always a string. Returns null if nothing usable is found, so the
// caller can just omit the line.
function describeVariable (grid) {
    var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
    if (!nameAndUnit) return null;
    if (typeof nameAndUnit !== "string") return "Parameter " + nameAndUnit + " (unrecognized/local-use code)";

    var match = nameAndUnit.match(/^(.*?)\s*\(([^()]*)\)$/);
    return match ? (match[1] + " (" + match[2] + ")") : nameAndUnit;
}

// Names the KIND of level, e.g. "Specified Height Level Above Ground" -
// only the level-TYPE byte is read, not the actual height/pressure
// value, so two domains at the same level type read identically here.
function describeLevel (grid) {
    return (grid.meta && grid.meta.TypeOfFirstFixedSurface) || null;
}

function pad2 (n) {
    return (n < 10 ? "0" : "") + n;
}

// grid.Year/Month/Day/Hour are the model's own reference ("run") time.
function formatRunTime (grid) {
    if (grid.Year === null) return null;
    return grid.Year + "-" + pad2(grid.Month) + "-" + pad2(grid.Day) + " " + pad2(grid.Hour) + "Z";
}

// grib2class.js only logs this lookup, never stores it - kept as its
// own table here so a caller can show a forecast lead time.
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

// "Analysis products", "Forecast products", "Perturbed forecast
// products" for an ensemble member, and so on.
function describeType (grid) {
    return (grid.meta && grid.meta.TypeOfData) || null;
}

// A short, friendly agency name for these three specifically (matching
// grib2_solarchvision's own credit line); any other centre falls back
// to grid.meta's own long official name (e.g. "Tokyo (RSMC), Japan
// Meteorological Agency"), so every centre gets a credit line.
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

// Run time plus the forecast lead time is the "valid" time - the actual
// moment this field describes (for an analysis, lead time is normally
// 0). grid.ForecastConvertedTime is the lead time already in hours -
// exact for hour/day/minute/second, only approximate for a
// Month/Year/Decade/Century unit (grib2class.js's own conversion uses
// an average length for those).
function formatValidTime (grid) {
    if (grid.Year === null || grid.ForecastConvertedTime === null) return null;
    var runMs = Date.UTC(grid.Year, grid.Month - 1, grid.Day, grid.Hour, grid.Minute || 0, grid.Second || 0);
    var valid = new Date(runMs + grid.ForecastConvertedTime * 3600 * 1000);
    return valid.getUTCFullYear() + "-" + pad2(valid.getUTCMonth() + 1) + "-" + pad2(valid.getUTCDate()) + " " + pad2(valid.getUTCHours()) + "Z";
}

// Same "Name(unit)" string describeVariable reads, keeping only the
// unit half, for appending to a value (e.g. "276.3 K"). Same
// not-always-a-string caveat applies.
function describeUnit (grid) {
    var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
    if (!nameAndUnit || typeof nameAndUnit !== "string") return null;

    var match = nameAndUnit.match(/\(([^()]*)\)$/);
    return match ? match[1] : null;
}

// 3 decimal places reads fine for both small percentages and large
// Pascal values without knowing the variable's typical magnitude.
function roundForDisplay (value) {
    return (Math.round(value * 1000) / 1000).toString();
}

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
