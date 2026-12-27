"use strict";

// Detects which forecast hours build-domain-layers.yml's own "build"
// matrix left incomplete, and hands the workflow's "repair" job a
// dynamic matrix of exactly those hours to retry - the same
// detect-then-repair shape solarchvision_bim's own xml-export.yml uses
// (its reconcile_exports.py, see that script's own module docstring),
// adapted from "did every domain/range XML export land" to "did every
// forecast hour's PNG set land, for every domain that hour is expected
// to cover". Partial matrix-leg failures here are routine, not rare: a
// single flaky fetch (dd.weather.gc.ca/nomads.ncep.noaa.gov both show
// transient connect timeouts under load - see buildDomainLayers.js's
// own comment on FETCH_RETRY_DELAYS_MS) surviving past its own
// in-process retries and build-domain-layers.yml's own per-job
// nick-fields/retry is the common failure this exists to catch, not an
// edge case.
//
// "Complete" for one forecast hour means: every domain that hour is
// actually expected to cover (fetchLinks.js's own maxForecastHourFor()
// decides this - a domain genuinely skipped because the hour is past
// its native range, e.g. HRDPS past 48h, is not missing and doesn't
// count against completeness) has all 3 fields (drybulb, windspd,
// winddir) x 4 views (flat + 3 local stations) = 12 PNGs present in
// that hour's own downloaded artifact folder. The exact valid-time date
// prefix in each filename is deliberately not checked here (it is
// identical across every domain within one run anyway, per
// buildDomainLayers.js's own validTimePrefix()) - only the
// "<field>-<view>_<DOMAIN>_00Z.png" suffix buildDomainLayers.js's own
// outputFilename() always produces, so a same-day re-run (e.g. this
// script running against an older cached download) doesn't spuriously
// mismatch on the date.
//
// forecast_hours.json (same directory) is read directly rather than
// re-deriving the hour list from the workflow file, so there is exactly
// one list of what the full run is supposed to cover - the same
// generate-matrix job in build-domain-layers.yml reads it too, for the
// same one-authoritative-source reason xml_export_matrix.json's own
// comment in solarchvision_bim's xml-export.yml gives.
//
// Usage: node reconcile_domain_layers.js <downloaded-artifacts-root>
// Expects <root>/domain-layers-fh<N>/ for each forecast hour N in
// forecast_hours.json (actions/download-artifact's own default
// one-subfolder-per-artifact layout when given a glob `pattern`) - a
// forecast hour whose folder is entirely missing (its matrix instance
// never reached the upload step at all) is treated the same as one
// whose folder exists but is short some files.
//
// Sets two GitHub Actions step outputs when run in a workflow
// (GITHUB_OUTPUT is set): needs_repair ("true"/"false") and
// repair_candidates (a JSON object shaped exactly like this same
// forecast_hours.json, but containing only the incomplete hours) ready
// to pass straight into repair's own `strategy.matrix` via fromJson().

var fs = require("fs");
var path = require("path");
var fetchLinks = require("../../fetchLinks.js");

var RUN_HOUR = 0; // build-domain-layers.yml always runs 00Z.
var RUN_HOUR_STR = "00";
var FIELDS = ["drybulb", "windspd", "winddir"];
var VIEWS = ["flat", "local-Toronto", "local-Montreal", "local-Vancouver"];

function expectedSuffixesFor (domain) {
    var suffixes = [];
    FIELDS.forEach(function (field) {
        VIEWS.forEach(function (view) {
            suffixes.push("_" + field + "-" + view + "_" + domain + "_" + RUN_HOUR_STR + "Z.png");
        });
    });
    return suffixes;
}

function isForecastHourComplete (forecastHour, filesInFolder) {
    var expectedDomains = fetchLinks.SUPPORTED_DOMAINS.filter(function (domain) {
        return forecastHour <= fetchLinks.maxForecastHourFor(domain, RUN_HOUR);
    });
    return expectedDomains.every(function (domain) {
        return expectedSuffixesFor(domain).every(function (suffix) {
            return filesInFolder.some(function (filename) {
                return filename.lastIndexOf(suffix) === filename.length - suffix.length;
            });
        });
    });
}

function main () {
    var artifactsRoot = process.argv[2];
    if (!artifactsRoot) {
        console.error("Usage: node reconcile_domain_layers.js <downloaded-artifacts-root>");
        process.exit(2);
    }

    var forecastHours = JSON.parse(
    fs.readFileSync(path.join(__dirname, "forecast_hours.json"), "utf8")
  ).forecast_hour;

    var incomplete = [];
    var summaryLines = [];

    forecastHours.forEach(function (forecastHour) {
        var folder = path.join(artifactsRoot, "domain-layers-fh" + forecastHour);
        var filesInFolder = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
        var complete = isForecastHourComplete(forecastHour, filesInFolder);
        summaryLines.push("fh" + forecastHour + ": " + (complete ? "complete" : "INCOMPLETE") +
      " (" + filesInFolder.length + " files)");
        if (!complete) incomplete.push(forecastHour);
    });

    console.log(summaryLines.join("\n"));
    console.log("");
    if (incomplete.length > 0) {
        console.log(incomplete.length + "/" + forecastHours.length +
      " forecast hour(s) need repair: " + incomplete.join(", "));
    } else {
        console.log("All " + forecastHours.length + " forecast hours complete.");
    }

    var githubOutput = process.env.GITHUB_OUTPUT;
    if (githubOutput) {
        fs.appendFileSync(githubOutput, "needs_repair=" + (incomplete.length > 0) + "\n");
        fs.appendFileSync(githubOutput, "repair_candidates=" + JSON.stringify({ forecast_hour: incomplete }) + "\n");
    }
}

main();
