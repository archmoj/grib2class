"use strict";

// CI entry point for the full per-domain pipeline - not rendering alone:
// for each of the 8 domains fetchLinks.js supports, (1) downloads the
// current 00Z run's drybulb and windU/windV grib2 files at a fixed
// forecast hour, (2) decodes them with grib2class, (3) post-processes
// the decoded windU/windV into derived windspd/winddir (windDerive.js
// via renderDomainLayer.js), then (4) renders drybulb + windspd +
// winddir to a flat view + 3 fixed local views (renderDomainLayer.js,
// colorscale included), writing every PNG into OUT_DIR directly (no
// per-domain subfolder - every domain's files for one run share the
// same valid time, so they belong together). One domain failing (a 404,
// a changed naming convention, a network hiccup) does not stop the
// others - this mirrors grib2_solarchvision's own xml-export.yml
// "collect whatever did succeed rather than losing everything over one
// bad range" philosophy (see that workflow's own comment on
// collect-all-models) - but the process still exits non-zero overall so
// CI visibly flags it. A domain whose own native forecast range doesn't
// reach the requested hour (see maxForecastHourFor() below) is skipped
// outright, before any of the 4 steps above, rather than attempted and
// failed.
//
// Every filename is <validTime>_<field>-<view>_<DOMAIN>_<runHour>Z.png -
// e.g. "20261227T00Z_windspd-local-Toronto_HRDPS_00Z.png" - the valid
// time (run time + forecast hour, shared by every domain in one run,
// since they all use the same run hour and forecast hour) as a sortable
// prefix, the domain + run hour as a suffix so files from different
// domains/runs never collide once everything lives in one flat
// directory together.
//
// Run: node scripts/buildDomainLayers.js [outDir]
// Env: GRIB2_RUN_HOUR (default 0, the workflow never overrides this),
// GRIB2_FORECAST_HOUR (default 24, used only for a manual/debug run with
// no override) - build-domain-layers.yml's own build job runs this
// script once per matrix entry, each with its own GRIB2_FORECAST_HOUR
// (3, 6, 9, ... 72), in parallel, rather than once with the default.

var fs = require("fs");
var path = require("path");
var createCanvas = require("canvas").createCanvas;
var grib2class = require("../grib2class.js");
var fetchLinks = require("../fetchLinks.js");
var renderDomainLayer = require("../renderDomainLayer.js");
var countGribMessages = require("../countGribMessages.js");

var OUT_DIR = process.argv[2] || process.env.OUT_DIR || "build-output";
var RUN_HOUR = process.env.GRIB2_RUN_HOUR !== undefined ? parseInt(process.env.GRIB2_RUN_HOUR, 10) : 0;
var FORECAST_HOUR = process.env.GRIB2_FORECAST_HOUR !== undefined ? parseInt(process.env.GRIB2_FORECAST_HOUR, 10) : 24;

function todayUtc () {
    var now = new Date();
    return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() };
}

function pad (n, width) {
    var s = String(Math.trunc(n));
    while (s.length < width) s = "0" + s;
    return s;
}

// The valid time (run time + forecast hour) all 8 domains share for one
// run of this script, as a filename-safe "YYYYMMDDTHHz" prefix -
// computed directly from `when` (run date/hour + forecast hour) rather
// than from each decoded grid's own describe.formatValidTime(grid) (it
// returns the same moment, but as "YYYY-MM-DD HHZ" - a space isn't
// filename-safe - and recomputing it per grid would do the same
// arithmetic 8 times over for a value that's identical across every
// domain in a single run anyway).
function validTimePrefix (when) {
    var runMs = Date.UTC(when.year, when.month - 1, when.day, when.runHour, 0, 0);
    var valid = new Date(runMs + when.forecastHour * 3600 * 1000);
    return valid.getUTCFullYear() + pad(valid.getUTCMonth() + 1, 2) + pad(valid.getUTCDate(), 2) +
    "T" + pad(valid.getUTCHours(), 2) + "Z";
}

var FETCH_TIMEOUT_MS = 30000;

// A descriptive User-Agent, since dd.weather.gc.ca (unlike
// nomads.ncep.noaa.gov, which tolerates an unset one) has been observed
// to reject or hang on requests with no User-Agent at all - undici's
// fetch (Node's built-in) sends none by default, unlike a browser.
var USER_AGENT = "grib2class-build-domain-layers (+https://github.com/archmoj/grib2class)";

// Wraps fetch() with a timeout (so a hang reads as "timed out" rather
// than hanging the whole job) and rethrows with the original failure's
// own `cause` appended to the message - a bare `fetch failed` from
// undici is just a wrapper; the useful detail (DNS failure, TLS error,
// connection reset, ...) lives one level down in err.cause and is
// otherwise silently dropped by a plain `err.message` log.
async function fetchWithDiagnostics (url, opts) {
    var controller = new AbortController();
    var timer = setTimeout(function () {
        controller.abort();
    }, FETCH_TIMEOUT_MS);
    try {
        return await fetch(url, Object.assign({}, opts, {
            signal: controller.signal,
            headers: Object.assign({ "User-Agent": USER_AGENT }, opts && opts.headers)
        }));
    } catch (err) {
        if (err.name === "AbortError") {
            throw new Error("timed out after " + FETCH_TIMEOUT_MS + "ms: " + url);
        }
        var cause = err && err.cause ? (err.cause.message || err.cause.code || String(err.cause)) : null;
        throw new Error((cause ? err.message + " (" + cause + ")" : err.message) + ": " + url);
    } finally {
        clearTimeout(timer);
    }
}

function sleep (ms) {
    return new Promise(function (resolve) {
        setTimeout(resolve, ms);
    });
}

// dd.weather.gc.ca in particular (CMC) has been observed to intermittently
// fail individual connection attempts under load (a "Connect Timeout
// Error" well inside this script's own 30s fetchWithDiagnostics timeout -
// that number is undici's own internal default connect timeout, a
// separate, shorter clock) while other requests to the very same host
// succeed moments later in the same run - a transient flakiness pattern,
// not a hard block (nomads.ncep.noaa.gov hasn't shown it). Retrying a
// few times with a short, increasing delay is the standard mitigation
// for exactly this shape of failure, rather than giving up on the whole
// domain over one bad connection attempt.
var FETCH_RETRY_DELAYS_MS = [2000, 5000];

// Retries the WHOLE of `attemptFn` (connect through reading the full
// response body), not just the initial connection - RDPS's own
// "terminated" failure (a dropped connection mid-transfer, not at
// connect time) showed a retry scoped to only the fetch() call and not
// the body read after it would miss exactly that failure mode, since by
// then a (still truthy, still `.ok`) Response has already been handed
// back and the only thing left to fail is awaiting its body.
async function withRetries (attemptFn) {
    var lastErr;
    for (var attempt = 0; attempt <= FETCH_RETRY_DELAYS_MS.length; attempt++) {
        try {
            return await attemptFn();
        } catch (err) {
            lastErr = err;
            if (attempt < FETCH_RETRY_DELAYS_MS.length) {
                console.error("  retrying after: " + err.message);
                await sleep(FETCH_RETRY_DELAYS_MS[attempt]);
            }
        }
    }
    throw lastErr;
}

async function fetchBuffer (url, opts) {
    return withRetries(async function () {
        var res = await fetchWithDiagnostics(url, opts);
        if (!res.ok) {
            throw new Error("GET " + res.status + " " + url);
        }
        return Buffer.from(await res.arrayBuffer());
    });
}

async function fetchText (url, opts) {
    return withRetries(async function () {
        var res = await fetchWithDiagnostics(url, opts);
        if (!res.ok) {
            throw new Error("GET " + res.status + " " + url);
        }
        return res.text();
    });
}

async function fetchGrib2Buffer (request) {
    if (request.kind === "direct") {
        return fetchBuffer(request.url);
    }

  // RRFS's own two-step byte-range fetch: the .idx file's text tells us
  // where the one message we want starts and ends within the full file.
    var idxText = await fetchText(request.indexUrl);
    var range = fetchLinks.parseRrfsIndexRange(idxText, request.match);
    if (!range) {
        throw new Error("no matching record (" + request.match.var + "/" + request.match.level + ") in " + request.indexUrl);
    }

    return fetchBuffer(request.url, { headers: { Range: "bytes=" + range.start + "-" + range.end } });
}

function decodeGrib2 (buffer) {
    var numMembers = countGribMessages(buffer);
  // jpeg2000decoder is needed for every CMC domain here (GEPS/REPS/GDPS/
  // RDPS/HRDPS all publish JPEG2000-packed grids, Data Representation
  // Template 5.40 - see README.md's own option table); harmless to pass
  // unconditionally for the NOAA domains too, since .parse() only ever
  // calls it for a message that's actually JPEG2000-packed.
    var grid = new grib2class({ numMembers: numMembers, log: false, jpeg2000decoder: grib2class.jpeg2000decoder });
    grid.parse(buffer);
    return grid;
}

// Some domains simply don't publish this far out, regardless of which
// decoder/hostname is asked - a request past the domain's own native
// forecast range is not a transient failure the way a timeout or a
// changed naming convention is, so it shouldn't be retried, logged as a
// FAILED domain, or counted toward the job's exit code the way those
// are (build-domain-layers.yml's own matrix runs every 3-hourly hour
// from 3 to 72, so this is reached routinely once an hour passes a
// domain's own ceiling, not just in a manual edge-case run).
//
// Ceilings (ECCC's own HRDPS readme at
// https://eccc-msc.github.io/open-data/msc-data/nwp_hrdps/readme_hrdps-datamart_en,
// NOAA/NCEP's HRRR page at
// https://emc.ncep.noaa.gov/emc/pages/numerical_forecast_systems/hrrr.php,
// and NOAA's RRFS implementation notice at
// https://www.weather.gov/media/notification/pdf_2026/scn26-048_Updated_RRFS_and_REFS_Implementation_aad.pdf):
//   - HRDPS: 48h at every run hour (00/06/12/18Z all cap at 48h).
//   - HRRR: 48h at the 4 "extended" cycles (00/06/12/18Z), 18h at every
//     other hourly cycle.
//   - RRFS (the deterministic 2dfld product fetchLinks.js's own
//     buildRrfsRequest() reads): 84h at the same 4 extended cycles, 18h
//     otherwise - in practice this never binds within this workflow's
//     own 3-72h range at runHour 0, but is included for correctness if
//     GRIB2_RUN_HOUR is ever overridden for a manual/debug run.
// Every other domain here (GEPS, REPS, GDPS, RDPS, GFS) natively
// publishes well past 72h at every run hour, so none needs an entry.
function maxForecastHourFor (domain, runHour) {
    var isExtendedCycle = runHour % 6 === 0;
    if (domain === "HRDPS") return 48;
    if (domain === "HRRR") return isExtendedCycle ? 48 : 18;
    if (domain === "RRFS") return isExtendedCycle ? 84 : 18;
    return Infinity;
}

// filename: <validTime>_<fieldLabel>-<viewLabel>_<DOMAIN>_<runHour>Z.png
function outputFilename (validTime, fieldLabel, viewLabel, domain, runHourStr) {
    return validTime + "_" + fieldLabel + "-" + viewLabel + "_" + domain + "_" + runHourStr + "Z.png";
}

function writeViews (validTime, domain, runHourStr, fieldLabel, views) {
    fs.writeFileSync(path.join(OUT_DIR, outputFilename(validTime, fieldLabel, "flat", domain, runHourStr)), views.flat.png);
    Object.keys(views.local).forEach(function (station) {
        fs.writeFileSync(
      path.join(OUT_DIR, outputFilename(validTime, fieldLabel, "local-" + station, domain, runHourStr)),
      views.local[station].png);
    });
}

async function buildDomain (domain, when, validTime, runHourStr) {
    var drybulbBuffer = await fetchGrib2Buffer(fetchLinks.buildGrib2Request(domain, "drybulb", when));
    var drybulbGrid = decodeGrib2(drybulbBuffer);
    writeViews(validTime, domain, runHourStr, "drybulb", renderDomainLayer.renderFieldViews(drybulbGrid, createCanvas));

    var windUBuffer = await fetchGrib2Buffer(fetchLinks.buildGrib2Request(domain, "windU", when));
    var windVBuffer = await fetchGrib2Buffer(fetchLinks.buildGrib2Request(domain, "windV", when));
    var windUGrid = decodeGrib2(windUBuffer);
    var windVGrid = decodeGrib2(windVBuffer);
    var derivedWind = renderDomainLayer.buildWindDerivedGrids(windUGrid, windVGrid);
    writeViews(validTime, domain, runHourStr, "windspd",
    renderDomainLayer.renderFieldViews(derivedWind.windspdGrid, createCanvas, "m s-1"));
    writeViews(validTime, domain, runHourStr, "winddir",
    renderDomainLayer.renderFieldViews(derivedWind.winddirGrid, createCanvas, "deg"));
}

async function main () {
    var when = Object.assign(todayUtc(), { runHour: RUN_HOUR, forecastHour: FORECAST_HOUR });
    var validTime = validTimePrefix(when);
    var runHourStr = pad(RUN_HOUR, 2);

    fs.mkdirSync(OUT_DIR, { recursive: true });
    console.log("Building run=" + when.year + "-" + when.month + "-" + when.day + " " +
    runHourStr + "Z, forecast hour " + when.forecastHour + " (valid " + validTime + "), into " + OUT_DIR);

    var failedDomains = [];
    for (var i = 0; i < fetchLinks.SUPPORTED_DOMAINS.length; i++) {
        var domain = fetchLinks.SUPPORTED_DOMAINS[i];
        var maxHour = maxForecastHourFor(domain, RUN_HOUR);
        if (when.forecastHour > maxHour) {
            console.log("[" + domain + "] skipped: forecast hour " + when.forecastHour +
            " is past this domain's own " + maxHour + "h native range at " + runHourStr + "Z.");
            continue;
        }
        try {
            console.log("[" + domain + "] fetching, decoding, post-processing, rendering...");
            await buildDomain(domain, when, validTime, runHourStr);
            console.log("[" + domain + "] done.");
        } catch (err) {
            console.error("[" + domain + "] FAILED: " + err.message);
            failedDomains.push(domain);
        }
    }

    if (failedDomains.length > 0) {
        console.error("Domains that failed: " + failedDomains.join(", "));
        process.exitCode = 1;
    }
}

main();
