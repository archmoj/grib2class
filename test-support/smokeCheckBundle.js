"use strict";

// Smoke-checks a built browser bundle's actual bytes on disk - meant to
// run against the artifact CI just downloaded (see .github/workflows/ci.yml's
// "Smoke-check downloaded browser bundle" step), not against a fresh local
// build, so it catches the one thing test/browserBundle.test.js's own
// in-memory esbuild build can't: a wrong upload-artifact path, a
// corrupted zip, or a stale download - problems in the upload/download
// round trip itself, not in grib2class.js's own logic (which
// browserBundle.test.js already covers, more thoroughly, by actually
// decoding a real GRIB2 file and comparing the result to the unbundled
// source). This script only checks that each file loads in a
// browser-shaped sandbox and exposes the shape documented in
// README.md's "Browser usage" - it does not decode anything.
//
// Usage: node test-support/smokeCheckBundle.js [directory]
// Defaults to "dist" (a plain local build); CI points it at wherever it
// downloaded the artifact instead.

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var dir = process.argv[2] || "dist";
var files = ["grib2class.browser.js", "grib2class.browser.min.js"];

files.forEach(function (file) {
    var filePath = path.join(dir, file);
    var text = fs.readFileSync(filePath, "utf8");

    var sandbox = { console: console };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(text, sandbox, { filename: filePath });

    if (typeof sandbox.grib2class !== "function") {
        throw new Error(filePath + ": the `grib2class` global is not a function");
    }
    if (typeof sandbox.grib2class.ringSamples !== "function") {
        throw new Error(filePath + ": .ringSamples is missing");
    }
    if (typeof sandbox.grib2class.jpeg2000decoder !== "function") {
        throw new Error(filePath + ": .jpeg2000decoder is missing");
    }

    console.log(filePath + ": OK (grib2class, .ringSamples, .jpeg2000decoder all present)");
});
