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

async function fetchGrib2Buffer(request) {
  if (request.kind === "direct") {
    var res = await fetch(request.url);
    if (!res.ok) {
      throw new Error("GET " + res.status + " " + request.url);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  // RRFS's own two-step byte-range fetch: the .idx file's text tells us
  // where the one message we want starts and ends within the full file.
  var idxRes = await fetch(request.indexUrl);
  if (!idxRes.ok) {
    throw new Error("GET " + idxRes.status + " " + request.indexUrl);
  }
  var idxText = await idxRes.text();
  var range = fetchLinks.parseRrfsIndexRange(idxText, request.match);
  if (!range) {
    throw new Error("no matching record (" + request.match.var + "/" + request.match.level + ") in " + request.indexUrl);
  }

  var rangeRes = await fetch(request.url, { headers: { Range: "bytes=" + range.start + "-" + range.end } });
  if (!rangeRes.ok) {
    throw new Error("GET " + rangeRes.status + " " + request.url + " (range " + range.start + "-" + range.end + ")");
  }
  return Buffer.from(await rangeRes.arrayBuffer());
}

function decodeGrib2(buffer) {
  var numMembers = countGribMessages(buffer);
  var grid = new grib2class({ numMembers: numMembers, log: false });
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
