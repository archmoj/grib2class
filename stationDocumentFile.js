"use strict";

// The file-based half of the JSON station-export workflow - the direct
// JSON analog of App.exportRunSamplesXML's own read-existing-file,
// merge, write-back behavior (see its own "existingLines" comment),
// using plain fs + JSON instead of Processing's loadStrings/saveStrings
// + hand-built XML. Kept in its own file, separate from
// stationDocument.js's pure in-memory buildStationDocument/
// mergeStationDocuments, so that building and merging documents needs
// nothing Node-specific - only this thin wrapper does.
//
// One call corresponds to one buildStationDocument() call - one parsed
// GRIB2 message (one parameter/level/time) - exported into one station's
// own file; a caller covering several parameters/times for the same
// station calls this once per message against the same filePath, the
// same way exportRunSamplesXML's own AUTO_XML caller loops it once per
// stationAndNearbyPoints+= location across every loaded time/layer/
// level/member.

var fs = require("fs");
var buildStationDocument = require("./stationDocument.js");
var mergeStationDocuments = buildStationDocument.mergeStationDocuments;

// filePath - where to read the existing document from (if present) and
//            write the merged result to.
// grid, station, options - passed straight through to
//            buildStationDocument() - see stationDocument.js.
//
// Returns the merged document (also just written to filePath).
module.exports = function exportStationDocumentToFile (filePath, grid, station, options) {
    var addition = buildStationDocument(grid, station, options);

    var existing = null;
    if (fs.existsSync(filePath)) {
        existing = JSON.parse(fs.readFileSync(filePath, "utf8"));
    }

    var merged = mergeStationDocuments(existing, addition);
    fs.writeFileSync(filePath, JSON.stringify(merged, null, 2) + "\n");

    return merged;
};
