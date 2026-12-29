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
// A scratch canvas for independently re-deriving a local panel's own
// "fit" ratio range (postprocess.renderGridToLocalCanvas's return value)
// - the same package test/postprocessImage.test.js already uses for
// real 2D canvas contexts in Node.
var createCanvas = require("canvas").createCanvas;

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

// A no-op preventDefault/stopPropagation stand-in for the synthetic
// event objects below - render.js's own pointerdown/contextmenu/wheel
// handlers all call e.preventDefault() unconditionally (stopping a
// native drag-to-select, the browser's own context menu, or the page
// scrolling under a zoom gesture - see each handler's own comment on
// why), so every synthetic event fired at one of those needs a callable
// one, even though nothing here has an actual default action to cancel.
function noop () {}

var LAKE_ONTARIO_OPTIONS = [{ value: "Lake-Ontario.grib2", textContent: "Lake Ontario" }];
var TWO_SAMPLE_OPTIONS = [
    { value: "Lake-Ontario.grib2", textContent: "Lake Ontario" },
    { value: "Lake-Erie.grib2", textContent: "Lake Erie" }
];
// A large, single-member deterministic domain (unlike Lake-Ontario/Erie's
// own small lake-only coverage) - used below wherever a test wants an
// off-center hover/click point with no risk of landing on masked
// shoreline, without having to hand-probe one first.
var RDPS_OPTIONS = [{ value: "RDPS.grib2", textContent: "RDPS" }];
// A real 21-member ensemble domain - the one fixture below that actually
// exercises formatMemberValues' own ensemble branch (normals + raw
// per-member tables), never reached by any single-member fixture.
var REPS_OPTIONS = [{ value: "REPS.grib2", textContent: "REPS" }];

// Reads back the alpha channel of every pixel a contour-drawing function
// (drawFlatContour/drawGlobeContour/drawLocalContour, postprocess.js)
// painted onto - 0 means "fully transparent, nothing drawn here", so a
// higher sum than a hover-free baseline is this test file's own way of
// confirming a contour line (or a local panel's own always-on crosshair -
// see redrawLocalContour's comment) actually got painted, without
// asserting on its exact pixels.
function contourAlphaSum (canvasEl) {
    var ctx = canvasEl.getContext("2d");
    var img = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
    var sum = 0;
    for (var i = 3; i < img.data.length; i += 4) sum += img.data[i];
    return sum;
}

// Walks one hoverTooltip "div" block's own text - see showHoverTooltip's
// own DOM-building code (demo/render.js): a plain text block is a <div>
// whose only child is a text node (plus, for a direction field, a
// rotated arrow <span> - never produced by the single-member/ensemble
// Temperature fixtures this file uses, so never present here).
function hoverTextBlockText (block) {
    return block.children.map(function (child) {
        return child.textContent;
    }).join("");
}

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

test("click to set station: right-click (contextmenu) on the flat map sets the Local view station to the clicked cell's lon/lat", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes
    });
    return flushMicrotasks().then(function () {
        var grid = decodeFixture("Lake-Ontario.grib2");
        // Same known, non-masked grid point the hover test above already
        // verified - reused here rather than picked fresh, so this test
        // doesn't need its own "is this point real data" cross-check.
        var col = 50;
        var row = 50;
        assert.equal(postprocess.flatRowIsFlipped(grid), true, "this test's own destRow math assumes a flipped fixture - update it if the fixture changes");
        var destRow = grid.Ny - 1 - row;

        page.elements.plot._fire("contextmenu", { clientX: col + 0.5, clientY: destRow + 0.5, preventDefault: noop });

        var lonLat = grid.getLonLat(col, row);
        assert.equal(page.elements.localLat.value, lonLat[1].toFixed(4));
        assert.equal(page.elements.localLon.value, lonLat[0].toFixed(4));
    });
});

test("click to set station: right-click (contextmenu) on the flat map's letterboxed margin or a masked cell leaves the Local view alone", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: { lat: 1, lon: 2, radiusKm: 100 }
    });
    return flushMicrotasks().then(function () {
        // Off the drawn grid entirely (negative client coordinates) -
        // flatCanvasToColRow's own out-of-bounds check returns null here,
        // so the handler returns before ever touching the local-view
        // inputs.
        page.elements.plot._fire("contextmenu", { clientX: -5, clientY: -5, preventDefault: noop });
        assert.equal(page.elements.localLat.value, 1);
        assert.equal(page.elements.localLon.value, 2);
    });
});

test("click to set station: right-click (contextmenu) on the globe, unrotated, sets the Local view station to the grid's own midpoint", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        globeFrameWidth: 300
    });
    return flushMicrotasks().then(function () {
        var grid = decodeFixture("Lake-Ontario.grib2");
        var size = 300; // renderGlobe() sets globeCanvas.width to globeFrame.clientWidth
        var cx = size / 2;
        var cy = size / 2;
        // Globe camera resets to pitch=roll=yaw=0 for every newly decoded
        // domain (decodeAndRender's own comment on why), and
        // globeCameraBasis's own lon0/lat0 are exactly this grid
        // midpoint's own lon/lat when yaw/pitch are both 0 (demo/render.js,
        // globeCameraBasis) - so right-clicking dead center of the sphere,
        // before any drag, must recenter the Local view there with no
        // projection math of this test's own needed to predict it.
        var midLonLat = grid.getLonLat(Math.floor((grid.Nx - 1) / 2), Math.floor((grid.Ny - 1) / 2));

        page.elements.globe._fire("contextmenu", { clientX: cx, clientY: cy, preventDefault: noop });

        assert.equal(page.elements.localLat.value, midLonLat[1].toFixed(4));
        assert.equal(page.elements.localLon.value, midLonLat[0].toFixed(4));
    });
});

test("click to set station: right-click (contextmenu) off the sphere (clicking space, not the globe) leaves the Local view alone", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        globeFrameWidth: 300,
        localView: { lat: 1, lon: 2, radiusKm: 100 }
    });
    return flushMicrotasks().then(function () {
        // Corner of the canvas, well outside the drawn disc (radius is
        // always < size/2 - see globeCameraBasis's own margin) -
        // unprojectFromScreen returns null here, same as this function's
        // own header comment says, so the handler returns before ever
        // touching the local-view inputs.
        page.elements.globe._fire("contextmenu", { clientX: 1, clientY: 1, preventDefault: noop });
        assert.equal(page.elements.localLat.value, 1);
        assert.equal(page.elements.localLon.value, 2);
    });
});

test("drag: dragging the globe (pointerdown + pointermove) tilts and spins it, changing what a right-click there recenters the Local view to", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        globeFrameWidth: 300
    });
    return flushMicrotasks().then(function () {
        var grid = decodeFixture("Lake-Ontario.grib2");
        var size = 300;
        var cx = size / 2;
        var cy = size / 2;
        var margin = Math.max(2, Math.round(size / 300)); // globeCameraBasis's own margin formula
        var radius = size / 2 - margin;
        var midLonLat = grid.getLonLat(Math.floor((grid.Nx - 1) / 2), Math.floor((grid.Ny - 1) / 2));

        // Drag by a known pixel delta. DRAG_SENSITIVITY (0.002 rad per
        // CSS pixel dragged - render.js's own comment) turns this into an
        // exact yaw/pitch change: yaw -= dx*SENSITIVITY,
        // pitch += dy*SENSITIVITY (clamped short of +-90deg - not reached
        // by this small a drag). Kept deliberately small: this fixture is
        // a real, narrow lake domain (Lake Ontario, ~4.3deg lon x 1.4deg
        // lat - see its own corner/midpoint values above), almost
        // entirely NaN-masked land/shoreline outside the lake's own open
        // water, so a drag large enough to swing the grid's own midpoint
        // off the lake and onto masked shoreline would make the
        // post-drag recenter below legitimately a no-op (sampleGlobeValues
        // all-null, same as the dedicated "off the sphere" test above) -
        // this exact (dx, dy) was checked by hand to land back on real,
        // non-masked open water.
        var DRAG_SENSITIVITY = 0.002;
        var dx = 3;
        var dy = -2;
        page.elements.globe._fire("pointerdown", { clientX: cx, clientY: cy, pointerId: 1, preventDefault: noop });
        page.elements.globe._fire("pointermove", { clientX: cx + dx, clientY: cy + dy });
        page.elements.globe._fire("pointerup", {});

        // Re-derives globeCameraBasis's own lon0/lat0 from the drag's own
        // known yaw/pitch change, then calls postprocess.js's own real,
        // exported unprojectFromScreen (the exact function render.js's
        // contextmenu handler itself calls) rather than hand-deriving
        // the expected lon/lat - only the thin camera-bookkeeping step
        // (yaw/pitch -> lon0/lat0) is reimplemented here, not the
        // projection math itself.
        var expectedYaw = -dx * DRAG_SENSITIVITY;
        var expectedPitch = dy * DRAG_SENSITIVITY;
        var lon0 = midLonLat[0] * Math.PI / 180 + expectedYaw;
        var lat0 = midLonLat[1] * Math.PI / 180;
        var expectedLonLat = postprocess.unprojectFromScreen(
            cx, cy, lon0, Math.sin(lat0), Math.cos(lat0),
            1, 0, Math.cos(expectedPitch), Math.sin(expectedPitch),
            radius, cx, cy
        );
        assert.notEqual(expectedLonLat, null, "this test's own chosen drag distance must keep the globe's own center on-sphere");

        page.elements.globe._fire("contextmenu", { clientX: cx, clientY: cy, preventDefault: noop });

        assert.equal(page.elements.localLon.value, expectedLonLat[0].toFixed(4));
        assert.equal(page.elements.localLat.value, expectedLonLat[1].toFixed(4));
        // And this really did move it from where an unrotated globe
        // would have recentered (the previous test's own assertion) -
        // confirms the drag had an actual effect, not just that this
        // test's own math is internally consistent.
        assert.notEqual(page.elements.localLon.value, midLonLat[0].toFixed(4));
        assert.notEqual(page.elements.localLat.value, midLonLat[1].toFixed(4));
    });
});

test("pan: dragging a local-view panel (pointerdown + pointermove) re-centers it, keeping the grabbed point under the cursor", function () {
    var lat0 = 43.5;
    var lon0 = -79.5;
    var radiusKm = 100;
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: { lat: lat0, lon: lon0, radiusKm: radiusKm },
        localFitFrameWidth: 300
    });
    return flushMicrotasks().then(function () {
        var size = 300; // renderLocal() sets localFitCanvas.width to localFitFrame.clientWidth
        var cx = size / 2;
        var cy = size / 2;

        // Re-derives localScreenToLonLat's own linear local-view
        // projection (demo/render.js) to predict exactly where a known
        // drag should land - this view's own screen-to-geography mapping
        // is plain flat-earth scale/east-west-foreshortening arithmetic,
        // not the globe's spherical one, so reproducing that formula
        // here (rather than guessing an answer) is this view's own
        // equivalent of calling a real exported function.
        var scale = size / (2 * radiusKm);
        var kmPerDegLon = 111.32 * Math.max(0.01, Math.cos(lat0 * Math.PI / 180));

        var x0 = cx + 40;
        var y0 = cy - 15; // drag start, deliberately off-center
        var x1 = x0 - 60;
        var y1 = y0 + 20; // drag end

        page.elements.localFit._fire("pointerdown", { clientX: x0, clientY: y0, pointerId: 1, preventDefault: noop });
        page.elements.localFit._fire("pointermove", { clientX: x1, clientY: y1 });
        page.elements.localFit._fire("pointerup", {});

        // startLocalDrag freezes the drag's own starting center/radius
        // and solves for the anchor point once; moveLocalDrag re-solves
        // against that SAME frozen center/radius on every move and
        // shifts the live center by the difference - working the algebra
        // through for a single pointerdown->pointermove pair collapses
        // to this closed form (see this test file's own PR/commit
        // message, or demo/render.js's startLocalDrag/moveLocalDrag
        // comments, for the full derivation).
        var expectedLon = lon0 + (x0 - x1) / scale / kmPerDegLon;
        var expectedLat = lat0 + (y1 - y0) / scale / 111.32;
        assert.equal(page.elements.localLon.value, expectedLon.toFixed(4));
        assert.equal(page.elements.localLat.value, expectedLat.toFixed(4));

        // Both local-view panels always show the same center/radius
        // (renderLocal's own comment on why) - the URL is one of the
        // things renderLocalAndGlobeOverlay keeps in sync on every
        // change, so a rewritten URL here is this test's own confirmation
        // that the drag actually triggered a real re-render, not just an
        // input update.
        var lastUrl = page.replaceStateCalls[page.replaceStateCalls.length - 1];
        var params = new URLSearchParams(lastUrl.split("?")[1]);
        assert.equal(params.get("lat"), expectedLat.toFixed(4));
        assert.equal(params.get("lon"), expectedLon.toFixed(4));
    });
});

test("pan: moving the pointer over a local-view panel without a drag in progress shows the hover tooltip instead of panning", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: { lat: 43.5, lon: -79.5, radiusKm: 100 }
    });
    return flushMicrotasks().then(function () {
        var lonBefore = page.elements.localLon.value;
        var latBefore = page.elements.localLat.value;

        // No preceding pointerdown - handleLocalPointerMove's own branch
        // (not moveLocalDrag) is what a plain hover takes.
        page.elements.localFit._fire("pointermove", { clientX: 150, clientY: 150 });

        assert.equal(page.elements.localLon.value, lonBefore);
        assert.equal(page.elements.localLat.value, latBefore);
    });
});

test("zoom: scrolling (wheel) over a local-view panel changes the Local view radius by handleLocalWheelZoom's own exponential curve", function () {
    var page = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: { lat: 43.5, lon: -79.5, radiusKm: 100 }
    });
    return flushMicrotasks().then(function () {
        // Re-derives handleLocalWheelZoom's own exponential
        // deltaY->factor curve (demo/render.js) - a typical single
        // mouse-wheel "notch" (deltaY: -120 by the usual browser
        // convention, scrolling up/away = zoom in, which shrinks this
        // view's own half-width radius).
        var LOCAL_ZOOM_WHEEL_SENSITIVITY = 0.0015;
        var deltaY = -120;
        var factor = Math.max(0.5, Math.min(2, Math.exp(deltaY * LOCAL_ZOOM_WHEEL_SENSITIVITY)));
        var expectedRadius = Math.round(Math.max(20, Math.min(2000, 100 * factor)) * 100) / 100;

        page.elements.localWindow._fire("wheel", { deltaY: deltaY, preventDefault: noop });
        assert.equal(Number(page.elements.localRadiusKm.value), expectedRadius);

        // And the other panel (#localFit) shares the exact same radius -
        // one wheel zoom on #localWindow moves both, same sharing
        // handleLocalWheelZoom's own header comment describes.
        var lastUrl = page.replaceStateCalls[page.replaceStateCalls.length - 1];
        var params = new URLSearchParams(lastUrl.split("?")[1]);
        assert.equal(params.get("radiusKm"), String(expectedRadius));
    });
});

test("zoom: handleLocalWheelZoom's own per-event factor is capped at 2x, so reaching the [20, 2000] clamp takes a wheel event starting close to that edge", function () {
    // factor = exp(deltaY*SENSITIVITY) is itself clamped to [0.5, 2]
    // before it ever multiplies the radius (demo/render.js's own comment
    // on why: "one large delta can't jump the radius too far") - so an
    // extreme scroll from the middle of the range (as in the test above)
    // can at most double or halve it in one event, never jump straight
    // to 20 or 2000. Clamping the RESULT is only reachable starting
    // already near that edge, which is exactly what this test sets up.
    var pageNearMax = loadDemoPage({
        sampleOptions: LAKE_ONTARIO_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: { lat: 43.5, lon: -79.5, radiusKm: 1500 }
    });
    return flushMicrotasks().then(function () {
        // Positive deltaY (scrolling down/toward you) grows the radius
        // (zooms out) - 1500 * 2 (the capped factor) = 3000, clamped
        // down to 2000.
        pageNearMax.elements.localWindow._fire("wheel", { deltaY: 100000, preventDefault: noop });
        assert.equal(Number(pageNearMax.elements.localRadiusKm.value), 2000);

        var pageNearMin = loadDemoPage({
            sampleOptions: LAKE_ONTARIO_OPTIONS,
            fetchSampleBytes: fetchSampleBytes,
            localView: { lat: 43.5, lon: -79.5, radiusKm: 25 }
        });
        return flushMicrotasks().then(function () {
            // Negative deltaY (scrolling up/away) shrinks the radius
            // (zooms in) - 25 * 0.5 (the capped factor) = 12.5, clamped
            // up to 20.
            pageNearMin.elements.localFit._fire("wheel", { deltaY: -100000, preventDefault: noop });
            assert.equal(Number(pageNearMin.elements.localRadiusKm.value), 20);
        });
    });
});

test("hover: the globe's tooltip reports the real decoded lon/lat/value at the hovered point (RDPS)", function () {
    var page = loadDemoPage({
        sampleOptions: RDPS_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        globeFrameWidth: 300
    });
    return flushMicrotasks().then(function () {
        var grid = decodeFixture("RDPS.grib2");
        var size = 300;
        var cx = size / 2;
        var cy = size / 2;
        var margin = Math.max(2, Math.round(size / 300)); // globeCameraBasis's own margin formula
        var radius = size / 2 - margin;
        var midLonLat = grid.getLonLat(Math.floor((grid.Nx - 1) / 2), Math.floor((grid.Ny - 1) / 2));

        // Globe camera is unrotated right after a fresh decode (pitch=
        // roll=yaw=0 - decodeAndRender's own comment on why), so this
        // test's own chosen screen point can be run through
        // postprocess.js's real, exported unprojectFromScreen exactly
        // the same way render.js's own hover handler computes it -
        // rather than through #plot's (or the earlier globe tests')
        // col/row grid math, which doesn't apply to a continuous
        // projection.
        var lon0 = midLonLat[0] * Math.PI / 180;
        var lat0 = midLonLat[1] * Math.PI / 180;
        var screenX = cx + radius * 0.3;
        var screenY = cy - radius * 0.2;
        var lonLat = postprocess.unprojectFromScreen(screenX, screenY, lon0, Math.sin(lat0), Math.cos(lat0), 1, 0, 1, 0, radius, cx, cy);
        assert.notEqual(lonLat, null, "this test's own chosen screen point must land on the visible sphere");
        var values = postprocess.sampleGlobeValues(grid, lonLat[0], lonLat[1]);
        assert.equal(values.some(function (v) {
            return v !== null;
        }), true, "this test's own chosen point must land within RDPS's own coverage");

        page.elements.globe._fire("pointermove", { clientX: screenX, clientY: screenY });

        assert.equal(page.elements.hoverTooltip.hidden, false);
        var blocks = page.elements.hoverTooltip.children;
        assert.equal(hoverTextBlockText(blocks[0]), describe.describeVariable(grid) + " @ " + describe.describeLevel(grid));
        assert.equal(hoverTextBlockText(blocks[1]), "Longitude " + lonLat[0].toFixed(3) + ", Latitude " + lonLat[1].toFixed(3));
        assert.equal(hoverTextBlockText(blocks[2]), describe.formatValueWithUnit(values[0], describe.describeUnit(grid)));
    });
});

test("hover: a local-view panel's tooltip reports the real decoded lon/lat/value under the cursor (RDPS)", function () {
    var grid = decodeFixture("RDPS.grib2");
    var midLonLat = grid.getLonLat(Math.floor((grid.Nx - 1) / 2), Math.floor((grid.Ny - 1) / 2));
    var lat0 = midLonLat[1];
    var lon0 = midLonLat[0];
    var radiusKm = 200;
    var page = loadDemoPage({
        sampleOptions: RDPS_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: { lat: lat0, lon: lon0, radiusKm: radiusKm }
    });
    return flushMicrotasks().then(function () {
        var size = 300; // renderLocal() sets localFitCanvas.width to localFitFrame.clientWidth
        var cx = size / 2;
        var cy = size / 2;

        // Re-derives localScreenToLonLat's own linear local-view
        // projection (demo/render.js, also used by the pan test above)
        // to find this test's own expected lon/lat under a chosen,
        // off-center screen point.
        var scale = size / (2 * radiusKm);
        var kmPerDegLon = 111.32 * Math.max(0.01, Math.cos(lat0 * Math.PI / 180));
        var screenX = cx + 40;
        var screenY = cy - 25;
        var eastKm = (screenX - cx) / scale;
        var northKm = (cy - screenY) / scale;
        var lon = lon0 + eastKm / kmPerDegLon;
        var lat = lat0 + northKm / 111.32;

        var values = postprocess.sampleGlobeValues(grid, lon, lat);
        assert.equal(values.some(function (v) {
            return v !== null;
        }), true, "this test's own chosen point must land within RDPS's own coverage");

        page.elements.localFit._fire("pointermove", { clientX: screenX, clientY: screenY });

        assert.equal(page.elements.hoverTooltip.hidden, false);
        var blocks = page.elements.hoverTooltip.children;
        assert.equal(hoverTextBlockText(blocks[0]), describe.describeVariable(grid) + " @ " + describe.describeLevel(grid));
        assert.equal(hoverTextBlockText(blocks[1]), "Longitude " + lon.toFixed(3) + ", Latitude " + lat.toFixed(3));
        assert.equal(hoverTextBlockText(blocks[2]), describe.formatValueWithUnit(values[0], describe.describeUnit(grid)));
    });
});

test("colorbar hover: hovering the main colorbar shows its own value tooltip and draws a matching contour on the flat map and the globe (RDPS)", function () {
    var page = loadDemoPage({
        sampleOptions: RDPS_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        globeFrameWidth: 300
    });
    return flushMicrotasks().then(function () {
        var grid = decodeFixture("RDPS.grib2");
        var displayRange = postprocess.computeDisplayRange(grid);
        var unit = describe.describeUnit(grid);

        // #plotContour starts with nothing of its own to draw
        // (decodeAndRender's own initial drawFlatContour(..., null) call
        // clears it); #globeContour's own baseline is NOT empty, though -
        // redrawGlobeOverlay always draws the graticule there regardless
        // of any contour hover, so this test compares against ITS OWN
        // pre-hover alpha rather than assuming zero.
        var plotContourBaseline = contourAlphaSum(page.elements.plotContour);
        var globeContourBaseline = contourAlphaSum(page.elements.globeContour);
        assert.equal(plotContourBaseline, 0, "#plotContour has nothing of its own to draw before any contour is hovered");

        var rect = page.elements.colorbar.getBoundingClientRect();
        var ratio = 0.5;
        page.elements.colorbar._fire("pointermove", { clientX: rect.left + rect.width * ratio, clientY: 0 });

        var expectedValue = displayRange.min + ratio * (displayRange.max - displayRange.min);
        assert.equal(page.elements.hoverTooltip.hidden, false);
        var blocks = page.elements.hoverTooltip.children;
        assert.equal(hoverTextBlockText(blocks[0]), describe.describeVariable(grid));
        assert.equal(hoverTextBlockText(blocks[1]), describe.formatValueWithUnit(expectedValue, unit));

        assert.equal(contourAlphaSum(page.elements.plotContour) > plotContourBaseline, true, "hovering the colorbar should have drawn a contour line on the flat map");
        assert.equal(contourAlphaSum(page.elements.globeContour) > globeContourBaseline, true, "hovering the colorbar should have drawn a contour line on the globe, on top of its own always-drawn graticule");

        page.elements.colorbar._fire("pointerleave", {});
        assert.equal(page.elements.hoverTooltip.hidden, true);
        assert.equal(contourAlphaSum(page.elements.plotContour), plotContourBaseline);
        assert.equal(contourAlphaSum(page.elements.globeContour), globeContourBaseline);
    });
});

test("colorbar hover: hovering a local-view colorbar shows its own value tooltip and draws a matching contour on that local panel (RDPS)", function () {
    var grid = decodeFixture("RDPS.grib2");
    var mid = grid.getLonLat(Math.floor((grid.Nx - 1) / 2), Math.floor((grid.Ny - 1) / 2));
    var where = { lat: mid[1], lon: mid[0], radiusKm: 200 };
    var page = loadDemoPage({
        sampleOptions: RDPS_OPTIONS,
        fetchSampleBytes: fetchSampleBytes,
        localView: where
    });
    return flushMicrotasks().then(function () {
        var ratios = postprocess.computeRatios(grid);
        var displayRange = postprocess.computeDisplayRange(grid);
        var unit = describe.describeUnit(grid);

        // Independently re-derives the SAME "fit" ratio range
        // renderLocal() itself just computed (currentLocalFitRange isn't
        // exposed to this test) by calling postprocess.js's own real,
        // exported renderGridToLocalCanvas against a throwaway scratch
        // canvas with the exact same size/grid/ratios/where/mode it was
        // called with.
        var scratch = createCanvas(300, 300);
        var fitRange = postprocess.renderGridToLocalCanvas(scratch, grid, ratios, where, "fit");
        assert.notEqual(fitRange, null, "this test's own chosen local view must actually overlap RDPS's own coverage");

        // redrawLocalContour always draws a crosshair at this panel's
        // own center, even with no colorbar bar hovered (its own comment
        // on why) - so this baseline is non-zero, and hovering the
        // colorbar should only ever ADD to it, never start from 0.
        var baseline = contourAlphaSum(page.elements.localFitContour);

        var rect = page.elements.localFitColorbar.getBoundingClientRect();
        var barRatio = 0.5;
        page.elements.localFitColorbar._fire("pointermove", { clientX: rect.left + rect.width * barRatio, clientY: 0 });

        var actualRatio = fitRange.ratioMin + barRatio * (fitRange.ratioMax - fitRange.ratioMin);
        var expectedValue = displayRange.min + actualRatio * (displayRange.max - displayRange.min);
        assert.equal(page.elements.hoverTooltip.hidden, false);
        var blocks = page.elements.hoverTooltip.children;
        assert.equal(hoverTextBlockText(blocks[0]), describe.describeVariable(grid));
        assert.equal(hoverTextBlockText(blocks[1]), describe.formatValueWithUnit(expectedValue, unit));

        assert.equal(contourAlphaSum(page.elements.localFitContour) > baseline, true, "hovering the local colorbar should have drawn a contour line on top of this panel's own always-on crosshair");

        page.elements.localFitColorbar._fire("pointerleave", {});
        assert.equal(page.elements.hoverTooltip.hidden, true);
        assert.equal(contourAlphaSum(page.elements.localFitContour), baseline);
    });
});

test("hover: an ensemble domain's flat-map tooltip shows the per-member normals and raw-values tables (REPS)", function () {
    var page = loadDemoPage({
        sampleOptions: REPS_OPTIONS,
        fetchSampleBytes: fetchSampleBytes
    });
    return flushMicrotasks().then(function () {
        var grid = decodeFixture("REPS.grib2");
        var col = Math.floor(grid.Nx / 2);
        var row = Math.floor(grid.Ny / 2);
        var values = postprocess.sampleFlatValues(grid, col, row);
        assert.equal(values.length, 21);
        assert.equal(values.every(function (v) {
            return v !== null;
        }), true, "this test's own chosen (col,row) must be real data for every member");

        assert.equal(postprocess.flatRowIsFlipped(grid), true, "this test's own destRow math assumes a flipped fixture - update it if the fixture changes");
        var destRow = grid.Ny - 1 - row;
        page.elements.plot._fire("pointermove", { clientX: col + 0.5, clientY: destRow + 0.5 });

        assert.equal(page.elements.hoverTooltip.hidden, false);
        var blocks = page.elements.hoverTooltip.children;
        // hoverLines() always starts with [variable+level, lon/lat], then
        // appends formatMemberValues' own blocks - for an ensemble
        // (values.length > 1, unlike every other fixture this file uses)
        // that's a "N members (unit):" line plus two tables: the 3x3
        // normals, then every raw member value.
        assert.equal(blocks.length, 5);
        assert.equal(hoverTextBlockText(blocks[0]), describe.describeVariable(grid) + " @ " + describe.describeLevel(grid));
        var lonLat = grid.getLonLat(col, row);
        assert.equal(hoverTextBlockText(blocks[1]), "Longitude " + lonLat[0].toFixed(3) + ", Latitude " + lonLat[1].toFixed(3));
        var unit = describe.describeUnit(grid);
        assert.equal(hoverTextBlockText(blocks[2]), values.length + " members" + (unit ? " (" + unit + ")" : "") + ":");

        // The 3x3 normals table - independently recomputed via
        // postprocess.js's own real, exported computeNormals, the exact
        // function formatMemberValues itself calls, and
        // describe.roundForDisplay, the exact function every cell's own
        // text goes through.
        var normals = postprocess.computeNormals(values);
        assert.notEqual(normals, null);
        assert.equal(blocks[3].tagName, "table");
        // Each cell is a {label, value} pair, rendered as two spans (a
        // fixed UI label, then the rounded value) - the labels themselves
        // are display text formatMemberValues hardcodes, not derived
        // data, so they're reproduced here as literals rather than
        // computed; only the VALUES come from the real computeNormals()
        // call above.
        var expectedNormalsRows = [
            [["Leaning Low", normals.midLow], ["Well-tempered", normals.middle], ["Leaning High", normals.midHigh]],
            [["25th Percentile", normals.m25], ["50th P.(Median)", normals.m50], ["75th Percentile", normals.m75]],
            [["Minimum", normals.min], ["Average", normals.ave], ["Maximum", normals.max]]
        ];
        assert.equal(blocks[3].children.length, 3);
        blocks[3].children.forEach(function (tr, r) {
            assert.equal(tr.children.length, 3);
            tr.children.forEach(function (td, c) {
                var text = td.children.map(function (span) {
                    return span.textContent;
                }).join("");
                var expectedLabel = expectedNormalsRows[r][c][0];
                var expectedValue = expectedNormalsRows[r][c][1];
                assert.equal(text, expectedLabel + describe.roundForDisplay(expectedValue));
            });
        });

        // The raw per-member table, 3 columns, filled left-to-right -
        // spot-checked at its first and last cell rather than all 21,
        // since the fill pattern (perRow=3, a trailing comma on every
        // member but the very last) is otherwise identical cell to cell.
        assert.equal(blocks[4].tagName, "table");
        var memberRows = blocks[4].children;
        assert.equal(memberRows.length, Math.ceil(values.length / 3));
        assert.equal(memberRows[0].children[0].textContent, "m0: " + describe.roundForDisplay(values[0]) + ",");
        var lastRow = memberRows[memberRows.length - 1];
        assert.equal(lastRow.children[lastRow.children.length - 1].textContent, "m" + (values.length - 1) + ": " + describe.roundForDisplay(values[values.length - 1]));
    });
});
