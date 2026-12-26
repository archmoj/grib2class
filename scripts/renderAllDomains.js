"use strict";

// CI entry point: for each of the 8 domains fetchLinks.js supports,
// downloads the current 00Z run's drybulb and windU/windV grib2 files
// at a fixed forecast hour, decodes them with grib2class, derives
// windspd (windDerive.js), and renders drybulb + windspd to a flat view
// + 3 fixed local views (renderDomainLayer.js), writing every PNG under
// OUT_DIR. One domain failing (a 404, a changed naming convention, a
// network hiccup) does not stop the others - this mirrors
// grib2_solarchvision's own xml-export.yml "collect whatever did
// succeed rather than losing everything over one bad range" philosophy
// (see that workflow's own comment on collect-all-models) - but the
// process still exits non-zero overall so CI visibly flags it.
//
// Run: node scripts/renderAllDomains.js [outDir]
// Env: GRIB2_RUN_HOUR (default 0), GRIB2_FORECAST_HOUR (default 24) -
// override only for manual/debug runs; the workflow itself always uses
// the defaults (run=00Z, forecast hour 24, per the plan agreed for this
// pipeline).

var fs = require("fs");
var path = require("path");
var createCanvas = require("canvas").createCanvas;
var grib2class = require("../grib2class.js");
var fetchLinks = require("../fetchLinks.js");
var renderDomainLayer = require("../renderDomainLayer.js");
var countGribMessages = require("../countGribMessages.js");

var OUT_DIR = process.argv[2] || process.env.OUT_DIR || "render-output";
var RUN_HOUR = process.env.GRIB2_RUN_HOUR !== undefined ? parseInt(process.env.GRIB2_RUN_HOUR, 10) : 0;
var FORECAST_HOUR = process.env.GRIB2_FORECAST_HOUR !== undefined ? parseInt(process.env.GRIB2_FORECAST_HOUR, 10) : 24;

function todayUtc() {
  var now = new Date();
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1, day: now.getUTCDate() };
}

var FETCH_TIMEOUT_MS = 30000;

// A descriptive User-Agent, since dd.weather.gc.ca (unlike
// nomads.ncep.noaa.gov, which tolerates an unset one) has been observed
// to reject or hang on requests with no User-Agent at all - undici's
// fetch (Node's built-in) sends none by default, unlike a browser.
var USER_AGENT = "grib2class-render-domain-layers (+https://github.com/archmoj/grib2class)";

// Wraps fetch() with a timeout (so a hang reads as "timed out" rather
// than hanging the whole job) and rethrows with the original failure's
// own `cause` appended to the message - a bare `fetch failed` from
// undici is just a wrapper; the useful detail (DNS failure, TLS error,
// connection reset, ...) lives one level down in err.cause and is
// otherwise silently dropped by a plain `err.message` log.
async function fetchWithDiagnostics(url, opts) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, FETCH_TIMEOUT_MS);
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

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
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
async function withRetries(attemptFn) {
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

async function fetchBuffer(url, opts) {
  return withRetries(async function () {
    var res = await fetchWithDiagnostics(url, opts);
    if (!res.ok) {
      throw new Error("GET " + res.status + " " + url);
    }
    return Buffer.from(await res.arrayBuffer());
  });
}

async function fetchText(url, opts) {
  return withRetries(async function () {
    var res = await fetchWithDiagnostics(url, opts);
    if (!res.ok) {
      throw new Error("GET " + res.status + " " + url);
    }
    return res.text();
  });
}

async function fetchGrib2Buffer(request) {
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

function decodeGrib2(buffer) {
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

function writeViews(domainDir, fieldLabel, views) {
  fs.writeFileSync(path.join(domainDir, fieldLabel + "-flat.png"), views.flat.png);
  Object.keys(views.local).forEach(function (station) {
    fs.writeFileSync(path.join(domainDir, fieldLabel + "-local-" + station + ".png"), views.local[station].png);
  });
}

async function renderDomain(domain, when) {
  var domainDir = path.join(OUT_DIR, domain);
  fs.mkdirSync(domainDir, { recursive: true });

  var drybulbBuffer = await fetchGrib2Buffer(fetchLinks.buildGrib2Request(domain, "drybulb", when));
  var drybulbGrid = decodeGrib2(drybulbBuffer);
  writeViews(domainDir, "drybulb", renderDomainLayer.renderFieldViews(drybulbGrid, createCanvas));

  var windUBuffer = await fetchGrib2Buffer(fetchLinks.buildGrib2Request(domain, "windU", when));
  var windVBuffer = await fetchGrib2Buffer(fetchLinks.buildGrib2Request(domain, "windV", when));
  var windUGrid = decodeGrib2(windUBuffer);
  var windVGrid = decodeGrib2(windVBuffer);
  var windspdGrid = renderDomainLayer.buildWindspdGrid(windUGrid, windVGrid);
  writeViews(domainDir, "windspd", renderDomainLayer.renderFieldViews(windspdGrid, createCanvas));
}

async function main() {
  var when = Object.assign(todayUtc(), { runHour: RUN_HOUR, forecastHour: FORECAST_HOUR });
  console.log("Rendering run=" + when.year + "-" + when.month + "-" + when.day + " " +
    when.runHour + "Z, forecast hour " + when.forecastHour + ", into " + OUT_DIR);

  var failedDomains = [];
  for (var i = 0; i < fetchLinks.SUPPORTED_DOMAINS.length; i++) {
    var domain = fetchLinks.SUPPORTED_DOMAINS[i];
    try {
      console.log("[" + domain + "] rendering...");
      await renderDomain(domain, when);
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
