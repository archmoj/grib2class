"use strict";

// Does any of this project's existing coverage ever actually run
// dist/grib2class.browser.js (the esbuild bundle built for a plain
// <script> tag - see "Browser usage" in README.md)? No - every other
// test file in this folder requires("../grib2class.js") directly, the
// unbundled source, and CI never runs `npm run build` before `npm test`
// either. Two real bugs (grib2class.js's own hex() calling
// Buffer.from(...), and jpeg2000decoder.js's `typeof global.window`
// dereferencing an undeclared `global`) were only ever caught by one
// manual, unrepeatable `node -e` check made while building v2.0.0's
// browser support. This file is that check, automated: it builds the
// same bundle esbuild would build at publish time (via esbuild's own
// JS API, not by trusting a pre-built dist/ file to already exist on
// disk), loads it into a vm context shaped like a real browser global
// scope - `window` exists; `require`/`module`/`Buffer` deliberately do
// not, the three things that actually broke before - and checks its
// real decode output against the same real file decoded by the plain,
// unbundled require("../grib2class.js"), rather than against hardcoded
// expected numbers, so this test needs no update if the GDPS fixture
// itself is ever refreshed.

var test = require("node:test");
var assert = require("node:assert/strict");
var vm = require("vm");
var fs = require("fs");
var path = require("path");
var esbuild = require("esbuild");

var grib2class = require("../grib2class.js");
var jpeg2000decoder = require("../jpeg2000decoder.js");
var ccsdsDecoder = require("../ccsdsDecoder.js");

function loadSample (name) {
    return fs.readFileSync(path.join(__dirname, "grib2_samples", name + ".grib2"));
}

// Builds the exact bundle `npm run build:browser`/`:min` would produce
// (same entry point, same esbuild options - see package.json), in
// memory (write: false), so this test is never checking a stale,
// previously-built dist/ file and needs no pre-build step of its own.
function buildBrowserBundle (minify) {
    var result = esbuild.buildSync({
        entryPoints: [path.join(__dirname, "..", "grib2class.js")],
        bundle: true,
        format: "iife",
        globalName: "grib2class",
        minify: !!minify,
        write: false
    });
    return result.outputFiles[0].text;
}

// A real browser's global scope, not Node's: `window` exists, and is
// self-referential (window.window === window, same as a real browser -
// jpeg2000decoder.js's own `typeof window` check, and vendor/jpeg2000/
// jpx.js's own `globalScope` fallback, both rely on this being true),
// while `require`, `module`, and `Buffer` - the three globals this
// bundle must not depend on - are deliberately left undefined, so a
// regression on any of them fails loudly here instead of only in an
// actual browser.
// vm.createContext() gives the bundle its own JS realm - its own
// Array/Object/Float64Array constructors, distinct from this test
// file's. That's the whole point (it's what makes "no require/module/
// Buffer available" meaningful to check), but it also means a value the
// bundle returns and the same-shaped value the unbundled source returns
// are never assert.deepStrictEqual - not because the data differs, but
// because deepStrictEqual also checks the prototype chain, and a sandbox
// Array isn't instanceof this realm's Array. Round-tripping through
// JSON.stringify (plain arrays/objects/numbers only, which is all
// getLonLat()/ringSamples() ever return) discards realm identity and
// leaves only the values actually worth comparing here.
function realmFree (value) {
    return JSON.parse(JSON.stringify(value));
}

function newBrowserLikeSandbox () {
    var sandbox = {};
    sandbox.window = sandbox;
    sandbox.console = console;
    sandbox.Math = Math;
    sandbox.Uint8Array = Uint8Array;
    sandbox.Int16Array = Int16Array;
    sandbox.Int32Array = Int32Array;
    sandbox.Float32Array = Float32Array;
    sandbox.Float64Array = Float64Array;
    sandbox.ArrayBuffer = ArrayBuffer;
    sandbox.DataView = DataView;
    vm.createContext(sandbox);
    return sandbox;
}

[false, true].forEach(function (minify) {
    var label = minify ? "minified" : "unminified";
    var bundleText = buildBrowserBundle(minify);

    test("browser bundle (" + label + "): one global exposes grib2class/.ringSamples/.jpeg2000decoder, no require/module/Buffer", function () {
        var sandbox = newBrowserLikeSandbox();
        vm.runInContext(bundleText, sandbox);

        assert.equal(typeof sandbox.grib2class, "function");
        assert.equal(typeof sandbox.grib2class.ringSamples, "function");
        assert.equal(typeof sandbox.grib2class.jpeg2000decoder, "function");
        assert.equal(typeof sandbox.grib2class.ccsdsDecoder, "function");
        // ringSamples.js attaches its own helpers the same "function
        // plus properties" way grib2class.js now attaches ringSamples/
        // jpeg2000decoder - confirms that nested shape survives the
        // bundle too, not just the top level.
        assert.equal(typeof sandbox.grib2class.ringSamples.distanceKm, "function");
    });

    test("browser bundle (" + label + "): decodes a real CCSDS-packed file (IFS) identically to the unbundled source - the exact path demo/render.js's own decodeAndRender() takes", function () {
        // ccsdsDecoder.js uses typed arrays and plain bit-shifting only
        // (no Node-specific APIs the way an earlier jpeg2000decoder.js
        // bug once dereferenced an undeclared `global` - see this file's
        // own header comment), so this is mostly confirming esbuild's
        // bundling of a second lazy-`require`'d module (mirroring
        // jpeg2000decoder's own getter in grib2class.js) doesn't somehow
        // drop or shadow it - the same risk the plain typeof check above
        // already covers for the un-exercised case, now exercised with a
        // real decode end to end, same as the GDPS/JPEG2000 test below.
        var sandbox = newBrowserLikeSandbox();
        vm.runInContext(bundleText, sandbox);

        var bytes = loadSample("IFS");

        var bundleGrid = new sandbox.grib2class({ numMembers: 1, ccsdsDecoder: sandbox.grib2class.ccsdsDecoder });
        bundleGrid.parse(bytes);

        var sourceGrid = new grib2class({ numMembers: 1, ccsdsDecoder: ccsdsDecoder });
        sourceGrid.parse(bytes);

        assert.equal(bundleGrid.DataRepresentationTemplateNumber, 42);
        assert.equal(bundleGrid.Nx, sourceGrid.Nx);
        assert.equal(bundleGrid.Ny, sourceGrid.Ny);
        assert.deepEqual(realmFree(bundleGrid.getLonLat(0, 0)), realmFree(sourceGrid.getLonLat(0, 0)));
        // Full-array check (1,038,240 points), same discipline as the
        // JPEG2000 test below - a bitstream desync a handful of indices
        // in wouldn't necessarily show up in a spot check.
        assert.deepStrictEqual(Array.from(bundleGrid.DataValues[0]), Array.from(sourceGrid.DataValues[0]));
    });

    test("browser bundle (" + label + "): decodes a real JPEG2000 file (GDPS) identically to the unbundled source", function () {
        var sandbox = newBrowserLikeSandbox();
        vm.runInContext(bundleText, sandbox);

        var bytes = loadSample("GDPS");

        var bundleGrid = new sandbox.grib2class({ numMembers: 1, jpeg2000decoder: sandbox.grib2class.jpeg2000decoder });
        bundleGrid.parse(bytes);

        var sourceGrid = new grib2class({ numMembers: 1, jpeg2000decoder: jpeg2000decoder });
        sourceGrid.parse(bytes);

        assert.equal(bundleGrid.Nx, sourceGrid.Nx);
        assert.equal(bundleGrid.Ny, sourceGrid.Ny);
        assert.equal(bundleGrid.La1, sourceGrid.La1);
        assert.equal(bundleGrid.Lo1, sourceGrid.Lo1);
        assert.deepEqual(realmFree(bundleGrid.getLonLat(0, 0)), realmFree(sourceGrid.getLonLat(0, 0)));
        assert.deepEqual(
            realmFree(bundleGrid.getLonLat(bundleGrid.Nx - 1, bundleGrid.Ny - 1)),
            realmFree(sourceGrid.getLonLat(sourceGrid.Nx - 1, sourceGrid.Ny - 1))
        );
        // Full-array check, not a spot check - every real decoded value,
        // not just a handful of indices, must survive the bundle intact.
        // Array.from(), not realmFree() - 2.88M elements through a JSON
        // round trip is needless overhead when a plain-Array copy already
        // sidesteps the same cross-realm Float64Array identity issue.
        assert.deepStrictEqual(Array.from(bundleGrid.DataValues[0]), Array.from(sourceGrid.DataValues[0]));
    });

    test("browser bundle (" + label + "): ringSamples() matches the unbundled source for a real station", function () {
        var sandbox = newBrowserLikeSandbox();
        vm.runInContext(bundleText, sandbox);

        var bytes = loadSample("GDPS");
        var station = { lat: 43.676667, lon: -79.630833 }; // Toronto Pearson

        var bundleGrid = new sandbox.grib2class({ numMembers: 1, jpeg2000decoder: sandbox.grib2class.jpeg2000decoder });
        bundleGrid.parse(bytes);
        var bundleSamples = sandbox.grib2class.ringSamples(bundleGrid, station, 0);

        var sourceGrid = new grib2class({ numMembers: 1, jpeg2000decoder: jpeg2000decoder });
        sourceGrid.parse(bytes);
        var sourceSamples = grib2class.ringSamples(sourceGrid, station, 0);

        assert.deepEqual(realmFree(bundleSamples), realmFree(sourceSamples));
    });
});

test("Node's own require(\"grib2class\").ringSamples/.jpeg2000decoder/.ccsdsDecoder/.countGribMessages are the exact same functions as the existing subpath requires", function () {
    // Purely additive, not a replacement - see "Browser usage" in
    // README.md. Checked by reference equality, not just typeof/shape:
    // Node's own require() cache is what makes the unified getters free
    // after the first access, so this also confirms there's no second,
    // separately-instantiated copy of either module floating around.
    assert.equal(grib2class.ringSamples, require("../ringSamples.js"));
    assert.equal(grib2class.jpeg2000decoder, require("../jpeg2000decoder.js"));
    assert.equal(grib2class.ccsdsDecoder, require("../ccsdsDecoder.js"));
    assert.equal(grib2class.countGribMessages, require("../countGribMessages.js"));
});
