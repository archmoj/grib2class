"use strict";

// A minimal, hand-rolled browser/DOM shim for running the REAL
// demo/render.js (unmodified) inside a Node `vm` context - no jsdom, no
// extraction of its logic into a separate module. The same spirit as
// test/browserBundle.test.js's own `window`-shaped sandbox (real decode,
// real bundle, no mocked logic), just with enough of `document`/
// `location`/`history`/`fetch` added that render.js's own top-level IIFE
// (demo/render.js, lines 56 on) can run to completion without throwing.
//
// render.js's own internal functions (formatMemberValues, hoverLines,
// normalizeSampleName, ...) are never exposed outside its one IIFE, so
// there is nothing to `require()` here - every test using this shim
// drives render.js exactly the way a real page does: set up the DOM/URL
// state first, load the script, then read back what it did (DOM text/
// attributes, canvas pixels, history.replaceState calls) or fire a
// captured event listener by hand.
//
// Canvas elements are real `canvas` package Canvas instances (the same
// package test/postprocessImage.test.js already uses for pixel-exact
// image regression), not a fake 2D context - so postprocess.js's own
// drawing functions run for real here, not mocked.

var vm = require("vm");
var fs = require("fs");
var path = require("path");
var createCanvas = require("canvas").createCanvas;
// Global since Node 10, but this repo's eslint config (ecmaVersion: 5,
// "commonjs" env) doesn't declare it - require()'d explicitly instead of
// adding it to .eslintrc, matching this file's own commonjs style.
var URLSearchParams = require("url").URLSearchParams;

var RENDER_JS_PATH = path.join(__dirname, "..", "demo", "render.js");
var GRIB2CLASS_PATH = path.join(__dirname, "..", "grib2class.js");

function makeEventTarget (obj) {
    obj._listeners = {};
    obj.addEventListener = function (type, handler) {
        (this._listeners[type] = this._listeners[type] || []).push(handler);
    };
    obj.removeEventListener = function (type, handler) {
        var list = this._listeners[type];
        if (!list) return;
        var i = list.indexOf(handler);
        if (i !== -1) list.splice(i, 1);
    };
    // Not a real dispatchEvent (no capture/bubble/default-prevention
    // machinery) - just runs every handler registered for `type`, in
    // registration order, the same as a real single-target DOM listener
    // list would for one non-bubbling event.
    obj._fire = function (type, evt) {
        (this._listeners[type] || []).slice().forEach(function (fn) {
            fn(evt || {});
        });
    };
    return obj;
}

function makeClassList () {
    var classes = [];
    return {
        add: function (c) {
            if (classes.indexOf(c) === -1) {
                classes.push(c);
            }
        },
        remove: function (c) {
            var i = classes.indexOf(c);
            if (i !== -1) {
                classes.splice(i, 1);
            }
        },
        contains: function (c) {
            return classes.indexOf(c) !== -1;
        },
        toString: function () {
            return classes.join(" ");
        }
    };
}

// Every <canvas id="..."> render.js grabs is a real node-canvas Canvas
// (so renderGridToCanvas/drawFlatContour/etc. - all exercised via
// postprocess.js, required normally in the OUTER Node realm, never
// inside this vm sandbox - actually draw), with just enough bolted on
// (getBoundingClientRect, addEventListener, style/classList) to pass
// for a <canvas> element from render.js's own point of view.
// getBoundingClientRect() reflects whatever the canvas's OWN current
// width/height are (left:0, top:0) - exact for #plot (renderGridToCanvas
// sets its backing size to the grid's own Nx/Ny, which is also the only
// size flatCanvasToColRow's hit-testing needs to agree with), and
// self-stabilizing for the overlay canvases (drawFlatContour/
// drawGlobeContour size themselves from this same rect before this
// shim's canvas.width/height anywhere else actually changes it).
function makeCanvasElement (w, h) {
    var c = createCanvas(w || 300, h || 150);
    c.getBoundingClientRect = function () {
        return { left: 0, top: 0, width: this.width, height: this.height };
    };
    c.style = {};
    c.classList = makeClassList();
    // node-canvas's own Canvas has neither method (confirmed: not on its
    // prototype) - render.js's own globe/local-view drag handlers
    // (pointerdown) call setPointerCapture(e.pointerId) unconditionally,
    // purely so a drag that leaves the canvas's own bounds still keeps
    // delivering pointermove/pointerup to it; nothing here needs that
    // guarantee (this shim's own pointermove/pointerup are fired by hand,
    // not routed by any real capture mechanism), so a no-op is enough to
    // let that call through without throwing.
    c.setPointerCapture = function () {};
    c.releasePointerCapture = function () {};
    makeEventTarget(c);
    return c;
}

// The four overlay ("...Contour") canvases - #plotContour, #globeContour,
// #localFitContour, #localWindowContour - are different from every other
// canvas this shim makes: drawFlatContour/drawGlobeContour/
// drawLocalContour (postprocess.js) each resize their OWN canvas
// internally, to canvasEl.getBoundingClientRect()'s own width/height
// times devicePixelRatio (HEADLESS_DEFAULT_DPR = 2 here, since this
// shim's outer Node realm has no `window` - see that constant's own
// comment in postprocess.js) - in a real browser this is safe because a
// canvas's CSS box size (what getBoundingClientRect reports) is set by
// layout, entirely independent of its own .width/.height backing
// resolution. makeCanvasElement's own getBoundingClientRect breaks that
// independence on purpose, for every OTHER canvas, by mirroring
// canvasEl.width/height directly back out (deliberately, and correctly,
// for #plot/#globe/#localFit/#localWindow - see that function's own
// comment) - but fed into one of these three dpr-resizing functions
// instead, mirroring the backing size back out as the "CSS size" would
// make each call double it again (300 -> 600 -> 1200 -> ...), since the
// function would keep being told its own last resize IS the new display
// size to resize again from. This variant instead freezes the reported
// width/height at creation time, exactly like a real canvas's CSS box
// size would stay fixed across any number of internal resolution
// changes.
function makeContourCanvasElement (w, h) {
    var c = makeCanvasElement(w, h);
    var fixedWidth = c.width;
    var fixedHeight = c.height;
    c.getBoundingClientRect = function () {
        return { left: 0, top: 0, width: fixedWidth, height: fixedHeight };
    };
    return c;
}

function makeTextElement () {
    var el = { textContent: "", hidden: false, style: {}, className: "" };
    makeEventTarget(el);
    return el;
}

function makeInputElement (initialValue) {
    var el = { value: initialValue === undefined ? "" : initialValue, style: {} };
    makeEventTarget(el);
    return el;
}

// Generic document.createElement() target - just enough for
// showHoverTooltip's own <span>/<table>/<tr>/<td>/<div> building:
// className, textContent, style, appendChild (collecting real children,
// not just a count, so a test can walk the built tooltip tree), and
// createTextNode's {nodeType: 3, textContent} shape.
function makeGenericElement (tagName) {
    var el = {
        tagName: tagName,
        className: "",
        textContent: "",
        style: {},
        hidden: false,
        children: [],
        classList: makeClassList(),
        appendChild: function (child) {
            this.children.push(child);
            return child;
        },
        replaceChildren: function () {
            this.children = [];
        }
    };
    makeEventTarget(el);
    return el;
}

function makeFrame (clientWidth) {
    return { clientWidth: clientWidth === undefined ? 300 : clientWidth };
}

// `location`/`history` both need to be mutable in step with each other:
// render.js's own updateUrlForSample()/updateLocalViewUrlParams() call
// history.replaceState(...) with a brand-new full address (no leading
// "?" means a bare path, replacing pathname AND dropping any previous
// query/hash - a real replaceState would do the same), and
// applyDeepLinkedSample()/applyDeepLinkedLocalView() (run once, at
// render.js's own load time) read the ORIGINAL location.search/
// location.hash/location.pathname that this shim is seeded with before
// loadDemoPage() is called - so set `initialLocation` to whatever deep
// link a given test wants to simulate, not after the fact.
function makeLocationAndHistory (initialLocation) {
    var location = {
        pathname: (initialLocation && initialLocation.pathname) || "/demo/index.html",
        search: (initialLocation && initialLocation.search) || "",
        hash: (initialLocation && initialLocation.hash) || ""
    };
    var replaceStateCalls = [];
    var history = {
        replaceState: function (_state, _title, url) {
            replaceStateCalls.push(url);
            var hashIdx = url.indexOf("#");
            var beforeHash = hashIdx === -1 ? url : url.slice(0, hashIdx);
            location.hash = hashIdx === -1 ? "" : url.slice(hashIdx);
            var qIdx = beforeHash.indexOf("?");
            location.pathname = qIdx === -1 ? beforeHash : beforeHash.slice(0, qIdx);
            location.search = qIdx === -1 ? "" : beforeHash.slice(qIdx);
        }
    };
    return { location: location, history: history, replaceStateCalls: replaceStateCalls };
}

// Builds a fresh sandbox, the full set of elements demo/index.html's own
// ids provide, and runs the real demo/render.js source in it - exactly
// once, since render.js's own top-level var declarations
// (baseUrlPath/initialUrlParams) and its final
// applyDeepLinkedSample()/applyDeepLinkedLocalView()/loadSample(...)
// calls only ever run at load time, the same as a real page load.
//
// options:
//   initialLocation: {pathname, search, hash} - seeds location BEFORE
//     render.js's own deep-link handling runs.
//   sampleOptions: [{value, textContent}, ...] - populates #sampleSelect;
//     defaults to a single option so the page's own final
//     loadSample(sampleSelect.value) call (and fetch stub below) has
//     something to resolve.
//   selectedIndex: index into sampleOptions initially selected.
//   fetchSampleBytes: function(name) -> Buffer/Uint8Array, used by the
//     fetch() stub below for "samples/<name>" requests - the real
//     test/grib2_samples/*.grib2 fixtures, not synthetic bytes, so a
//     decode failure here is a real decode failure, not a fixture bug.
//   localView: {lat, lon, radiusKm} - sets #localLat/#localLon/
//     #localRadiusKm's initial input values (independent of any
//     ?lat=/?lon=/?radiusKm= deep link, which applyDeepLinkedLocalView
//     overwrites these with if present).
// postprocess.js's own renderGridToGlobeCanvas (required normally, in
// the OUTER Node realm - never vm.runInContext'd itself, same as every
// other test file here) falls back to `document.createElement("canvas")`
// for its offscreen scratch buffer whenever its caller doesn't pass a
// `createCanvas` factory of its own (see postprocess.js's own
// defaultCreateCanvas comment) - and render.js's own call site
// (`renderGridToGlobeCanvas(globeCanvas, currentGrid, currentRatios,
// orientation)`, no 5th argument) is exactly that case, since a real
// browser always has a real `document`. This vm sandbox's own `document`
// shim is a different object, in a different realm, that postprocess.js
// (running outside the vm) can never see - so the one real `document`
// that matters here is the OUTER realm's, which plain Node has none of
// by default. Set once per process, not per call: every test file using
// this shim runs in its own `node --test` child process (file-level
// isolation), so this never leaks into unrelated test files.
if (typeof global.document === "undefined") {
    global.document = {
        createElement: function (tagName) {
            if (tagName !== "canvas") throw new Error("renderDomShim: outer-realm document.createElement only expects \"canvas\" (postprocess.js's own offscreen-canvas fallback)");
            return createCanvas(0, 0);
        }
    };
}

function loadDemoPage (options) {
    options = options || {};
    var sampleOptions = options.sampleOptions || [{ value: "Lake-Ontario.grib2", textContent: "Lake Ontario" }];
    var selectedIndex = options.selectedIndex || 0;

    var elements = {
        plot: makeCanvasElement(300, 150),
        globe: makeCanvasElement(300, 300),
        localFit: makeCanvasElement(300, 300),
        localFitContour: makeContourCanvasElement(300, 300),
        localFitColorbar: makeCanvasElement(200, 20),
        localFitColorbarMin: makeTextElement(),
        localFitColorbarMid: makeTextElement(),
        localFitColorbarMax: makeTextElement(),
        localWindow: makeCanvasElement(300, 300),
        localWindowContour: makeContourCanvasElement(300, 300),
        localWindowColorbar: makeCanvasElement(200, 20),
        localWindowColorbarMin: makeTextElement(),
        localWindowColorbarMid: makeTextElement(),
        localWindowColorbarMax: makeTextElement(),
        localLat: makeInputElement(options.localView ? options.localView.lat : ""),
        localLon: makeInputElement(options.localView ? options.localView.lon : ""),
        localRadiusKm: makeInputElement(options.localView ? options.localView.radiusKm : ""),
        info: makeTextElement(),
        attribution: makeTextElement(),
        error: makeTextElement(),
        sampleSelect: null, // built below - needs .options/.selectedIndex
        fileInput: { value: "", files: [] },
        hoverTooltip: makeGenericElement("div"),
        colorbar: makeCanvasElement(200, 20),
        colorbarMin: makeTextElement(),
        colorbarMid: makeTextElement(),
        colorbarMax: makeTextElement(),
        plotContour: makeContourCanvasElement(300, 150),
        globeContour: makeContourCanvasElement(300, 300)
    };
    makeEventTarget(elements.fileInput);

    elements.globe.parentElement = makeFrame(options.globeFrameWidth);
    elements.localFit.parentElement = makeFrame(options.localFitFrameWidth);
    elements.localWindow.parentElement = makeFrame(options.localWindowFrameWidth);

    var sampleSelect = {
        options: sampleOptions,
        selectedIndex: selectedIndex,
        get value () {
            var opt = this.options[this.selectedIndex];
            return opt ? opt.value : undefined;
        },
        set value (v) {
            for (var i = 0; i < this.options.length; i++) {
                if (this.options[i].value === v) {
                    this.selectedIndex = i;
                    return;
                }
            }
        }
    };
    makeEventTarget(sampleSelect);
    elements.sampleSelect = sampleSelect;

    var locAndHist = makeLocationAndHistory(options.initialLocation);

    var documentBody = { classList: makeClassList() };
    var documentTarget = {
        body: documentBody,
        getElementById: function (id) {
            if (!(id in elements)) throw new Error("renderDomShim: no fake element registered for #" + id);
            return elements[id];
        },
        createElement: function (tagName) {
            return makeGenericElement(tagName);
        },
        createTextNode: function (text) {
            return { nodeType: 3, textContent: text };
        }
    };
    makeEventTarget(documentTarget);

    var fetchSampleBytes = options.fetchSampleBytes || function () {
        throw new Error("renderDomShim: fetchSampleBytes(name) option not provided");
    };

    var sandbox = {};
    sandbox.window = sandbox;
    makeEventTarget(sandbox); // window.addEventListener("resize", ...) fallback
    sandbox.console = console;
    sandbox.Math = Math;
    sandbox.JSON = JSON;
    sandbox.Promise = Promise;
    sandbox.Uint8Array = Uint8Array;
    sandbox.Int16Array = Int16Array;
    sandbox.Int32Array = Int32Array;
    sandbox.Float32Array = Float32Array;
    sandbox.Float64Array = Float64Array;
    sandbox.ArrayBuffer = ArrayBuffer;
    sandbox.DataView = DataView;
    sandbox.URLSearchParams = URLSearchParams;
    sandbox.parseFloat = parseFloat;
    sandbox.parseInt = parseInt;
    sandbox.isNaN = isNaN;
    sandbox.encodeURIComponent = encodeURIComponent;
    sandbox.decodeURIComponent = decodeURIComponent;
    sandbox.document = documentTarget;
    sandbox.location = locAndHist.location;
    sandbox.history = locAndHist.history;
    // No ResizeObserver: render.js's own `typeof ResizeObserver !==
    // "undefined"` check then takes its window.addEventListener("resize",
    // ...) fallback branch instead - a real DOM feature-detect, not
    // something this shim needs to implement.
    sandbox.fetch = function (url) {
        var name = String(url).replace(/^samples\//, "");
        return Promise.resolve({
            ok: true,
            status: 200,
            statusText: "OK",
            arrayBuffer: function () {
                var bytes = fetchSampleBytes(name);
                return Promise.resolve(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes);
            }
        });
    };
    // grib2class.js runs in the OUTER Node realm (required normally,
    // never vm.runInContext'd itself) - same as every other test file
    // here. Only demo/render.js's own script executes inside this
    // sandbox; assigning it as both the bare global `grib2class` AND
    // `window.grib2class` (the same object, since window === sandbox)
    // matches what a real page gets from its grib2class.browser.min.js
    // <script> tag.
    sandbox.grib2class = require(GRIB2CLASS_PATH);

    vm.createContext(sandbox);

    var renderSource = fs.readFileSync(RENDER_JS_PATH, "utf8");
    vm.runInContext(renderSource, sandbox, { filename: RENDER_JS_PATH });

    return {
        sandbox: sandbox,
        elements: elements,
        location: locAndHist.location,
        replaceStateCalls: locAndHist.replaceStateCalls
    };
}

// render.js's own loadSample()/decodeAndRender() chain is
// fetch().then().then(decodeAndRender), so anything that ends up
// calling fetch (the page's own initial loadSample(sampleSelect.value)
// call, or a simulated #sampleSelect "change" event) only actually
// finishes decoding a few microtask turns later. Node's own `await
// Promise.resolve()` only flushes one turn at a time; a handful in a row
// is enough for this chain's fixed, known depth (fetch -> .then
// (response.arrayBuffer()) -> .then(decodeAndRender), matching
// loadSample's own two `.then()`s) without resorting to a arbitrary
// real-time sleep.
// ES5 only (this project's own eslint config pins ecmaVersion: 5, and
// nothing else in this codebase uses async/await) - a plain chain of
// `turns` back-to-back .then()s does the same job as `for (...) { await
// Promise.resolve(); }` would.
function flushMicrotasks (turns) {
    var p = Promise.resolve();
    for (var i = 0; i < (turns || 6); i++) {
        p = p.then(function () {});
    }
    return p;
}

module.exports = {
    loadDemoPage: loadDemoPage,
    flushMicrotasks: flushMicrotasks,
    makeEventTarget: makeEventTarget
};
