"use strict";

// Tests for demo/render.js itself - the one file in this repo that,
// until now, had no automated coverage at all (see this file's own
// header comment, and test/README.md's "dist/grib2class.browser.js"
// entry, on why: it's page wiring, not a require()-able module, so
// every one of its own internal functions - formatMemberValues,
// normalizeSampleName, applyDeepLinkedSample, ... - only ever lived
// inside its one top-level IIFE, reachable from nowhere outside it).
//
// Rather than promoting pieces of it out into new files (the path this
// project usually takes for untestable logic - see countGribMessages.js's
// own header comment for the last time that happened), this runs the
// REAL, unmodified demo/render.js inside a Node `vm` context, through a
// hand-rolled DOM/browser shim (test-support/renderDomShim.js) just
// complete enough for its own top-level IIFE to run to completion - the
// same idea test/browserBundle.test.js already uses for the real browser
// bundle (a `vm` sandbox shaped like `window`, real decode, no mocked
// logic), extended with just enough `document`/`location`/`history`/
// `fetch` that render.js's own DOM wiring has somewhere real to run.
// Canvas elements are real `canvas` package Canvas instances (same
// package test/postprocessImage.test.js already uses), so
// postprocess.js's own drawing functions execute for real here too -
// not mocked, just never asserted on pixel-by-pixel (that coverage
// already exists, for postprocess.js's own functions directly, in
// test/postprocessImage.test.js).
//
// Every test below drives render.js exactly the way a real page load or
// a real user action would: seed the DOM/URL state, load the script (or
// fire a captured event listener), then read back what render.js itself
// did - DOM text/values, canvas backing-store size, history.replaceState
// calls - never a hardcoded expected string where the real decoded grid
// (via grib2class.js/describe.js/postprocess.js, required directly here
// too) can compute the same value this file is checking against.
//
// ES5 only (this project's own eslint config pins ecmaVersion: 5) - a
// test that needs to wait for render.js's own fetch/decode promise chain
// returns a .then() chain from its test() callback (node:test awaits a
// returned Promise the same way it would an async function) rather than
// using async/await.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
// Global since Node 10, but this repo's eslint config (ecmaVersion: 5,
// "commonjs" env) doesn't declare it - require()'d explicitly instead,
// matching the same choice in test-support/renderDomShim.js.
var URLSearchParams = require("url").URLSearchParams;

var renderDomShim = require("../test-support/renderDomShim.js");
var loadDemoPage = renderDomShim.loadDemoPage;
var flushMicrotasks = renderDomShim.flushMicrotasks;

var grib2class = require("../grib2class.js");
var countGribMessages = require("../countGribMessages.js");
var describe = require("../describe.js");
var postprocess = require("../postprocess.js");

var SAMPLES_DIR = path.join(__dirname, "grib2_samples");

function fetchSampleBytes (name) {
    return fs.readFileSync(path.join(SAMPLES_DIR, name));
}

function decodeFixture (name) {
    var data = new Uint8Array(fetchSampleBytes(name));
    var grid = new grib2class({
        numMembers: countGribMessages(data),
        jpeg2000decoder: grib2class.jpeg2000decoder,
        ccsdsDecoder: grib2class.ccsdsDecoder
    });
    grid.parse(data);
    return grid;
}

var LAKE_ONTARIO_OPTIONS = [{ value: "Lake-Ontario.grib2", textContent: "Lake Ontario" }];
var TWO_SAMPLE_OPTIONS = [
    { value: "Lake-Ontario.grib2", textContent: "Lake Ontario" },
    { value: "Lake-Erie.grib2", textContent: "Lake Erie" }
];

test("deep link: ?sample=<value> selects that option and rewrites the URL to its label", function () {
    var page = loadDemoPage({
        initialLocation: { pathname: "/demo/index.html", search: "?sample=Lake-Erie.grib2", hash: "" },
        sampleOptions: TWO_SAMPLE_OPTIONS,
        selectedIndex: 0,
        fetchSampleBytes: fetchSampleBytes
    });
    assert.equal(page.elements.sampleSelect.value, "Lake-Erie.grib2");
    assert.equal(page.replaceStateCalls[0], "/demo/Lake-Erie");
    // Every test waits for this page's own initial loadSample(...)
    // fetch/decode chain to actually finish before the test ends -
    // otherwise it keeps running in the background, real canvases and
    // all, and can overlap with a later test's own page load.
    return flushMicrotasks();
});

test("deep link: #<label> (spaces as hyphens) selects by label, case/punctuation-insensitively", function () {
    var page = loadDemoPage({
        initialLocation: { pathname: "/demo/index.html", search: "", hash: "#lake-erie" },
        sampleOptions: TWO_SAMPLE_OPTIONS,
        selectedIndex: 0,
        fetchSampleBytes: fetchSampleBytes
    });
    assert.equal(page.elements.sampleSelect.value, "Lake-Erie.grib2");
    // The label ("Lake Erie"), not the matched <option>'s own value
    // ("Lake-Erie.grib2") - updateUrlForSample's own doc comment on why.
    assert.equal(page.replaceStateCalls[0], "/demo/Lake-Erie");
    return flushMicrotasks();
});

test("deep link: unrecognized ?sample= leaves the default selection and the URL alone", function () {
    var page = loadDemoPage({
        initialLocation: { pathname: "/demo/index.html", search: "?sample=NoSuchDomain", hash: "" },
        sampleOptions: TWO_SAMPLE_OPTIONS,
        selectedIndex: 0,
        fetchSampleBytes: fetchSampleBytes
    });
    assert.equal(page.elements.sampleSelect.value, "Lake-Ontario.grib2");
    assert.deepEqual(page.replaceStateCalls, []);
    return flushMicrotasks();
});

test("deep link: ?lat=/?lon=/?radiusKm= populate the local-view inputs, radius clamped to [20, 2000]", function () {
    var page = loadDemoPage({
        initialLocation: { pathname: "/demo/index.html", search: "?lat=43.5&lon=-79.5&radiusKm=99999", hash: "" },
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes
    });
    assert.equal(page.elements.localLat.value, 43.5);
    assert.equal(page.elements.localLon.value, -79.5);
    assert.equal(page.elements.localRadiusKm.value, 2000); // clamped down from 99999

    return flushMicrotasks().then(function () {
        var tooSmall = loadDemoPage({
            initialLocation: { pathname: "/demo/index.html", search: "?lat=1&lon=2&radiusKm=0.001", hash: "" },
            sampleOptions: LAKE_ONTARIO_OPTIONS,
            fetchSampleBytes: fetchSampleBytes
        });
        assert.equal(tooSmall.elements.localRadiusKm.value, 20); // clamped up from 0.001
        return flushMicrotasks();
    });
});

test("deep link: no ?lat=/?lon= leaves the local-view inputs at whatever they were seeded with", function () {
    var page = loadDemoPage({
        initialLocation: { pathname: "/demo/index.html", search: "", hash: "" },
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: { lat: "", lon: "", radiusKm: "" }
    });
    assert.equal(page.elements.localLat.value, "");
    assert.equal(page.elements.localLon.value, "");
    return flushMicrotasks();
});

test("page load: auto-loads the selected sample and fills the info panel from the real decode", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes
    });
    return flushMicrotasks().then(function () {
        assert.equal(page.elements.error.textContent, "");
        var grid = decodeFixture("Lake-Ontario.grib2");
        var expectedInfo =
            "Lake-Ontario.grib2\n" +
            describe.describeVariable(grid) + "\n" +
            "level: " + describe.describeLevel(grid) + "\n" +
            "type: " + describe.describeType(grid) + "\n" +
            "run: " + describe.formatRunTime(grid) +
                "  forecast: " + describe.formatForecastTime(grid) +
                "  valid: " + describe.formatValidTime(grid) + "\n" +
            "centre: " + grid.meta.IdentificationOfCentre + "\n" +
            grid.Nx + " x " + grid.Ny + " grid points\n" +
            "corner (0,0): lon " + grid.getLonLat(0, 0)[0].toFixed(3) + ", lat " + grid.getLonLat(0, 0)[1].toFixed(3) + "\n" +
            "corner (Nx-1,Ny-1): lon " + grid.getLonLat(grid.Nx - 1, grid.Ny - 1)[0].toFixed(3) + ", lat " + grid.getLonLat(grid.Nx - 1, grid.Ny - 1)[1].toFixed(3);
        assert.equal(page.elements.info.textContent, expectedInfo);

        // renderGridToCanvas sets #plot's own backing size to the
        // grid's native Nx/Ny (see postprocess.js) - confirms the real
        // renderer actually ran, not just that decodeAndRender reached
        // its try block.
        assert.equal(page.elements.plot.width, grid.Nx);
        assert.equal(page.elements.plot.height, grid.Ny);
    });
});

test("page load: a file this demo can't decode shows an error and clears the info/attribution panels", function () {
    // A real Template 5.41 (PNG-packed) message - see
    // test/parseIntegration.test.js's own header comment for exactly how
    // this fixture was built. decodeAndRender() never passes a
    // `pngdecoder` option (only jpeg2000decoder/ccsdsDecoder - see its
    // own comment on why: "this demo doesn't wire up a pngdecoder, so
    // those throw"), so this is this demo's actual, real-world decode
    // failure path, not an arbitrary error stand-in. (Deliberately not
    // tested with a few garbage bytes instead: a short, structurally
    // invalid buffer can make grib2class.js derive a nonsensical
    // Section 3 Nx/Ny before anything rejects it, and
    // renderGridToCanvas's own canvas.width=Nx/canvas.height=Ny plus
    // ctx.createImageData(Nx, Ny) then asks node-canvas's native addon
    // for an impossible allocation, which aborts the whole process
    // rather than throwing a catchable JS error here - the Section 5-
    // only edit above is a real decode failure without that risk.)
    var page = loadDemoPage({
        sampleOptions: [{ value: "png-template41-synthetic-496pts.grib2", textContent: "PNG (unsupported)" }],
        fetchSampleBytes: function () {
            return fs.readFileSync(path.join(__dirname, "resources", "png-template41-synthetic-496pts.grib2"));
        }
    });
    return flushMicrotasks().then(function () {
        assert.match(page.elements.error.textContent, /^Could not decode png-template41-synthetic-496pts\.grib2: options\.pngdecoder is not a function$/);
        assert.equal(page.elements.info.textContent, "");
        assert.equal(page.elements.attribution.textContent, "");
    });
});

test("sampleSelect \"change\": loads the newly selected sample and rewrites the URL to its label", function () {
    var page = loadDemoPage({
        sampleOptions: TWO_SAMPLE_OPTIONS,
        selectedIndex: 0,
        fetchSampleBytes: fetchSampleBytes
    });
    return flushMicrotasks().then(function () {
        assert.match(page.elements.info.textContent, /^Lake-Ontario\.grib2\n/);

        page.elements.sampleSelect.value = "Lake-Erie.grib2";
        page.elements.sampleSelect._fire("change", {});
        return flushMicrotasks();
    }).then(function () {
        assert.match(page.elements.info.textContent, /^Lake-Erie\.grib2\n/);
        assert.equal(page.replaceStateCalls[page.replaceStateCalls.length - 1], "/demo/Lake-Erie");
        // Switching samples clears any file previously chosen via
        // #fileInput (loadFile's own path, not exercised here) so
        // re-picking the same file later still fires its own "change"
        // event.
        assert.equal(page.elements.fileInput.value, "");
    });
});

test("hover: the flat map's tooltip reports the real decoded lon/lat/value at the hovered cell", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes
    });
    return flushMicrotasks().then(function () {
        var grid = decodeFixture("Lake-Ontario.grib2");
        var col = 50;
        var row = 50; // a known, non-masked grid point (see this fixture's own cross-check below)
        var value = postprocess.sampleFlatValues(grid, col, row)[0];
        assert.notEqual(value, null, "fixture's own (col,row) picked for this test must be a real, non-masked reading");

        // flatRowIsFlipped(grid) is true for this fixture - the
        // canvas's own destRow (top-down) is Ny-1-row for a true grid
        // row. #plot's own backing size is exactly {Nx, Ny}
        // (renderGridToCanvas) and this shim's getBoundingClientRect()
        // reports that same size 1:1, so clientX/clientY map to
        // col/destRow with no scale/offset to account for - +0.5 keeps
        // the hit comfortably inside the cell rather than exactly on
        // its edge.
        assert.equal(postprocess.flatRowIsFlipped(grid), true, "this test's own destRow math assumes a flipped fixture - update it if the fixture changes");
        var destRow = grid.Ny - 1 - row;
        page.elements.plot._fire("pointermove", { clientX: col + 0.5, clientY: destRow + 0.5 });

        assert.equal(page.elements.hoverTooltip.hidden, false);
        var lines = page.elements.hoverTooltip.children.map(function (block) {
            return block.children.map(function (child) {
                return child.textContent;
            }).join("");
        });
        var lonLat = grid.getLonLat(col, row);
        assert.equal(lines[0], describe.describeVariable(grid) + " @ " + describe.describeLevel(grid));
        assert.equal(lines[1], "Longitude " + lonLat[0].toFixed(3) + ", Latitude " + lonLat[1].toFixed(3));
        assert.equal(lines[2], describe.formatValueWithUnit(value, describe.describeUnit(grid)));
    });
});

test("hover: moving off the grid (into the letterboxed margin) hides the tooltip", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes
    });
    return flushMicrotasks().then(function () {
        page.elements.plot._fire("pointermove", { clientX: 50.5, clientY: 60.5 });
        assert.equal(page.elements.hoverTooltip.hidden, false);

        page.elements.plot._fire("pointermove", { clientX: -5, clientY: -5 });
        assert.equal(page.elements.hoverTooltip.hidden, true);

        page.elements.plot._fire("pointerleave", {});
        assert.equal(page.elements.hoverTooltip.hidden, true);
    });
});

test("local-view input \"input\" event updates the URL's ?lat=/?lon=/?radiusKm= (lat/lon to 4dp, radius to 2dp)", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: { lat: 43.5, lon: -79.5, radiusKm: 100 }
    });
    // decodeAndRender's own initial updateLocalViewUrlParams() call.
    return flushMicrotasks().then(function () {
        page.elements.localLat.value = "44.123456";
        page.elements.localLon.value = "-78.765432";
        page.elements.localRadiusKm.value = "321.456";
        page.elements.localLat._fire("input", {});

        var lastUrl = page.replaceStateCalls[page.replaceStateCalls.length - 1];
        var params = new URLSearchParams(lastUrl.split("?")[1]);
        assert.equal(params.get("lat"), "44.1235");
        assert.equal(params.get("lon"), "-78.7654");
        assert.equal(params.get("radiusKm"), "321.46");
    });
});

test("local-view input \"input\" event with an out-of-range radius clamps before it reaches the URL", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: { lat: 43.5, lon: -79.5, radiusKm: 100 }
    });
    return flushMicrotasks().then(function () {
        page.elements.localRadiusKm.value = "5000000";
        page.elements.localLat._fire("input", {});

        var lastUrl = page.replaceStateCalls[page.replaceStateCalls.length - 1];
        var params = new URLSearchParams(lastUrl.split("?")[1]);
        assert.equal(params.get("radiusKm"), "2000");
    });
});
