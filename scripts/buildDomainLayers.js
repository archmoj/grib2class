"use strict";

// CI entry point for the full per-domain pipeline - not rendering alone:
// for each of the 9 domains fetchLinks.js supports, (1) downloads the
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
// reach the requested hour (see fetchLinks.js's own
// maxForecastHourFor()) is skipped outright, before any of the 4 steps
// above, rather than attempted and failed. A domain that already has
// every one of its 12 expected files sitting in OUT_DIR from an earlier
// attempt (see domainOutputAlreadyComplete() below) is skipped the same
// way - this is what lets build-domain-layers.yml's own nick-fields/
// retry and repair-job re-invocations resume (only the domains that
// actually failed get redone) rather than rebuilding every domain from
// scratch on every attempt.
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

// The valid time (run time + forecast hour) all 9 domains share for one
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

// RRFS's own ".idx" (NOAA colon-delimited text, record offsets only - an
// end has to be inferred from the next record's own start) and IFS's own
// ".index" (ECMWF JSON-Lines, each record already carrying both an
// offset and a length) need different parsers over the same two-step
// fetch-index-then-range-GET shape - request.indexFormat (set by
// fetchLinks.js's own buildRrfsRequest()/buildIfsRequest()) picks which.
var INDEX_PARSERS = {
    noaa: fetchLinks.parseRrfsIndexRange,
    ecmwf: fetchLinks.parseEcmwfIndexRange
};

async function fetchGrib2Buffer (request) {
    if (request.kind === "direct") {
        return fetchBuffer(request.url);
    }

  // The matching domain's own two-step byte-range fetch: the index file's
  // text tells us where the one message we want starts and ends within
  // the full file.
    var idxText = await fetchText(request.indexUrl);
    var parseIndexRange = INDEX_PARSERS[request.indexFormat];
    var range = parseIndexRange(idxText, request.match);
    if (!range) {
        throw new Error("no matching record (" + JSON.stringify(request.match) + ") in " + request.indexUrl);
    }

    return fetchBuffer(request.url, { headers: { Range: "bytes=" + range.start + "-" + range.end } });
}

function decodeGrib2 (buffer) {
    var numMembers = countGribMessages(buffer);
  // jpeg2000decoder is needed for every CMC domain here (GEPS/REPS/GDPS/
  // RDPS/HRDPS all publish JPEG2000-packed grids, Data Representation
  // Template 5.40 - see README.md's own option table); ccsdsDecoder is
  // needed for IFS (Data Representation Template 5.42, CCSDS/AEC
  // packing). Harmless to pass both unconditionally for every domain,
  // since .parse() only ever calls the one matching a given message's
  // own template.
    var grid = new grib2class({
        numMembers: numMembers,
        log: false,
        jpeg2000decoder: grib2class.jpeg2000decoder,
        ccsdsDecoder: grib2class.ccsdsDecoder
    });
    grid.parse(buffer);
    return grid;
}

// filename: <validTime>_<fieldLabel>-<viewLabel>_<DOMAIN>_<runHour>Z.png
function outputFilename (validTime, fieldLabel, viewLabel, domain, runHourStr) {
    return validTime + "_" + fieldLabel + "-" + viewLabel + "_" + domain + "_" + runHourStr + "Z.png";
}

// The 12 filenames (3 fields x [flat + one per renderDomainLayer.js's
// own STATIONS]) one successful domain always produces - reusing
// STATIONS here rather than a second, hand-copied view-label list keeps
// this in lockstep with writeViews()/renderFieldViews()'s own actual
// output shape, the same one-authoritative-source reasoning
// fetchLinks.js's own maxForecastHourFor() comment gives.
var FIELD_LABELS = ["drybulb", "windspd", "winddir"];
function expectedOutputFilenames (validTime, domain, runHourStr) {
    var viewLabels = ["flat"].concat(renderDomainLayer.STATIONS.map(function (station) {
        return "local-" + station.name;
    }));
    var filenames = [];
    FIELD_LABELS.forEach(function (fieldLabel) {
        viewLabels.forEach(function (viewLabel) {
            filenames.push(outputFilename(validTime, fieldLabel, viewLabel, domain, runHourStr));
        });
    });
    return filenames;
}

// Lets a retried/repaired attempt resume rather than redo: both
// build-domain-layers.yml's own nick-fields/retry (same job, same
// runner, so OUT_DIR already has whatever the first attempt wrote) and
// its repair job (a fresh runner, but seeded first from this hour's own
// existing partial artifact - see that job's own "Download this hour's
// existing partial artifact" step) call this script again with the same
// OUT_DIR contents already in place. Without this check, either one
// would re-fetch and re-render every domain from scratch, including the
// ones that already succeeded, on every attempt - wasteful, and exactly
// the "do we only attempt the domains that failed?" gap worth closing
// rather than accepting. A domain only counts as already complete when
// every one of its 12 expected files is present; any single missing
// file (a partially-written domain from an attempt that died mid-way)
// still gets retried in full, since buildDomain() below has no
// per-field/per-view resumption of its own.
function domainOutputAlreadyComplete (validTime, domain, runHourStr) {
    return expectedOutputFilenames(validTime, domain, runHourStr).every(function (filename) {
        return fs.existsSync(path.join(OUT_DIR, filename));
    });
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
        var maxHour = fetchLinks.maxForecastHourFor(domain, RUN_HOUR);
        if (when.forecastHour > maxHour) {
            console.log("[" + domain + "] skipped: forecast hour " + when.forecastHour +
            " is past this domain's own " + maxHour + "h native range at " + runHourStr + "Z.");
            continue;
        }
        if (domainOutputAlreadyComplete(validTime, domain, runHourStr)) {
            console.log("[" + domain + "] already complete, skipping (resumed from a previous attempt).");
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
