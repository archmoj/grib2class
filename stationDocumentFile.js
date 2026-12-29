"use strict";

// The file-based half of the JSON station-export workflow: reads any
// existing document at filePath, merges in one buildStationDocument()
// call's worth of data, and writes the result back. Kept separate from
// stationDocument.js's pure in-memory build/merge so only this thin
// wrapper needs Node's fs.
//
// A caller covering several parameters/times for the same station calls
// this once per message against the same filePath.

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
