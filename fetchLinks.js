"use strict";

// Builds the real download request(s) for one field (drybulb, windU or
// windV) of one domain's current-run grib2 file, the same way
// grib2_solarchvision's own App.java builds them (getGrib2Link() /
// getGrib2Filename(), plus rrfsMatchLayerInIndex() for RRFS's byte-range
// path, and its own ECMWF branch of the same fetch loop for IFS's) - see
// that project for the much larger general case (every domain/layer/level
// grib2_solarchvision itself supports). This file covers the 9 domains
// grib2class can decode (CMC's 5, NOAA's 3, and ECMWF's IFS, added here
// 2026-12-27 - grib2class.js has been able to decode IFS's own Data
// Representation Template 5.42, CCSDS/AEC packing, via its own
// ccsdsDecoder.js since v2.3.0; this file is just what was missing to
// actually fetch it) and the 2 fields a caller actually needs to fetch -
// drybulb (temperature) and windU/windV, from which windspd/winddir are
// derived after decode (grib2_solarchvision never fetches windspd/
// winddir as their own file either - see its own LAYER_windspd comment).
//
// This module is pure: it only builds URLs and (for RRFS/IFS) works out a
// byte range from an already-fetched index file's text. It does no
// network I/O itself - a caller fetches whatever it returns.
//
// Every domain's quirk below is a deliberate, narrow copy of
// grib2_solarchvision's own domain table and link/filename functions,
// not an independent reimplementation. If CMC or NOAA ever renames a
// product or changes a convention, grib2_solarchvision's own App.java is
// the one place that gets fixed first (it runs daily); this table's
// matching entry needs the same fix applied by hand afterward. A fetch
// that starts 404ing is the signal to go re-check it there.

function pad (n, width) {
    var s = String(Math.trunc(n));
    while (s.length < width) s = "0" + s;
    return s;
}

function ymd (year, month, day) {
    return String(year) + pad(month, 2) + pad(day, 2);
}

// CMC (dd.weather.gc.ca) domains. All 5 share the same link shape:
//   base + YYYYMMDD + "/WXO-DD/" + path + "/" + run + "/" + fhour + "/" + filename
// and differ only in how `filename` itself is put together:
//   "generic" (GEPS):  prefix_FIELD_grid_YYYYMMDDHH_Pfff + ext
//   "dated"   (others): YYYYMMDDTrunZ_prefix_FIELD_grid_PTfffH + ext
var CMC_BASE = "https://dd.weather.gc.ca/";

var CMC_DOMAINS = {
    GEPS: {
        path: "ensemble/geps/grib2/raw",
        prefix: "CMC_geps-raw",
        grid: "latlon0p5x0p5",
        ext: "_allmbrs.grib2",
        filenameStyle: "generic",
        field: { drybulb: "TMP_TGL_2m", windU: "UGRD_TGL_10m", windV: "VGRD_TGL_10m" }
    },
    REPS: {
        path: "ensemble/reps/10km/grib2",
        prefix: "MSC_REPS",
        grid: "RLatLon0.09x0.09",
        ext: ".grib2",
        filenameStyle: "dated",
        field: { drybulb: "TMP_AGL-2m", windU: "UGRD_AGL-10m", windV: "VGRD_AGL-10m" }
    },
  // GDPS/RDPS run through App.java's own friendly-rename .replace() chain
  // (TMP_->AirTemp_, UGRD_->WindU_, VGRD_->WindV_); the resolved strings
  // are inlined directly below rather than re-porting that chain, since
  // only these 3 fields are in scope here.
    GDPS: {
        path: "model_gdps/15km",
        prefix: "MSC_GDPS",
        grid: "LatLon0.15",
        ext: ".grib2",
        filenameStyle: "dated",
        field: { drybulb: "AirTemp_AGL-2m", windU: "WindU_AGL-10m", windV: "WindV_AGL-10m" }
    },
    RDPS: {
        path: "model_rdps/10km",
        prefix: "MSC_RDPS",
        grid: "RLatLon0.09",
        ext: ".grib2",
        filenameStyle: "dated",
        field: { drybulb: "AirTemp_AGL-2m", windU: "WindU_AGL-10m", windV: "WindV_AGL-10m" }
    },
  // HRDPS goes through the same "REPS/HRDPS" filename branch as REPS
  // (no rename chain applied), so its field tokens stay as the raw
  // GRIB2-style names, unlike GDPS/RDPS above.
    HRDPS: {
        path: "model_hrdps/continental/2.5km",
        prefix: "MSC_HRDPS",
        grid: "RLatLon0.0225",
        ext: ".grib2",
        filenameStyle: "dated",
        field: { drybulb: "TMP_AGL-2m", windU: "UGRD_AGL-10m", windV: "VGRD_AGL-10m" }
    }
};

function buildCmcRequest (domainName, field, when) {
    var cfg = CMC_DOMAINS[domainName];
    var date = ymd(when.year, when.month, when.day);
    var run = pad(when.runHour, 2);
    var fhour = pad(when.forecastHour, 3);
    var fieldToken = cfg.field[field];

    var filename;
    if (cfg.filenameStyle === "generic") {
        filename = cfg.prefix + "_" + fieldToken + "_" + cfg.grid + "_" +
      date + run + "_P" + fhour + cfg.ext;
    } else {
        filename = date + "T" + run + "Z_" + cfg.prefix + "_" + fieldToken +
      "_" + cfg.grid + "_PT" + fhour + "H" + cfg.ext;
    }

    var url = CMC_BASE + date + "/WXO-DD/" + cfg.path + "/" + run + "/" +
    fhour + "/" + filename;

    return { kind: "direct", url: url, filename: filename };
}

// NOAA grib-filter domains (GFS, HRRR): the "filter" CGI script itself
// subsets the file server-side to just the requested var/level/bbox, so
// the response it returns IS the whole (already-filtered) file - no
// local byte-range step needed, unlike RRFS below.
var NOAA_FILTER_DOMAINS = {
    GFS: {
        script: "https://nomads.ncep.noaa.gov/cgi-bin/filter_gfs_0p25.pl",
        file: function (when) {
            return "gfs.t" + pad(when.runHour, 2) + "z.pgrb2.0p25.f" + pad(when.forecastHour, 3);
        },
        dir: function (when) {
            return "%2Fgfs." + ymd(when.year, when.month, when.day) + "%2F" + pad(when.runHour, 2) + "%2Fatmos";
        },
        field: {
            drybulb: { varToken: "TMP", level: "2_m_above_ground" },
            windU: { varToken: "UGRD", level: "10_m_above_ground" },
            windV: { varToken: "VGRD", level: "10_m_above_ground" }
        }
    },
    HRRR: {
        script: "https://nomads.ncep.noaa.gov/cgi-bin/filter_hrrr_2d.pl",
        file: function (when) {
            return "hrrr.t" + pad(when.runHour, 2) + "z.wrfsfcf" + pad(when.forecastHour, 2) + ".grib2";
        },
    // HRRR's own "dir" param carries no run-hour segment at all - the
    // run hour lives only in the filename itself (see App.java's own
    // HRRR branch, which never appends one here).
        dir: function (when) {
            return "%2Fhrrr." + ymd(when.year, when.month, when.day) + "%2Fconus";
        },
        field: {
            drybulb: { varToken: "TMP", level: "2_m_above_ground" },
            windU: { varToken: "UGRD", level: "10_m_above_ground" },
            windV: { varToken: "VGRD", level: "10_m_above_ground" }
        }
    }
};

function buildNoaaFilterRequest (domainName, field, when) {
    var cfg = NOAA_FILTER_DOMAINS[domainName];
    var fieldCfg = cfg.field[field];
    var file = cfg.file(when);

    var url = cfg.script + "?file=" + file +
    "&var_" + fieldCfg.varToken + "=on" +
    "&lev_" + fieldCfg.level + "=on" +
    "&leftlon=0&rightlon=360&toplat=90&bottomlat=-90" +
    "&dir=" + cfg.dir(when);

    return { kind: "direct", url: url, filename: file };
}

// RRFS: no grib-filter service - the file is fetched directly, with
// field selection done locally via its .idx sidecar + an HTTP byte
// range, the same way App.java's own rrfsMatchLayerInIndex() +
// surrounding fetch loop does it.
var RRFS_BASE = "https://nomads.ncep.noaa.gov/pub/data/nccf/com/rrfs/prod/rrfs.";

// The sentinel length App.java falls back to for the LAST message in a
// file, since the .idx carries no file-size field of its own; a range
// request past the real end of file is still honored up to the real end
// by nomads, so an overlong sentinel is harmless.
var RRFS_LAST_MESSAGE_SENTINEL_LENGTH = 20000000;

var RRFS_FIELD_MATCH = {
    drybulb: { var: "TMP", level: "2 m above ground" },
    windU: { var: "UGRD", level: "10 m above ground" },
    windV: { var: "VGRD", level: "10 m above ground" }
};

function buildRrfsRequest (field, when) {
    var date = ymd(when.year, when.month, when.day);
    var run = pad(when.runHour, 2);
    var fhour = pad(when.forecastHour, 3);
    var filename = "rrfs.t" + run + "z.2dfld.3km.f" + fhour + ".conus.grib2";
    var url = RRFS_BASE + date + "/" + run + "/" + filename;

    return {
        kind: "range",
        indexFormat: "noaa",
        url: url,
        indexUrl: url + ".idx",
        match: RRFS_FIELD_MATCH[field],
        filename: filename
    };
}

// Parses an already-fetched RRFS .idx file's text (one colon-delimited
// record per line: N:OFFSET:refTime:VAR:LEVEL:FCST:...) and returns the
// byte range of the one record matching `match` ({var, level}), or null
// if no record matches. Mirrors rrfsMatchLayerInIndex()'s own var/level
// lookup and its "next record's offset, or a generous sentinel for the
// last record" range rule.
function parseRrfsIndexRange (indexText, match) {
    var lines = indexText.split("\n").filter(function (l) {
        return l.length > 0;
    });

    var matchedOffset = -1;
    for (var i = 0; i < lines.length; i++) {
        var fields = lines[i].split(":");
        if (fields.length < 5) continue;
        var offset = parseInt(fields[1], 10);
        if (isNaN(offset)) continue;
        var v = fields[3];
        var level = fields[4];
        if (v === match.var && level === match.level) {
            matchedOffset = offset;
      // Look ahead to the next line (if any) for this record's end.
            for (var j = i + 1; j < lines.length; j++) {
                var nextFields = lines[j].split(":");
                if (nextFields.length < 2) continue;
                var nextOffset = parseInt(nextFields[1], 10);
                if (!isNaN(nextOffset)) {
                    return { start: matchedOffset, end: nextOffset - 1 };
                }
            }
            return { start: matchedOffset, end: matchedOffset + RRFS_LAST_MESSAGE_SENTINEL_LENGTH };
        }
    }
    return null;
}

// ECMWF's IFS open-data "oper" stream: no grib-filter CGI either (like
// RRFS above), but a field is found via a real byte-range index too -
// mirrors App.java's own ECMWF branch of the same fetch loop RRFS's
// comment above points to, parsing ECMWF's own JSON-Lines ".index"
// format (one JSON object per line, already carrying both `_offset` AND
// `_length` directly - simpler than RRFS's NOAA-style .idx, which only
// gives a start offset and leaves the caller to infer each record's end
// from the next record's own start) instead of NOAA's colon-delimited
// text.
var IFS_BASE = "https://data.ecmwf.int/forecasts/";

// drybulb/windU/windV only (this module's own SUPPORTED_FIELDS) - App.java's
// own much larger ECMWF param table (soil/radiation/CAPE/pressure-level
// fields/etc.) is out of scope here, same as every other domain above.
// All 3 are plain surface ("sfc") fields with no `levelist` - confirmed
// live against a real index, 2026-12-27 (see fetchLinks.test.js).
var IFS_FIELD_MATCH = {
    drybulb: { param: "2t", levtype: "sfc" },
    windU: { param: "10u", levtype: "sfc" },
    windV: { param: "10v", levtype: "sfc" }
};

function buildIfsRequest (field, when) {
    var date = ymd(when.year, when.month, when.day);
    var run = pad(when.runHour, 2);
    var fhour = String(when.forecastHour); // ECMWF's own filename uses an unpadded step, e.g. "...-6h-...", not "...-006h-..."
    var filename = date + "000000-" + fhour + "h-oper-fc.grib2";
    var url = IFS_BASE + date + "/" + run + "z/ifs/0p25/oper/" + filename;

    return {
        kind: "range",
        indexFormat: "ecmwf",
        url: url,
        indexUrl: url.replace(".grib2", ".index"),
        match: IFS_FIELD_MATCH[field],
        filename: filename
    };
}

// Parses an already-fetched ECMWF ".index" file's text (one JSON object
// per line - NOT a JSON array; the file as a whole is not valid JSON,
// only each line is) and returns the byte range of the one record
// matching `match` ({param, levtype}), or null if no record matches.
// Mirrors App.java's own ECMWF index-parsing loop's param/levtype match
// (this module's own 3 fields never need App.java's `levelist` check -
// see IFS_FIELD_MATCH's own comment), but reads `_offset`/`_length`
// directly off the matching line instead of inferring an end offset from
// a following line, since ECMWF's own index already gives both.
function parseEcmwfIndexRange (indexText, match) {
    var lines = indexText.split("\n").filter(function (l) {
        return l.trim().length > 0;
    });

    for (var i = 0; i < lines.length; i++) {
        var record;
        try {
            record = JSON.parse(lines[i]);
        } catch (e) {
            continue; // a stray blank/malformed line shouldn't abort the whole scan
        }
        if (record.param === match.param && record.levtype === match.levtype) {
            return { start: record._offset, end: record._offset + record._length };
        }
    }
    return null;
}

// Builds the download request for one field ("drybulb" | "windU" |
// "windV") of one of the 9 supported domains ("GEPS" | "REPS" | "GDPS" |
// "RDPS" | "HRDPS" | "GFS" | "HRRR" | "RRFS" | "IFS"), for a given
// run/forecast time `when` = { year, month, day, runHour, forecastHour },
// all in UTC, matching grib2_solarchvision's own YYYYMMDD/run/forecast-
// hour semantics.
//
// Returns either:
//   { kind: "direct", url, filename } - fetch `url`, the response bytes
//     are the complete, already-field-selected grib2 message(s); or
//   { kind: "range", indexFormat, url, indexUrl, match, filename } -
//     fetch `indexUrl` (text), pass its text and `match` to
//     parseRrfsIndexRange() (indexFormat "noaa") or parseEcmwfIndexRange()
//     (indexFormat "ecmwf") to get a byte range, then fetch `url` with an
//     HTTP Range header for that range.
function buildGrib2Request (domainName, field, when) {
    if (CMC_DOMAINS[domainName]) {
        return buildCmcRequest(domainName, field, when);
    }
    if (NOAA_FILTER_DOMAINS[domainName]) {
        return buildNoaaFilterRequest(domainName, field, when);
    }
    if (domainName === "RRFS") {
        return buildRrfsRequest(field, when);
    }
    if (domainName === "IFS") {
        return buildIfsRequest(field, when);
    }
    throw new Error("fetchLinks: unsupported domain '" + domainName + "'");
}

var SUPPORTED_DOMAINS = ["GEPS", "REPS", "GDPS", "RDPS", "HRDPS", "GFS", "HRRR", "RRFS", "IFS"];
var SUPPORTED_FIELDS = ["drybulb", "windU", "windV"];

// Some domains simply don't publish this far out, regardless of which
// decoder/hostname is asked - a request past the domain's own native
// forecast range is not a transient failure the way a timeout or a
// changed naming convention is. Lives here, not in buildDomainLayers.js
// (the only caller today), so a second caller - e.g.
// reconcile_domain_layers.js's own "is this forecast hour's output
// actually expected to be complete" check - reads the exact same
// ceilings rather than a second, hand-copied table that could silently
// drift out of sync with this one (the same one-authoritative-source
// reasoning solarchvision_bim's own xml_export_matrix.json comment
// gives for not inlining its matrix in more than one place).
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
//   - RRFS (the deterministic 2dfld product buildRrfsRequest() above
//     reads): 84h at the same 4 extended cycles, 18h otherwise - in
//     practice this never binds within build-domain-layers.yml's own
//     3-72h range at runHour 0, but is included for correctness if
//     GRIB2_RUN_HOUR is ever overridden for a manual/debug run.
// Every other domain here (GEPS, REPS, GDPS, RDPS, GFS, IFS - ECMWF's
// own "oper" stream publishes 3-hourly to 144h and 6-hourly to 360h, per
// grib2_solarchvision's own IFS domain-table row) natively publishes well
// past 72h at every run hour, so none needs an entry.
function maxForecastHourFor (domain, runHour) {
    var isExtendedCycle = runHour % 6 === 0;
    if (domain === "HRDPS") return 48;
    if (domain === "HRRR") return isExtendedCycle ? 48 : 18;
    if (domain === "RRFS") return isExtendedCycle ? 84 : 18;
    return Infinity;
}

module.exports = {
    buildGrib2Request: buildGrib2Request,
    parseRrfsIndexRange: parseRrfsIndexRange,
    parseEcmwfIndexRange: parseEcmwfIndexRange,
    maxForecastHourFor: maxForecastHourFor,
    SUPPORTED_DOMAINS: SUPPORTED_DOMAINS,
    SUPPORTED_FIELDS: SUPPORTED_FIELDS
};
