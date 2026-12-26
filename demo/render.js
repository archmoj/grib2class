"use strict";

/* global computeNormals */


// Post-processing/rendering logic (colorscale, the flat/globe/local
// canvas renderers, contour tracing, ...) lives in grib2class's own
// postprocess module now, not here - see postprocess.js's own header
// comment for why, and for exactly which two call sites below
// (renderGridToGlobeCanvas's offCanvas, drawLocalContour/
// drawGlobeContour's devicePixelRatio) are the only ones that ever
// reached for a browser global on their own. grib2class.browser.min.js
// already bundles it (window.grib2class.postprocess, the same way
// window.grib2class.ringSamples/.jpeg2000decoder are already exposed -
// see grib2class.js's own comment on that), so every name below is
// still just a plain local alias to the one shared implementation, read
// exactly the same way by every call site further down in this file as
// when these were this file's own function declarations.
var postprocess = window.grib2class.postprocess;
var computeRatios = postprocess.computeRatios;
var computeDisplayRange = postprocess.computeDisplayRange;
var renderColorbar = postprocess.renderColorbar;
var flatRowIsFlipped = postprocess.flatRowIsFlipped;
var renderGridToCanvas = postprocess.renderGridToCanvas;
var projectToScreen = postprocess.projectToScreen;
var unprojectFromScreen = postprocess.unprojectFromScreen;
var renderGridToGlobeCanvas = postprocess.renderGridToGlobeCanvas;
var renderGridToLocalCanvas = postprocess.renderGridToLocalCanvas;
var traceContourCell = postprocess.traceContourCell;
var drawLocalContour = postprocess.drawLocalContour;
var drawGlobeContour = postprocess.drawGlobeContour;
var drawGraticule = postprocess.drawGraticule;
var drawLocalCrosshair = postprocess.drawLocalCrosshair;

// GRIB2 messages are simply concatenated back-to-back in a file, with
// no index or wrapper around them - one message per ensemble member
// (grib2class's own numMembers option; see README.md's "Options" table:
// 1 for a deterministic model, the real member count - e.g. 21 for
// CMC's GEPS/REPS - for an ensemble product, "or only the first member
// is read"). Each message starts with its own Section 0 (16 bytes:
// "GRIB" + a 2-byte reserved field + a 1-byte discipline + a 1-byte
// edition number + its own total length as an 8-byte big-endian integer
// right after that), so finding where the next one starts is just
// walking the file by each message's declared length.
//
// Not every file with more than one message is actually an ensemble,
// though - a file can just as well bundle several DIFFERENT parameters
// as separate consecutive messages instead (confirmed on this project's
// own real HRDPA/RDPA fixtures, not offered in this demo but used by
// grib2class's own test suite: message 1 is total precipitation,
// message 2 is a categorical freezing-rain flag - two unrelated fields,
// not two members of one field). Averaging unrelated fields together
// would be meaningless, so this doesn't just count every message in the
// file - it walks into each message's own Section 4 (Product
// Definition) far enough to read its parameter category and number (the
// same two bytes grib2class.js's own
// CategoryOfParametersByProductDiscipline /
// ParameterNumberByProductDisciplineAndParameterCategory read, at
// section-relative byte offsets 9 and 10), and only counts messages
// that share the first message's own category+number as further
// members of the same field; it stops (without counting) at the first
// mismatch, truncated file, or any section layout it doesn't
// recognize, rather than guessing. This is how this demo picks the
// right numMembers for whatever's selected or uploaded, rather than
// hard-coding per domain or always passing 1 and silently only ever
// showing an ensemble's first member.
//
// BigInt is needed to read Section 0's 8-byte length field without
// overflow, the same way and for the same reason as grib2class.js's own
// uNumX8 (an 8-byte integer overflows a plain 32-bit `<<`) - every real
// message size here is trivially far below Number.MAX_SAFE_INTEGER, so
// the Number() conversion is always exact.
function countGribMessages (bytes) {
    function readUint32 (offset) {
        return (
            (bytes[offset] * 0x1000000) +
            (bytes[offset + 1] << 16) +
            (bytes[offset + 2] << 8) +
            bytes[offset + 3]
        );
    }

    // The parameter identifying Section 4 of the message starting at
    // messageStart, as [category, number], or null if the section
    // layout past Section 0 isn't the usual 1 -> [2] -> 3 -> 4 order
    // (a truncated file, or a structure this doesn't recognize).
    function readParameter (messageStart) {
        var offset = messageStart + 16; // Section 0 is a fixed 16 bytes

        if (bytes[offset + 4] !== 1) return null; // Section 1: Identification
        offset += readUint32(offset);

        if (bytes[offset + 4] === 2) offset += readUint32(offset); // Section 2: Local Use (optional)

        if (bytes[offset + 4] !== 3) return null; // Section 3: Grid Definition
        offset += readUint32(offset);

        if (bytes[offset + 4] !== 4) return null; // Section 4: Product Definition
        return [bytes[offset + 9], bytes[offset + 10]];
    }

    var count = 0;
    var offset = 0;
    var firstParameter = null;

    while (offset + 16 <= bytes.length &&
           bytes[offset] === 0x47 && bytes[offset + 1] === 0x52 &&
           bytes[offset + 2] === 0x49 && bytes[offset + 3] === 0x42) {
        var parameter = readParameter(offset);
        if (parameter === null) break;

        if (firstParameter === null) {
            firstParameter = parameter;
        } else if (parameter[0] !== firstParameter[0] || parameter[1] !== firstParameter[1]) {
            break; // a different field entirely, not another member of this one
        }
        count++;

        var length = BigInt(0);
        for (var i = 0; i < 8; i++) {
            length = (length << BigInt(8)) | BigInt(bytes[offset + 8 + i]);
        }
        length = Number(length);
        if (!(length > 0)) break; // malformed - stop rather than loop forever

        offset += length;
    }
    return count > 0 ? count : 1;
}

// Everything below is page wiring, not decoder logic: load bytes (either
// a bundled sample under samples/, fetched relative to this page, or a
// user-picked file via <input type="file">), decode with grib2class the
// same way README.md's own browser example does, render, and show a
// couple of basic facts (grid size, corner coordinates) so the canvas
// isn't the only thing on the page.
(function () {
    var canvas = document.getElementById("plot");
    var globeCanvas = document.getElementById("globe");
    var globeFrame = globeCanvas.parentElement;
    // Two side-by-side copies of the same place (see renderLocal below) -
    // one "Local-Range" panel (code: "fit"), one "Base-Range" panel
    // (code: "windowed") - sharing one set of
    // lat/lon/radius inputs, so they're always looking at exactly the
    // same window and only ever differ in how they color it.
    var localFitCanvas = document.getElementById("localFit");
    var localFitFrame = localFitCanvas.parentElement;
    var localFitContourCanvas = document.getElementById("localFitContour");
    var localFitColorbar = document.getElementById("localFitColorbar");
    var localFitColorbarMin = document.getElementById("localFitColorbarMin");
    var localFitColorbarMid = document.getElementById("localFitColorbarMid");
    var localFitColorbarMax = document.getElementById("localFitColorbarMax");
    var localWindowCanvas = document.getElementById("localWindow");
    var localWindowFrame = localWindowCanvas.parentElement;
    var localWindowContourCanvas = document.getElementById("localWindowContour");
    var localWindowColorbar = document.getElementById("localWindowColorbar");
    var localWindowColorbarMin = document.getElementById("localWindowColorbarMin");
    var localWindowColorbarMid = document.getElementById("localWindowColorbarMid");
    var localWindowColorbarMax = document.getElementById("localWindowColorbarMax");
    var localLatInput = document.getElementById("localLat");
    var localLonInput = document.getElementById("localLon");
    var localRadiusInput = document.getElementById("localRadiusKm");
    var info = document.getElementById("info");
    var errorBox = document.getElementById("error");
    var sampleSelect = document.getElementById("sampleSelect");
    var fileInput = document.getElementById("fileInput");
    var hoverTooltip = document.getElementById("hoverTooltip");
    var colorbarCanvas = document.getElementById("colorbar");
    var colorbarMin = document.getElementById("colorbarMin");
    var colorbarMid = document.getElementById("colorbarMid");
    var colorbarMax = document.getElementById("colorbarMax");
    var plotContourCanvas = document.getElementById("plotContour");
    var globeContourCanvas = document.getElementById("globeContour");

    // Grid-independent (colorscale() takes only a 0..1 ratio - see its
    // own comment), so this runs once here rather than on every decode;
    // decodeAndRender below only ever updates the three text labels
    // beside it. The local view's "Local-Range" panel key (code: "fit")
    // is identically grid-independent and gets the same one-time
    // treatment (see updateLocalColorbar, which only ever touches its
    // labels) - it's drawn here, not declared next to localFitCanvas
    // above, simply because this is where renderColorbar's own
    // one-time-ness is already established and explained.
    // localWindowColorbar is NOT drawn here - unlike the other two, it
    // isn't grid-independent (see renderColorbar's own header comment on
    // the "Base-Range" panel), so renderLocal draws it fresh every time,
    // starting blank until the first renderLocal() call below has an
    // actual grid and window to read a range from.
    renderColorbar(colorbarCanvas);
    renderColorbar(localFitColorbar);

    // demo/index.html loads grib2class.browser.min.js as a plain,
    // synchronous <script> right before this one (no defer/async), so by
    // the time this IIFE runs, that bundle's own top-level code has
    // already executed and set window.grib2class - unless its own
    // <script> tag's request itself failed (most often a dropped/flaky
    // connection, seen in practice on mobile far more than desktop; a
    // stale service-worker/proxy cache or an ad/script blocker can do
    // the same). Previously nothing checked for that here: the very
    // first thing this IIFE's own last line does is call loadSample(),
    // which calls decodeAndRender(), which calls `new grib2class(...)` -
    // and with no global grib2class, that's a bare ReferenceError whose
    // own message ("grib2class is not defined") then got wrapped by
    // decodeAndRender's catch into "Could not decode GDPS.grib2: grib2class
    // is not defined", reading exactly like GDPS.grib2 itself was the
    // problem (as if it were some PNG-packed-product case, decodeAndRender's
    // own catch comment's usual explanation) rather than the real cause:
    // the decoder library never loaded at all. Checking once, up front,
    // replaces that with an accurate message and returns immediately,
    // skipping the rest of this IIFE entirely (no point wiring up
    // sample/file/drag handlers that would all hit the exact same
    // missing global).
    //
    // Deliberately not retried automatically: a dropped connection or a
    // stale cache both go away by a plain page reload, which also means
    // trying again here would mostly just duplicate what the browser's
    // own reload already does, plus a doomed retry when the real cause
    // is a build that never produced this file at all. Reporting the
    // real cause and pointing at the one simple fix is more useful.
    if (typeof grib2class === "undefined") {
        errorBox.textContent =
            "grib2class.browser.min.js failed to load, so nothing here can be decoded. " +
            "This is almost always a dropped network connection partway through loading the page " +
            "(common on a slow or spotty mobile connection) rather than a problem with this browser " +
            "or any particular file - reloading the page usually fixes it.";
        errorBox.hidden = false;
        return;
    }

    // The currently-decoded grid, cached so a window resize - or a
    // drag, see below - can redraw the globe alone (no re-fetch/re-
    // decode) rather than needing the source file again.
    var currentGrid = null;
    var currentRatios = null;
    // This file's own actual decoded min/max in physical units (see
    // computeDisplayRange's own comment) - cached alongside currentRatios
    // so the local view's "Base-Range" panel (see pickWindowRatioRange and
    // renderLocal below) and both panels' own colorbar labels can convert
    // a ratio back to a physical value without recomputing it.
    var currentDisplayRange = null;
    // Whatever ratio the main colorbar is currently being hovered at, or
    // null when it isn't - drives BOTH drawFlatContour (#plotContour)
    // and drawGlobeContour (#globeContour), since the Flat and Globe
    // views share this one colorbar rather than each having their own
    // (unlike the two Local panels, which do, and so track their own
    // ratio each - see currentLocalFitContourRatio/
    // currentLocalWindowContourRatio below). Kept around only so a
    // window resize (see the ResizeObservers below) can redraw either
    // line at its same threshold instead of it staying stretched to the
    // old size until the next mousemove; the Globe view never needs a
    // redraw-on-drag the same way, since dragging it only starts once
    // the pointer has already left the colorbar (triggering
    // pointerleave below, which clears this back to null first).
    var currentContourRatio = null;
    // The local view's own last-rendered {ratioMin, ratioMax} per panel
    // (renderGridToLocalCanvas's own return value, cached by renderLocal
    // below) plus whatever bar-fraction (0..1, or null) each panel's own
    // colorbar is currently being hovered at - together enough to redraw
    // either panel's drawLocalContour line (the bar-fraction converts to
    // an actual ratio threshold via that panel's own current range, the
    // same conversion updateLocalColorbar already does for its labels)
    // after a center/radius change or a frame resize, same idea as
    // currentContourRatio above.
    var currentLocalFitRange = null;
    var currentLocalWindowRange = null;
    var currentLocalFitContourRatio = null;
    var currentLocalWindowContourRatio = null;

    // Current view orientation, in radians - reset to centered/unrotated
    // whenever a new domain is decoded (see decodeAndRender), so each
    // domain always starts from the same view regardless of how the
    // previous one was left; within one domain it persists across
    // window resizes, which only re-render, not re-decode. roll stays
    // fixed at 0 - the drag handler below only ever changes pitch and
    // yaw - keeping the globe's own Z (vertical/up) axis pointing
    // straight up on screen at all times; projectToScreen still accepts
    // roll generally, this page just never drives it away from zero.
    // yaw spins the view around the N-S polar axis (longitude); see
    // renderGridToGlobeCanvas for how it's applied.
    var pitch = 0;
    var roll = 0;
    var yaw = 0;

    // The handful of values projectToScreen/unprojectFromScreen/
    // drawGraticule all need to place themselves on the current globe
    // view - lon0 (the domain's own mid-point longitude, offset by the
    // current yaw) plus pitch/roll/lat0 broken into their sin/cos pairs,
    // and the view's own screen-space circle (cx, cy, radius) for a
    // `size`-square canvas. Factored out once here rather than
    // recomputed inline at each of its three call sites (the hover
    // readout, the right-click recenter, and drawGraticule below) -
    // those all need to agree on exactly the same camera, so one
    // function computing it is one less way for them to quietly drift
    // apart. margin matches renderGridToGlobeCanvas's own (size / 300,
    // floored at 2px) so this circle always lines up with the sphere
    // that function actually painted.
    function globeCameraBasis (size) {
        var cx = size / 2;
        var cy = size / 2;
        var margin = Math.max(2, Math.round(size / 300));
        var radius = size / 2 - margin;

        var midLonLat = currentGrid.getLonLat(Math.floor((currentGrid.Nx - 1) / 2), Math.floor((currentGrid.Ny - 1) / 2));
        var lon0 = midLonLat[0] * Math.PI / 180 + yaw;
        var lat0 = midLonLat[1] * Math.PI / 180;

        return {
            cx: cx, cy: cy, radius: radius,
            lon0: lon0,
            sinLat0: Math.sin(lat0), cosLat0: Math.cos(lat0),
            cosRoll: Math.cos(roll), sinRoll: Math.sin(roll),
            cosPitch: Math.cos(pitch), sinPitch: Math.sin(pitch)
        };
    }

    // #plot and #globe are both fixed, equally-sized squares purely via
    // CSS now (see demo/index.html's own comment on .plot-frame) - no JS
    // needed to keep their displayed sizes in sync with each other.
    // #globe still needs its backing-store (pixel buffer) resolution
    // set in JS, since that's a canvas property, not a CSS one; this
    // reads its own frame's current size directly, rather than
    // #plot's, since the two are already the same size by construction.
    //
    // This is set to exactly the frame's own CSS size, not a multiple of
    // it: #globe's backing store and its displayed size are always the
    // same, so the browser never has to scale this canvas at all to
    // paint it (pixelated, set on #globe in index.html, covers the only
    // scaling case left - magnifying for a high-DPI screen's extra
    // device pixels - reliably). Any anti-aliasing the globe wants is
    // produced internally, inside renderGridToGlobeCanvas itself (see
    // its own comment), rather than by handing the browser an
    // oversized backing store and letting its own downscale soften the
    // result - that used to be how this worked, but a browser's
    // minify-scaling behavior isn't guaranteed to stay nearest-neighbor
    // under image-rendering: pixelated the way magnification is, so it
    // was quietly blending colorscale()'s already-correct per-pixel
    // colors together on display, for every field, not just a visually
    // noisier ensemble-derived one.
    function renderGlobe () {
        if (!currentGrid) return;
        var displaySize = globeFrame.clientWidth;
        if (displaySize <= 0) return;

        globeCanvas.width = displaySize;
        globeCanvas.height = displaySize;
        renderGridToGlobeCanvas(currentGrid, currentRatios, globeCanvas, pitch, roll, yaw);
        // Keeps #globeContour's own backing store in sync with its CSS
        // size on every redraw (resize, drag-rotate, a fresh decode -
        // renderGlobe's own callers), the same way drawFlatContour
        // already does for #plotContour. currentContourRatio is only
        // ever non-null while the main colorbar is actively being
        // hovered, which a drag can't be happening during at the same
        // time (dragging starts on #globe itself, only reachable once
        // the pointer has already left the colorbar and cleared this
        // back to null) - so this never actually draws a fresh line
        // mid-drag, just keeps the (usually empty) overlay correctly
        // sized.
        drawGlobeContour(globeContourCanvas, currentGrid, pitch, roll, yaw,
            currentContourRatio === null ? null : ratioToValue(currentContourRatio));

        // Drawn after drawGlobeContour, onto the same #globeContour
        // overlay, never before it - drawGlobeContour's own first act on
        // every call is ctx.clearRect() over the whole canvas (see its
        // own comment), so a graticule drawn earlier would simply be
        // wiped the instant a contour line toggles on or off. Sharing
        // the overlay rather than adding a 3rd canvas keeps this to one
        // extra vector-stroke pass on top of whatever drawGlobeContour
        // just left there, in the exact CSS-pixel coordinate space (and
        // dpr transform) that function's own setTransform call already
        // set up and left active.
        var contourRect = globeContourCanvas.getBoundingClientRect();
        var basis = globeCameraBasis(contourRect.width);
        drawGraticule(globeContourCanvas.getContext("2d"), basis.cx, basis.cy, basis.radius,
            basis.lon0, basis.sinLat0, basis.cosLat0, basis.cosRoll, basis.sinRoll, basis.cosPitch, basis.sinPitch,
            contourRect.width);
    }

    // Picks which half of the shared ratio scale the "Base-Range" panel
    // (see renderGridToLocalCanvas's own header comment) should color
    // against: whichever half contains the value exactly at the chosen
    // center point (lat/lon, averaged across members the same way
    // sampleGlobeValues reports them individually - a single scalar is
    // needed here to pick ONE of the 2 halves, so an ensemble's spread
    // isn't meaningful to preserve at this step the way it is for the
    // hover tooltip). Taken straight from colorscale()'s own
    // black-blue-white-red-black gradient (see renderColorbar's and
    // colorFor's own comments) with no remap, the lower half {0, 0.5}
    // always reads dark-blue-white and the upper half {0.5, 1} always
    // reads white-red-dark - "dark" is always the end nearest the file's
    // overall min or max, "white" is always the end nearest its overall
    // midpoint, whichever half is picked. Falls back to the lower half
    // when there's no usable value
    // at the chosen point at all - the point sits outside every member's
    // own coverage, or the file's whole range is degenerate
    // (displayRange.max === displayRange.min, nothing to zoom into
    // anyway) - an arbitrary but fixed choice, same reasoning as any
    // other "has to pick something" default on this page (see e.g.
    // index.html's own comment on the local view's default lat/lon).
    function pickWindowRatioRange (grid, centerLat, centerLon, displayRange) {
        var fallback = { min: 0, max: 0.5 };
        if (!displayRange) return fallback;
        var delta = displayRange.max - displayRange.min;
        if (delta <= 0) return fallback;

        var values = sampleGlobeValues(grid, centerLon, centerLat);
        var sum = 0;
        var count = 0;
        for (var i = 0; i < values.length; i++) {
            if (values[i] !== null) {
                sum += values[i];
                count++;
            }
        }
        if (count === 0) return fallback;
        var centerValue = sum / count;

        var midpoint = displayRange.min + delta / 2;
        return (centerValue < midpoint) ? { min: 0, max: 0.5 } : { min: 0.5, max: 1 };
    }

    // Updates one local panel's own colorbar labels from the
    // {ratioMin, ratioMax} renderGridToLocalCanvas actually used (null if
    // it drew nothing at all, e.g. the window missed the grid's coverage
    // entirely). The key itself (colorbarCanvas's actual gradient
    // pixels) was already drawn once, up above where renderColorbar is
    // first called, and never needs redrawing - see that function's own
    // comment for why it's always the same full gradient regardless of
    // this panel's own range. Only the three labels change here,
    // converting ratio back to a physical value via currentDisplayRange's
    // own min/max and delta, the same affine mapping computeRatios/
    // computeDisplayRange already share for a single-member domain (an
    // approximation for a genuine ensemble, the same one the page's main
    // shared colorbar already makes - see computeDisplayRange's own
    // comment).
    function updateLocalColorbar (minEl, midEl, maxEl, ratioRange, unit) {
        if (!ratioRange || !currentDisplayRange) {
            minEl.textContent = midEl.textContent = maxEl.textContent = "no data";
            return;
        }
        var delta = currentDisplayRange.max - currentDisplayRange.min;
        var physMin = currentDisplayRange.min + ratioRange.ratioMin * delta;
        var physMax = currentDisplayRange.min + ratioRange.ratioMax * delta;
        minEl.textContent = formatHoverValue(physMin, unit);
        midEl.textContent = formatHoverValue((physMin + physMax) / 2, unit);
        maxEl.textContent = formatHoverValue(physMax, unit);
    }

    // This view's own lat/lon/radius inputs, read fresh every call rather
    // than cached - decodeAndRender, a window resize, and the inputs'
    // own "change" handler below all just call this, with no need to
    // separately track whether the inputs or the frame size are what
    // actually changed. Radius is floored at a tiny positive number
    // rather than 0 - a 0 or negative value would divide by zero (or
    // flip the projection) inside renderGridToLocalCanvas's own scale
    // calculation - and NaN (an emptied input box mid-edit) falls back
    // to the same floor rather than passing NaN straight through.
    // Drives both of the view's two side-by-side panels - same place,
    // same radius, only the color mapping differs (see
    // renderGridToLocalCanvas's own header comment) - and each panel's
    // own colorbar key underneath it.
    // Redraws one local panel's own contour line from whatever bar-
    // fraction (0..1, or null if that colorbar isn't currently being
    // hovered) its colorbar is at, converting that fraction - via this
    // panel's own CURRENT {ratioMin, ratioMax} (the same conversion
    // updateLocalColorbar already does for that panel's own labels),
    // then via ratioToValue - all the way to a physical value, since
    // drawLocalContour (like drawFlatContour/drawGlobeContour) traces
    // each member's own raw values against one shared physical
    // threshold, not a ratio. Recomputing fresh here (rather than
    // caching an already-converted value) is what keeps the line
    // correct across a center/radius change: "fit" mode's own range can
    // shift on every single render, so a threshold computed against last
    // render's range would silently drift from what the colorbar itself
    // is now showing.
    function redrawLocalContour (contourCanvasEl, range, barRatio, lat, lon, radiusKm) {
        if (barRatio === null || !range) {
            drawLocalContour(contourCanvasEl, null, lat, lon, radiusKm, null);
        } else {
            var actualRatio = range.ratioMin + barRatio * (range.ratioMax - range.ratioMin);
            drawLocalContour(contourCanvasEl, currentGrid, lat, lon, radiusKm, ratioToValue(actualRatio));
        }

        // Drawn after drawLocalContour, never before it - like
        // drawGlobeContour, drawLocalContour's own first act on every
        // call is ctx.clearRect() over the whole overlay (see its own
        // comment), so a crosshair drawn earlier would be wiped the
        // instant this panel's contour line toggles on or off. This is
        // the one place every refresh of either panel's overlay passes
        // through (renderLocal's own initial draw and
        // wireLocalColorbarHover's hover updates both call this, never
        // drawLocalContour directly), so marking the chosen center here
        // once covers both panels without a 3rd call site to keep in
        // sync. rect.width/2, rect.height/2 is this overlay's own CSS-
        // pixel center, in the exact coordinate space (and dpr
        // transform) drawLocalContour's own setTransform call just left
        // active on this same ctx.
        var rect = contourCanvasEl.getBoundingClientRect();
        drawLocalCrosshair(contourCanvasEl.getContext("2d"), rect.width / 2, rect.height / 2, rect.width);
    }

    function renderLocal () {
        if (!currentGrid) return;
        var fitSize = localFitFrame.clientWidth;
        var windowSize = localWindowFrame.clientWidth;
        if (fitSize <= 0 || windowSize <= 0) return;

        var lat = parseFloat(localLatInput.value);
        var lon = parseFloat(localLonInput.value);
        var radiusKm = parseFloat(localRadiusInput.value);
        if (isNaN(lat) || isNaN(lon)) return;
        if (isNaN(radiusKm) || radiusKm < 0.1) radiusKm = 0.1;

        var unit = describeUnit(currentGrid);

        localFitCanvas.width = fitSize;
        localFitCanvas.height = fitSize;
        var fitRange = renderGridToLocalCanvas(currentGrid, currentRatios, localFitCanvas, lat, lon, radiusKm, "fit");
        updateLocalColorbar(localFitColorbarMin, localFitColorbarMid, localFitColorbarMax, fitRange, unit);
        currentLocalFitRange = fitRange;
        redrawLocalContour(localFitContourCanvas, fitRange, currentLocalFitContourRatio, lat, lon, radiusKm);

        var windowRatioRange = pickWindowRatioRange(currentGrid, lat, lon, currentDisplayRange);
        // Redrawn every call, not just once like localFitColorbar above -
        // see renderColorbar's own header comment on why the "Base-Range"
        // key isn't grid-independent the way the other two are: this is
        // the one place the picked half's own {min, max} actually changes
        // which slice of colorscale() gets drawn.
        renderColorbar(localWindowColorbar, windowRatioRange.min, windowRatioRange.max);
        localWindowCanvas.width = windowSize;
        localWindowCanvas.height = windowSize;
        var windowRange = renderGridToLocalCanvas(currentGrid, currentRatios, localWindowCanvas, lat, lon, radiusKm, "windowed", windowRatioRange);
        updateLocalColorbar(localWindowColorbarMin, localWindowColorbarMid, localWindowColorbarMax, windowRange, unit);
        currentLocalWindowRange = windowRange;
        redrawLocalContour(localWindowContourCanvas, windowRange, currentLocalWindowContourRatio, lat, lon, radiusKm);
    }

    // Dragging the globe tilts it (pitch) and spins it around the N-S
    // polar axis (yaw/longitude), but never rolls it - the Z axis (the
    // globe's own vertical/up direction, as drawn by the graticule's
    // meridians) always stays pointing straight up on screen; roll
    // stays permanently 0. Pointer events cover mouse, touch and pen
    // with one code path; #globe's own touch-action: none
    // (demo/index.html) keeps a touch-drag here from also scrolling the
    // page.
    var dragging = false;
    var lastPointerX = 0;
    var lastPointerY = 0;
    var DRAG_SENSITIVITY = 0.002; // radians per CSS pixel dragged
    var MAX_PITCH = Math.PI / 2 - 0.001; // stop just short of edge-on, never flip upside down

    globeCanvas.addEventListener("pointerdown", function (e) {
        // Without this, Chrome (unlike Firefox) can treat a mouse-drag
        // starting on a canvas as the start of a native image-drag or
        // text-selection gesture, which swallows the pointermove events
        // this handler needs - preventDefault here heads that off.
        e.preventDefault();
        dragging = true;
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        globeCanvas.setPointerCapture(e.pointerId);
        // The hover pointermove handler below skips its own work while
        // dragging (a live readout during rotation would be more
        // distracting than useful), but that means whatever tooltip was
        // showing before the drag started would otherwise just sit
        // there, frozen and increasingly wrong, for the whole gesture.
        hideHoverTooltip();
    });

    globeCanvas.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        var dx = e.clientX - lastPointerX;
        var dy = e.clientY - lastPointerY;
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;

        // Vertical drag maps to pitch, clamped so the pole can't pass
        // overhead and flip the view upside down. Horizontal drag maps
        // to yaw (unclamped - it's a full rotation around the polar
        // axis, so it just wraps around naturally via sin/cos); sign
        // chosen so content tracks the cursor (drag right brings
        // content on the right further into view, like spinning a
        // globe by hand) rather than appearing to move opposite it.
        // Re-renders directly from the cached grid/ratios, no re-fetch
        // or re-decode.
        pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch + dy * DRAG_SENSITIVITY));
        yaw -= dx * DRAG_SENSITIVITY;
        renderGlobe();
    });

    function endGlobeDrag () {
        dragging = false;
    }
    globeCanvas.addEventListener("pointerup", endGlobeDrag);
    globeCanvas.addEventListener("pointercancel", endGlobeDrag);

    // blocks is the list hoverLines() builds: plain text lines plus,
    // for an ensemble point, the normals/members tables. Built with
    // createElement/textContent throughout (never innerHTML) - same as
    // the old plain-text tooltip, every value here is a number or a
    // fixed label string we wrote ourselves, never raw file bytes
    // echoed as markup, but there's no reason to introduce an HTML-
    // string code path when a DOM-node one is just as easy and remains
    // immune to that class of bug by construction.
    // A small rotated-glyph span for a direction value (see
    // formatMemberValues/directionArrowRotationDeg) - arrowDeg is
    // already the "points where it's headed" angle, so this just
    // applies it as a CSS rotation; styling (size/spacing) lives in
    // index.html's .hover-arrow rule, since only the angle is per-value.
    function buildArrowSpan (arrowDeg) {
        var arrow = document.createElement("span");
        arrow.className = "hover-arrow";
        arrow.textContent = "\u2191";
        arrow.style.transform = "rotate(" + arrowDeg + "deg)";
        return arrow;
    }

    function showHoverTooltip (clientX, clientY, blocks) {
        hoverTooltip.replaceChildren();
        blocks.forEach(function (block) {
            if (block.type === "table") {
                var table = document.createElement("table");
                table.className = block.className;
                block.rows.forEach(function (rowCells) {
                    var tr = document.createElement("tr");
                    rowCells.forEach(function (cell) {
                        var td = document.createElement("td");
                        if (cell && typeof cell === "object" && "label" in cell) {
                            var label = document.createElement("span");
                            label.className = "hover-stat-label";
                            label.textContent = cell.label;
                            var value = document.createElement("span");
                            value.className = "hover-stat-value";
                            value.textContent = cell.value;
                            td.appendChild(label);
                            td.appendChild(value);
                        } else if (cell && typeof cell === "object" && "text" in cell) {
                            // A per-member direction cell: number, then
                            // the arrow, then the trailing "," (if any) -
                            // see formatMemberValues' own comment for why
                            // this needs its own shape instead of one
                            // concatenated string.
                            td.appendChild(document.createTextNode(cell.text));
                            if (cell.arrowDeg !== undefined) td.appendChild(buildArrowSpan(cell.arrowDeg));
                            if (cell.suffix) td.appendChild(document.createTextNode(cell.suffix));
                        } else {
                            td.textContent = cell;
                        }
                        tr.appendChild(td);
                    });
                    table.appendChild(tr);
                });
                hoverTooltip.appendChild(table);
            } else {
                var div = document.createElement("div");
                div.appendChild(document.createTextNode(block.text));
                if (block.arrowDeg !== undefined) div.appendChild(buildArrowSpan(block.arrowDeg));
                hoverTooltip.appendChild(div);
            }
        });
        hoverTooltip.hidden = false;
        // Offset a little past the cursor tip so the tooltip doesn't
        // sit directly under the pointer (which would make it flicker
        // as the pointer ends up "over" the tooltip instead of the
        // canvas) - pointer-events:none on the tooltip (demo/index.html)
        // is the other half of preventing that.
        hoverTooltip.style.left = (clientX + 14) + "px";
        hoverTooltip.style.top = (clientY + 14) + "px";
    }

    function hideHoverTooltip () {
        hoverTooltip.hidden = true;
    }

    // #plot is drawn one canvas pixel per native grid point, but
    // DISPLAYED via object-fit: contain inside a square frame
    // (demo/index.html's own comment on #plot) - for any domain whose
    // Nx:Ny aspect ratio isn't square (virtually all of them), contain
    // letterboxes/pillarboxes the actual drawn content within that
    // square, centered, rather than stretching it to fill the square on
    // both axes independently. getBoundingClientRect() still reports the
    // full square box regardless (object-fit changes how the content is
    // painted inside the box, never the box itself), so naively scaling
    // by canvas.width/rect.width and canvas.height/rect.height
    // separately - as if the content filled the box on both axes - is
    // only correct for a perfectly square grid; for every other grid it
    // silently maps clicks in the letterboxed margin to some wrong-but-
    // still-in-range grid cell instead of recognizing them as off the
    // drawn content, and distorts the mapping everywhere else by however
    // much the two axes' assumed scale factors disagree with the single
    // uniform one object-fit: contain actually used. This mirrors
    // object-fit: contain's own placement algorithm (uniform scale =
    // the smaller of the two axis ratios, content centered in the
    // larger axis) to recover the correct grid index, or null if the
    // position falls in the letterboxed margin rather than on the
    // drawn content.
    function flatCanvasColRow (canvasEl, grid, clientX, clientY) {
        var rect = canvasEl.getBoundingClientRect();
        var scale = Math.min(rect.width / grid.Nx, rect.height / grid.Ny);
        var contentLeft = rect.left + (rect.width - grid.Nx * scale) / 2;
        var contentTop = rect.top + (rect.height - grid.Ny * scale) / 2;

        var col = Math.floor((clientX - contentLeft) / scale);
        var destRow = Math.floor((clientY - contentTop) / scale);
        if (col < 0 || col >= grid.Nx || destRow < 0 || destRow >= grid.Ny) return null;
        return { col: col, destRow: destRow };
    }

    canvas.addEventListener("pointermove", function (e) {
        if (!currentGrid) return;

        var hit = flatCanvasColRow(canvas, currentGrid, e.clientX, e.clientY);
        if (!hit) {
            hideHoverTooltip();
            return;
        }

        var row = flatRowIsFlipped(currentGrid) ? (currentGrid.Ny - 1 - hit.destRow) : hit.destRow;
        var lonLat = currentGrid.getLonLat(hit.col, row);
        var values = sampleFlatValues(currentGrid, hit.col, row);
        var declinationDeg = isCircularDirectionVariable(currentGrid) ? flatScreenUpBearingDeg(currentGrid, hit.col, row) : undefined;

        showHoverTooltip(e.clientX, e.clientY, hoverLines(currentGrid, lonLat, values, declinationDeg));
    });
    canvas.addEventListener("pointerleave", hideHoverTooltip);

    // Right-click on the flat (rectangular) map accepts the clicked point
    // as the Local view's new center, instead of popping up the browser's
    // native context menu - the same shortcut as the globe's own
    // contextmenu handler below, just using this view's direct pixel-to-
    // grid-index lookup (flatCanvasColRow, shared with the pointermove
    // handler just above) rather than the globe's inverse projection,
    // since #plot is a 1:1 pixel grid and the globe isn't.
    canvas.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        if (!currentGrid) return;

        var hit = flatCanvasColRow(canvas, currentGrid, e.clientX, e.clientY);
        if (!hit) return; // clicked the letterboxed margin, not the drawn content

        var row = flatRowIsFlipped(currentGrid) ? (currentGrid.Ny - 1 - hit.destRow) : hit.destRow;
        var lonLat = currentGrid.getLonLat(hit.col, row);
        var values = sampleFlatValues(currentGrid, hit.col, row);
        var anyValid = values.some(function (v) {
            return v !== null;
        });
        if (!anyValid) return; // clicked a missing/masked point

        localLatInput.value = lonLat[1].toFixed(4);
        localLonInput.value = lonLat[0].toFixed(4);
        renderLocal();
    });

    // Draws a black contour line on #plotContour (an otherwise-empty
    // overlay sitting right on top of #plot - see its own CSS comment)
    // tracing every point where the flat view crosses valueThreshold -
    // a PHYSICAL value, in the field's own real units - via marching
    // squares (the shared traceContourCell) over each 2x2 cell of
    // native grid points. Pass null to just clear any previous line
    // (mouse left the colorbar, or nothing's loaded yet); also doubles
    // as the one place this canvas's own backing resolution gets kept
    // in sync with its CSS size, so it's safe to call after a resize
    // even with threshold null.
    //
    // Traces each of currentGrid.DataValues' own members separately,
    // directly against their own raw values - NOT currentRatios, the
    // single blended-and-averaged field renderGridToCanvas colors every
    // pixel with - rather than re-deriving a separate physical-value
    // grid. For an ordinary single-member domain that's one line, drawn
    // solid (85% opacity): exactly the one honest isoline the fill
    // underneath implies. For a genuine ensemble (GEPS/REPS) it's one
    // fainter (20%-opacity) line per member instead - a "spaghetti
    // plot": wherever members agree, their lines sit on top of each
    // other and the overlapping 20%-opacity strokes compound into a
    // visibly darker, more solid-looking line (each member gets its own
    // beginPath()/stroke() call specifically so that compounding
    // happens - a single shared path's self-overlaps would not double
    // up this way); wherever they disagree, the lines fan out and read
    // as lighter and more spread apart. That is a literally true picture
    // of ensemble agreement at this one physical value, unlike
    // thresholding the already-blended ratio field itself, which - since
    // computeRatios normalizes each member by its OWN min/max before
    // averaging - answers a vaguer question ("where do members agree on
    // their own relative extremity", not "where do they agree on this
    // value").
    //
    // Corner/edge geometry mirrors flatCanvasColRow's own screen<->grid
    // mapping (object-fit: contain's centered, uniform-scale placement),
    // just running it forwards (grid index -> screen position) instead
    // of backwards - see that function's own comment for why a naive
    // per-axis scale would be wrong here for the same reason. A grid
    // point (col, srcRow) is treated as sitting at its own pixel's
    // center, exactly as renderGridToCanvas draws it: screenPos() is an
    // affine map, so interpolating its two corners' already-transformed
    // screen positions (rather than interpolating in grid space and
    // transforming the result) gives the identical answer with less
    // work.
    function drawFlatContour (valueThreshold) {
        var ctx = plotContourCanvas.getContext("2d");
        var rect = plotContourCanvas.getBoundingClientRect();
        var dpr = window.devicePixelRatio || 1;
        var w = Math.max(1, Math.round(rect.width * dpr));
        var h = Math.max(1, Math.round(rect.height * dpr));
        if (plotContourCanvas.width !== w || plotContourCanvas.height !== h) {
            plotContourCanvas.width = w;
            plotContourCanvas.height = h;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, rect.width, rect.height);

        if (valueThreshold === null || !currentGrid) return;

        var nx = currentGrid.Nx;
        var ny = currentGrid.Ny;
        var flipRows = flatRowIsFlipped(currentGrid);
        var scale = Math.min(rect.width / nx, rect.height / ny);
        var offsetX = (rect.width - nx * scale) / 2;
        var offsetY = (rect.height - ny * scale) / 2;
        var nMembers = currentGrid.DataValues.length;
        var alpha = nMembers > 1 ? 0.2 : 0.85;

        function screenPos (col, srcRow) {
            var destRow = flipRows ? (ny - 1 - srcRow) : srcRow;
            return [offsetX + (col + 0.5) * scale, offsetY + (destRow + 0.5) * scale];
        }

        ctx.lineWidth = Math.max(1, Math.min(rect.width, rect.height) / 400);

        for (var m = 0; m < nMembers; m++) {
            var values = currentGrid.DataValues[m];
            ctx.strokeStyle = "rgba(0, 0, 0, " + alpha + ")";
            ctx.beginPath();

            for (var row = 0; row < ny - 1; row++) {
                for (var col = 0; col < nx - 1; col++) {
                    traceContourCell(ctx, valueThreshold,
                        values[row * nx + col], values[row * nx + col + 1],
                        values[(row + 1) * nx + col + 1], values[(row + 1) * nx + col],
                        screenPos(col, row), screenPos(col + 1, row), screenPos(col + 1, row + 1), screenPos(col, row + 1));
                }
            }
            ctx.stroke();
        }
    }

    // The single physical value (the field's own real units) a hovered
    // colorbar ratio (0..1) corresponds to, via currentDisplayRange -
    // shared by colorbarHoverBlocks (the tooltip text) and every
    // drawXContour call site (the threshold those functions actually
    // trace against), so the number shown and the line drawn can never
    // disagree about what ratio means what value.
    function ratioToValue (ratio) {
        return currentDisplayRange.min + ratio * (currentDisplayRange.max - currentDisplayRange.min);
    }

    // Just the variable's own name (no level - unlike hoverLines' point
    // tooltip, this isn't naming a specific place/level on the grid, so
    // the shorter "Temperature (K)" reads better than repeating
    // "@ Specified Height Level Above Ground" on every single hover),
    // followed by the single physical value this ratio converts to.
    function colorbarHoverBlocks (ratio) {
        var blocks = [];
        var variable = describeVariable(currentGrid);
        if (variable) blocks.push({ type: "text", text: variable });
        blocks.push({ type: "text", text: formatHoverValue(ratioToValue(ratio), describeUnit(currentGrid)) });
        return blocks;
    }

    // Hovering the main colorbar traces the exact value under the cursor
    // back onto BOTH the flat view (drawFlatContour, above) and the
    // globe (drawGlobeContour) - they share this one colorbar, so one
    // hover drives both overlays at once - and shows that same value as
    // a regular hover tooltip (showHoverTooltip, shared with #plot's and
    // the globe's own hover handling). ratio is just the fraction of the
    // way across the bar's own width, since renderColorbar draws
    // colorscale()'s full 0..1 gradient edge to edge with no margin.
    colorbarCanvas.addEventListener("pointermove", function (e) {
        var rect = colorbarCanvas.getBoundingClientRect();
        var ratio = (e.clientX - rect.left) / rect.width;
        currentContourRatio = Math.max(0, Math.min(1, ratio));

        if (currentGrid && currentDisplayRange) {
            var value = ratioToValue(currentContourRatio);
            drawFlatContour(value);
            drawGlobeContour(globeContourCanvas, currentGrid, pitch, roll, yaw, value);
            showHoverTooltip(e.clientX, e.clientY, colorbarHoverBlocks(currentContourRatio));
        } else {
            drawFlatContour(null);
            drawGlobeContour(globeContourCanvas, currentGrid, pitch, roll, yaw, null);
            hideHoverTooltip();
        }
    });
    colorbarCanvas.addEventListener("pointerleave", function () {
        currentContourRatio = null;
        drawFlatContour(null);
        drawGlobeContour(globeContourCanvas, currentGrid, pitch, roll, yaw, null);
        hideHoverTooltip();
    });

    // Same idea as the main colorbar's own pointermove/pointerleave pair
    // just above, for one of the local view's two panels - getRange/
    // setBarRatio parameterize over which panel (Local-Range or Base-Range) so
    // this only has to be written once. A local colorbar's own
    // 0..1 bar-fraction isn't directly a ratio into currentRatios the
    // way the main colorbar's is: it first has to be re-expanded through
    // that panel's own CURRENT {ratioMin, ratioMax} window (exactly what
    // redrawLocalContour already does for the contour line) before
    // colorbarHoverBlocks - which expects a ratio in that same "global"
    // 0..1 space the main colorbar and currentDisplayRange both use -
    // can turn it into a physical value for the tooltip.
    function wireLocalColorbarHover (colorbarCanvasEl, contourCanvasEl, getRange, setBarRatio) {
        colorbarCanvasEl.addEventListener("pointermove", function (e) {
            if (!currentGrid) return;
            var lat = parseFloat(localLatInput.value);
            var lon = parseFloat(localLonInput.value);
            var radiusKm = parseFloat(localRadiusInput.value);
            if (isNaN(lat) || isNaN(lon)) return;
            if (isNaN(radiusKm) || radiusKm < 0.1) radiusKm = 0.1;

            var rect = colorbarCanvasEl.getBoundingClientRect();
            var barRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            setBarRatio(barRatio);

            var range = getRange();
            redrawLocalContour(contourCanvasEl, range, barRatio, lat, lon, radiusKm);

            if (range && currentDisplayRange) {
                var actualRatio = range.ratioMin + barRatio * (range.ratioMax - range.ratioMin);
                showHoverTooltip(e.clientX, e.clientY, colorbarHoverBlocks(actualRatio));
            } else {
                hideHoverTooltip();
            }
        });
        colorbarCanvasEl.addEventListener("pointerleave", function () {
            setBarRatio(null);
            var lat = parseFloat(localLatInput.value);
            var lon = parseFloat(localLonInput.value);
            var radiusKm = parseFloat(localRadiusInput.value);
            if (!isNaN(lat) && !isNaN(lon)) {
                if (isNaN(radiusKm) || radiusKm < 0.1) radiusKm = 0.1;
                redrawLocalContour(contourCanvasEl, null, null, lat, lon, radiusKm);
            }
            hideHoverTooltip();
        });
    }
    wireLocalColorbarHover(localFitColorbar, localFitContourCanvas,
        function () {
            return currentLocalFitRange;
        },
        function (r) {
            currentLocalFitContourRatio = r;
        });
    wireLocalColorbarHover(localWindowColorbar, localWindowContourCanvas,
        function () {
            return currentLocalWindowRange;
        },
        function (r) {
            currentLocalWindowContourRatio = r;
        });

    // The globe is a continuous projection rather than a 1:1 pixel grid,
    // so recovering a grid value takes the actual inverse projection
    // (unprojectFromScreen) rather than a direct index lookup - see that
    // function's own comment. cx/cy/radius here are recomputed exactly
    // as renderGridToGlobeCanvas computes them from the same
    // canvas.width, so this always matches whatever was last drawn.
    // Shown only while not dragging - a continuously-updating readout
    // while also spinning the globe would be more distracting than
    // useful, and the exact same screen position means something
    // different (a new lon/lat) on every frame of a drag anyway.
    globeCanvas.addEventListener("pointermove", function (e) {
        if (dragging || !currentGrid) return;

        var rect = globeCanvas.getBoundingClientRect();
        var scale = globeCanvas.width / rect.width;
        var screenX = (e.clientX - rect.left) * scale;
        var screenY = (e.clientY - rect.top) * scale;

        var basis = globeCameraBasis(globeCanvas.width);

        var lonLat = unprojectFromScreen(
            screenX, screenY, basis.lon0, basis.sinLat0, basis.cosLat0,
            basis.cosRoll, basis.sinRoll, basis.cosPitch, basis.sinPitch,
            basis.radius, basis.cx, basis.cy
        );
        if (lonLat === null) {
            hideHoverTooltip(); // off the sphere entirely (space)
            return;
        }

        var values = sampleGlobeValues(currentGrid, lonLat[0], lonLat[1]);
        var anyValid = values.some(function (v) {
            return v !== null;
        });
        if (!anyValid) {
            hideHoverTooltip(); // on the sphere, but outside this grid's own coverage
            return;
        }

        var declinationDeg;
        if (isCircularDirectionVariable(currentGrid)) {
            declinationDeg = globeTrueNorthScreenAngleDeg(
                lonLat[0], lonLat[1], basis.lon0, basis.sinLat0, basis.cosLat0,
                basis.cosRoll, basis.sinRoll, basis.cosPitch, basis.sinPitch,
                basis.radius, basis.cx, basis.cy
            );
        }

        showHoverTooltip(e.clientX, e.clientY, hoverLines(currentGrid, lonLat, values, declinationDeg));
    });
    globeCanvas.addEventListener("pointerleave", hideHoverTooltip);

    // Right-click on the globe accepts the clicked point as the Local
    // view's new center, instead of popping up the browser's native
    // context menu - a quicker way to jump the local viewport to
    // somewhere of interest than typing lat/lon into the inputs by hand.
    // Shares its screen-to-lon/lat inversion with the hover handler just
    // above (same unprojectFromScreen call, same sphere/coverage checks):
    // a point that can't be hovered (off the sphere, or on the sphere but
    // outside this grid's coverage) isn't a valid center either, so the
    // click is simply ignored rather than moving the local view somewhere
    // with nothing to show.
    globeCanvas.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        if (!currentGrid) return;

        var rect = globeCanvas.getBoundingClientRect();
        var scale = globeCanvas.width / rect.width;
        var screenX = (e.clientX - rect.left) * scale;
        var screenY = (e.clientY - rect.top) * scale;

        var basis = globeCameraBasis(globeCanvas.width);

        var lonLat = unprojectFromScreen(
            screenX, screenY, basis.lon0, basis.sinLat0, basis.cosLat0,
            basis.cosRoll, basis.sinRoll, basis.cosPitch, basis.sinPitch,
            basis.radius, basis.cx, basis.cy
        );
        if (lonLat === null) return; // clicked off the sphere entirely (space)

        var values = sampleGlobeValues(currentGrid, lonLat[0], lonLat[1]);
        var anyValid = values.some(function (v) {
            return v !== null;
        });
        if (!anyValid) return; // on the sphere, but outside this grid's own coverage

        localLatInput.value = lonLat[1].toFixed(4);
        localLonInput.value = lonLat[0].toFixed(4);
        renderLocal();
    });

    // The local view's own inverse projection - screen position back to
    // lon/lat - mirrors renderGridToLocalCanvas's forward one exactly
    // (same center/scale, solved backward), rather than calling
    // grid.getIxIy: that would answer "which native grid cell is this
    // geographic point in", a question about the DATA's own coordinate
    // system, whereas what's needed here is "what geographic point is
    // under the cursor on THIS rendered picture" - a question about the
    // view, answered by this view's own projection alone, independent
    // of whatever grid happens to be loaded. grid.getValue (below) is
    // what actually reads the data at that point, the same bilinear/
    // nearest/circular lookup sampleGlobeValues above uses, for the same
    // reasons given on its own comment - a hovered screen pixel only
    // rarely lands exactly on a native grid vertex here either.
    //
    // No declinationDeg is passed to hoverLines for a direction field
    // here, unlike the flat and globe views: this view is built to be
    // north-up by construction (see renderGridToLocalCanvas's own
    // comment), so "screen up" already *is* true north at every point in
    // it, not just approximately near its center - directionArrowRotationDeg's
    // own `declinationDeg || 0` default is exactly the correction this
    // view needs (none).
    // Shared by both of the view's panels (see renderLocal) - the
    // inverse projection and the sampled value are identical either way,
    // since both panels always show the same place/radius and differ
    // only in color, not geometry. canvasEl is whichever of
    // localFitCanvas/localWindowCanvas the event actually fired on.
    function handleLocalPointerMove (canvasEl, e) {
        if (!currentGrid) return;

        var lat = parseFloat(localLatInput.value);
        var lon = parseFloat(localLonInput.value);
        var radiusKm = parseFloat(localRadiusInput.value);
        if (isNaN(lat) || isNaN(lon)) return;
        if (isNaN(radiusKm) || radiusKm < 0.1) radiusKm = 0.1;

        var rect = canvasEl.getBoundingClientRect();
        var scalePx = canvasEl.width / rect.width;
        var sx = (e.clientX - rect.left) * scalePx;
        var sy = (e.clientY - rect.top) * scalePx;

        var size = canvasEl.width;
        var cx = size / 2;
        var cy = size / 2;
        var scale = size / (2 * radiusKm);
        var cosLat = Math.cos(lat * Math.PI / 180);
        var kmPerDegLon = 111.32 * Math.max(0.01, cosLat);

        var eastKm = (sx - cx) / scale;
        var northKm = (cy - sy) / scale;
        var lonDeg = lon + eastKm / kmPerDegLon;
        var latDeg = lat + northKm / 111.32;

        var values = sampleGlobeValues(currentGrid, lonDeg, latDeg);
        var anyValid = values.some(function (v) {
            return v !== null;
        });
        if (!anyValid) {
            hideHoverTooltip(); // in the view's own window, but outside this grid's own coverage
            return;
        }

        showHoverTooltip(e.clientX, e.clientY, hoverLines(currentGrid, [lonDeg, latDeg], values));
    }
    [localFitCanvas, localWindowCanvas].forEach(function (canvasEl) {
        canvasEl.addEventListener("pointermove", function (e) {
            handleLocalPointerMove(canvasEl, e);
        });
        canvasEl.addEventListener("pointerleave", hideHoverTooltip);
    });

    // #plot is scaled down (never up) to fit entirely within its square
    // frame and centered there by CSS (see demo/index.html's own
    // comments on .plot-frame and #plot) - the full extent is always
    // visible, so unlike the globe there's nothing here to drag or pan.

    // Redraws the globe whenever its own frame's size changes - a
    // window resize, or the page reflowing for any other reason - not
    // just once at load. No longer needs to watch #plot at all, since
    // the two frames are sized purely by (the same) CSS now.
    if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(renderGlobe).observe(globeFrame);
        new ResizeObserver(renderLocal).observe(localFitFrame);
        new ResizeObserver(renderLocal).observe(localWindowFrame);
        // #plot itself needs no JS on resize (plain CSS scaling of a
        // fixed raster), but #plotContour's backing store has to track
        // its own CSS size, and only drawFlatContour knows how to do
        // that - redraw at whatever ratio (if any) is currently hovered,
        // same idea as the three observers just above.
        new ResizeObserver(function () {
            drawFlatContour(currentContourRatio === null ? null : ratioToValue(currentContourRatio));
        }).observe(canvas.parentElement);
    } else {
        window.addEventListener("resize", renderGlobe);
        window.addEventListener("resize", renderLocal);
    }

    // Re-centers/re-sizes the local view the moment any of its own three
    // inputs change, without touching the sample selector, the currently
    // decoded grid, or the globe's own camera - "input" (not "change")
    // so a spinner click or an arrow-key nudge updates live rather than
    // only once the field loses focus.
    localLatInput.addEventListener("input", renderLocal);
    localLonInput.addEventListener("input", renderLocal);
    localRadiusInput.addEventListener("input", renderLocal);

    function showError (message) {
        errorBox.textContent = message;
        errorBox.hidden = !message;
    }

    // grid.meta.ParameterNumberByProductDisciplineAndParameterCategory
    // (set by grib2class/info.js's own lookup tables, keyed off Section
    // 4's parameter category+number - the same two bytes
    // countGribMessages reads, see its own comment) is a human-readable
    // "Name(unit)" string, e.g. "Temperature(K)" - this just splits that
    // back into its two parts for display. A WMO table entry
    // occasionally carries a trailing asterisk on the name itself (a
    // footnote marker in the official table, not part of the unit) or a
    // non-physical "unit" such as "Code table 4.222" for a categorical
    // field - both are shown verbatim here, exactly as grib2class's own
    // tables describe them, rather than reinterpreted. grid.meta is
    // only populated this way for a recognized Meteorological-discipline
    // category AND a parameter number grib2class.js's own lookup table
    // for that category recognizes; for anything else (e.g. a center's
    // local-use parameter number, like Discipline 0/Category 1/Number
    // 251 on CanSIPS's probability-of-near-normal products, which isn't
    // in the public WMO moisture table) that lookup falls back to just
    // the bare numeric code (grib2class.js's own info.js: `nf0(key)`),
    // a number rather than a "Name(unit)" string - so this can't assume
    // nameAndUnit is always a string, even once the `!nameAndUnit`
    // check below has passed. grid.ParameterNameAndUnit is the same
    // kind of fallback, used only when grid.meta isn't populated at
    // all (non-Meteorological discipline). Failing all of that, this
    // returns null so the caller can just omit the line rather than
    // show "undefined".
    function describeVariable (grid) {
        var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
        if (!nameAndUnit) return null;
        if (typeof nameAndUnit !== "string") return "Parameter " + nameAndUnit + " (unrecognized/local-use code)";

        var match = nameAndUnit.match(/^(.*?)\s*\(([^()]*)\)$/);
        return match ? (match[1] + " (" + match[2] + ")") : nameAndUnit;
    }

    // grid.meta.TypeOfFirstFixedSurface (set the same way as
    // describeVariable's own field, same lookup-table mechanism) names
    // the KIND of level this field is on, e.g. "Specified Height Level
    // Above Ground" or "Isobaric Surface" - grib2class.js only reads
    // Section 4's level-TYPE byte, not the scale/value bytes right after
    // it (the actual height or pressure number, e.g. "2m" vs "10m"), so
    // two domains both at "Specified Height Level Above Ground" can't be
    // told apart any further than that here.
    function describeLevel (grid) {
        return (grid.meta && grid.meta.TypeOfFirstFixedSurface) || null;
    }

    function pad2 (n) {
        return (n < 10 ? "0" : "") + n;
    }

    // grid.Year/Month/Day/Hour (Section 1) are the model's own reference
    // ("run") time - plain numbers on the instance, not looked up
    // through info.js since there's no code table involved.
    function formatRunTime (grid) {
        if (grid.Year === null) return null;
        return grid.Year + "-" + pad2(grid.Month) + "-" + pad2(grid.Day) + " " + pad2(grid.Hour) + "Z";
    }

    // grib2class.js works out IndicatorOfUnitOfTimeRange's own human-
    // readable text only to log it (see its own switch statement, right
    // before it reads ForecastTimeInDefinedUnits) - never stored back
    // onto the instance or into meta, so there's nothing to read here.
    // This is the same lookup, kept as its own small table so the demo
    // can show a forecast lead time too without reaching into the
    // library's internals to get at it.
    var FORECAST_TIME_UNITS = {
        0: "Minute", 1: "Hour", 2: "Day", 3: "Month", 4: "Year",
        5: "Decade (10 years)", 6: "Normal (30 years)", 7: "Century (100 years)",
        10: "3 hours", 11: "6 hours", 12: "12 hours", 13: "Second"
    };

    function formatForecastTime (grid) {
        if (grid.ForecastTimeInDefinedUnits === null) return null;
        var unit = FORECAST_TIME_UNITS[grid.IndicatorOfUnitOfTimeRange];
        return "+" + grid.ForecastTimeInDefinedUnits + (unit ? " " + unit : " (unit code " + grid.IndicatorOfUnitOfTimeRange + ")");
    }

    // grid.meta.TypeOfData (Section 1, octet 21 - see grib2class.js's
    // own Section 1 parse) is "Analysis products", "Forecast products",
    // "Perturbed forecast products" for an ensemble member, and so on -
    // directly answers "is this a forecast or an analysis".
    function describeType (grid) {
        return (grid.meta && grid.meta.TypeOfData) || null;
    }

    // run time (Section 1's own reference time) plus the forecast lead
    // time is the "valid" time - the actual moment this field describes
    // (for an analysis, ForecastTimeInDefinedUnits is normally 0, so
    // valid time just equals run time). grid.ForecastConvertedTime
    // (grib2class.js's own field, computed right alongside
    // ForecastTimeInDefinedUnits) is the lead time already converted to
    // hours - exact for a plain hour/day/minute/second unit, only
    // approximate for a Month/Year/Decade/Normal/Century one (none of
    // those have a fixed length; grib2class.js's own conversion uses an
    // average, e.g. 30.5 days/month) - reusing that rather than
    // recomputing a separate, possibly-inconsistent calendar estimate.
    function formatValidTime (grid) {
        if (grid.Year === null || grid.ForecastConvertedTime === null) return null;
        var runMs = Date.UTC(grid.Year, grid.Month - 1, grid.Day, grid.Hour, grid.Minute || 0, grid.Second || 0);
        var valid = new Date(runMs + grid.ForecastConvertedTime * 3600 * 1000);
        return valid.getUTCFullYear() + "-" + pad2(valid.getUTCMonth() + 1) + "-" + pad2(valid.getUTCDate()) + " " + pad2(valid.getUTCHours()) + "Z";
    }

    // Same "Name(unit)" string describeVariable reads, just keeping the
    // unit half alone - for appending to a hovered value (e.g. "276.3
    // K") rather than the variable's own name, which is shown once for
    // the whole domain already (see decodeAndRender's info.textContent).
    // Same not-always-a-string caveat as describeVariable above applies
    // here too - an unrecognized/local-use parameter number has no unit
    // to extract, so this just returns null rather than crashing on it.
    function describeUnit (grid) {
        var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
        if (!nameAndUnit || typeof nameAndUnit !== "string") return null;

        var match = nameAndUnit.match(/\(([^()]*)\)$/);
        return match ? match[1] : null;
    }

    // A categorical field's own code numbers aren't a physical quantity -
    // they're an arbitrary index into some GRIB2 code table (e.g.
    // Categorical Rain/Freezing Rain/Ice Pellets/Snow, info.js's own
    // Code table 4.222: 1/2/3/4 with no ordering or magnitude between
    // them). Averaging two of those between grid points the way
    // sampleGlobeValues' bilinear interpolation does for every other
    // (physical) field would produce something like 2.5 sitting "between"
    // Freezing Rain and Ice Pellets - a value the table doesn't define
    // and that doesn't mean "a bit of both". info.js's own unit string
    // already marks this for us: a physical field's own unit is something
    // like "K" or "Pa", but every code-table field's own unit describeUnit
    // extracts reads "Code table 4.219"/"Code table 4.222" - see info.js's
    // own entries for exactly this phrasing - rather than a physical
    // unit, so checking for that one substring covers every one of them
    // (present or future) without needing a hardcoded parameter-number
    // list of our own.
    function isCategoricalVariable (grid) {
        var unit = describeUnit(grid);
        return !!unit && unit.indexOf("Code table") === 0;
    }

    // Wind/wave/current direction etc: name says "direction" and unit is
    // a plain degree unit (not e.g. "degree per day" or a coordinate's
    // "(deg)") - needs circular-mean interpolation, not plain bilinear.
    function isCircularDirectionVariable (grid) {
        var nameAndUnit = (grid.meta && grid.meta.ParameterNumberByProductDisciplineAndParameterCategory) || grid.ParameterNameAndUnit;
        if (!nameAndUnit || typeof nameAndUnit !== "string") return false;
        var match = nameAndUnit.match(/^(.*?)\s*\(([^()]*)\)$/);
        if (!match) return false;
        var name = match[1].toLowerCase();
        var unit = match[2].trim().toLowerCase();
        if (name.indexOf("direction") === -1) return false;
        return unit === "true" || unit === "deg" || unit === "degree" || unit === "degree true" || unit === "°";
    }

    // The flat view is drawn one canvas pixel per native grid point (see
    // renderGridToCanvas), so a hovered pixel's value is a direct index,
    // not an interpolation. Unlike the single averaged value this used
    // to return, this keeps every member's own value (null for one
    // that's NaN at this exact point, e.g. right at a land/sea bitmap
    // boundary) - an ensemble (GEPS, REPS, ...) is 21 genuinely
    // different forecasts, not one number, and formatMemberValues below
    // is what decides how to display that.
    function sampleFlatValues (grid, ix, iy) {
        var i = iy * grid.Nx + ix;
        var values = [];
        for (var m = 0; m < grid.DataValues.length; m++) {
            var v = grid.DataValues[m][i];
            values.push(isNaN(v) ? null : v);
        }
        return values;
    }

    // The globe is a continuous projection, so a hovered screen position
    // only rarely lands exactly on a native grid vertex - grid.getValue
    // (grib2class.js's own coordinate lookup, see README.md's
    // "Coordinate lookups" section) bilinearly interpolates the 4
    // surrounding vertices by default, which reads better under the
    // mouse than snapping to "nearest" would for an ordinary physical
    // field. Two exceptions: a categorical field (isCategoricalVariable)
    // has no "in-between" code number, so this uses { method: "nearest" }
    // instead; a circular/angular field (isCircularDirectionVariable,
    // e.g. wind direction) wraps at 0/360, so this uses
    // { method: "circular" } instead. Per-member, same reason as
    // sampleFlatValues above.
    function sampleGlobeValues (grid, lonDeg, latDeg) {
        var method = isCategoricalVariable(grid) ? "nearest" : (isCircularDirectionVariable(grid) ? "circular" : "bilinear");
        var values = [];
        for (var m = 0; m < grid.DataValues.length; m++) {
            var v = grid.getValue(lonDeg, latDeg, { member: m, method: method });
            values.push((v === undefined || isNaN(v)) ? null : v);
        }
        return values;
    }

    // Great-circle initial bearing from (lon1,lat1) to (lon2,lat2), in
    // degrees true (0 = north, clockwise) - the standard formula, used
    // below to work out what a screen direction actually points at in
    // real-world compass terms.
    function greatCircleBearingDeg (lon1, lat1, lon2, lat2) {
        var phi1 = lat1 * Math.PI / 180;
        var phi2 = lat2 * Math.PI / 180;
        var dLon = (lon2 - lon1) * Math.PI / 180;
        var y = Math.sin(dLon) * Math.cos(phi2);
        var x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLon);
        return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    }

    // Angle (degrees) of screen vector (dx, dy) - pixels, Y growing
    // downward, same as clientX/clientY - using "0 = up (-Y), clockwise
    // positive" convention, i.e. exactly what buildArrowSpan's rotate()
    // transform expects for a glyph that points up at rotate(0deg).
    function screenAngleDeg (dx, dy) {
        return (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
    }

    // What true compass bearing "screen up" actually represents at this
    // exact flat-view pixel (col, row) - needed because a projected
    // grid's own row axis (the direction renderGridToCanvas/
    // flatRowIsFlipped draws "up" in) isn't aligned with true north
    // except by coincidence: a Rotated Lat/Lon grid like HRDPS's own
    // (TypeOfProjection 1) can be tens of degrees off from true north
    // away from its rotated "equator", and Polar Stereographic/Lambert
    // Conformal/Mercator all have their own, differently-shaped
    // distortion. Approximated as the real-world bearing of one native
    // grid row step in the "up" direction (flatRowIsFlipped's own
    // step), which is an excellent local tangent approximation given
    // how fine actual grid spacing is - falls back to the backward
    // difference at the one row where the forward step would run off
    // the grid's own edge (still the same local "up" direction, just
    // read from the other side of this same point).
    function flatScreenUpBearingDeg (grid, col, row) {
        var step = flatRowIsFlipped(grid) ? 1 : -1;
        var row2 = row + step;
        if (row2 < 0 || row2 >= grid.Ny) {
            var rowPrev = row - step;
            var pPrev = grid.getLonLat(col, rowPrev);
            var pHere = grid.getLonLat(col, row);
            return greatCircleBearingDeg(pPrev[0], pPrev[1], pHere[0], pHere[1]);
        }
        var p0 = grid.getLonLat(col, row);
        var p1 = grid.getLonLat(col, row2);
        return greatCircleBearingDeg(p0[0], p0[1], p1[0], p1[1]);
    }

    // What screen-space angle represents "pointing toward true north" at
    // this exact hovered point on the globe, under whatever pitch/roll/
    // yaw the view is currently at - projectToScreen already carries the
    // full camera transform, so this just projects the hovered point and
    // a point a hair further north, and reads the on-screen angle
    // between them (same screenAngleDeg convention as the flat view's
    // declination above). EPS_LAT is small enough to be a good local
    // tangent approximation (only the local direction matters, not an
    // exact great-circle) yet far enough from latDeg to avoid float
    // noise. Falls back to stepping south (and flipping 180 degrees)
    // if the northward step lands just past the visible limb - the
    // hovered point itself is always visible here (the caller only
    // reaches this after unprojectFromScreen already found it), so at
    // least one of the two directions is too, except exactly at a pole.
    function globeTrueNorthScreenAngleDeg (lonDeg, latDeg, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy) {
        var EPS_LAT = 0.05;
        var p0 = projectToScreen(lonDeg, latDeg, lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
        if (!p0) return null;

        var north = projectToScreen(lonDeg, Math.min(89.9, latDeg + EPS_LAT), lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
        if (north) return screenAngleDeg(north[0] - p0[0], north[1] - p0[1]);

        var south = projectToScreen(lonDeg, Math.max(-89.9, latDeg - EPS_LAT), lon0, sinLat0, cosLat0, cosRoll, sinRoll, cosPitch, sinPitch, radius, cx, cy);
        if (south) return (screenAngleDeg(south[0] - p0[0], south[1] - p0[1]) + 180) % 360;

        return null; // shouldn't happen in practice - both neighbors hidden
    }

    // value is already a plain number; 3 significant-ish decimal places
    // reads fine for both small percentages and large Pascal values
    // alike without this needing to know the variable's own typical
    // magnitude.
    function roundForDisplay (value) {
        return (Math.round(value * 1000) / 1000).toString();
    }

    // value is a plain number (or null - "no data" - handled by the
    // caller before this is reached).
    function formatHoverValue (value, unit) {
        var text = roundForDisplay(value);
        return unit ? text + " " + unit : text;
    }

    // A direction value is "the direction FROM which it's blowing/
    // flowing" (GRIB2 convention) - the arrow should point where it's
    // headed, i.e. the opposite way, so +180. declinationDeg (from
    // flatScreenUpBearingDeg/globeTrueNorthScreenAngleDeg, passed down
    // from hoverLines) is the true bearing "screen up" actually
    // represents at this hovered point - without it (0 for a plain
    // unrotated Lat/Lon grid dead center) the rotation below would
    // silently assume screen-up is always true north, which isn't so
    // for a Rotated Lat/Lon, Polar Stereographic or Lambert Conformal
    // grid, or for a tilted/panned globe - see those two functions' own
    // comments. Subtracting it re-expresses the true compass bearing as
    // a rotation relative to whatever "up" actually is on screen here.
    // The extra +360 before the final %360 keeps the result positive
    // regardless of how negative value+180-declinationDeg gets.
    function directionArrowRotationDeg (value, declinationDeg) {
        return ((value + 180 - (declinationDeg || 0)) % 360 + 360) % 360;
    }

    // values is one entry per ensemble member (null where that member is
    // missing/masked at this exact point) - see sampleFlatValues/
    // sampleGlobeValues above. A single-member domain (GDPS, GFS, ...)
    // shows just like before: one value, no member labels, since there's
    // only ever one to show. An ensemble (GEPS, REPS, ...) instead shows
    // computeNormals' 9 representative values (normal.js) as a 3x3
    // table, then every raw member value as a 3-column table below it.
    //
    // isDirection (isCircularDirectionVariable(grid), passed down from
    // hoverLines) adds a little rotated-arrow glyph next to the single
    // value and next to every raw per-member value below - real
    // readings, always meaningful to point an arrow at. The 3x3 normals
    // table deliberately never gets one: computeNormals (normal.js) does
    // plain linear min/max/percentile/average math, which isn't circular-
    // aware - an "average" of members at 350 and 10 degrees comes out
    // 180, backwards for a direction. Fixing that is a separate, bigger
    // change; until then those 9 cells stay numbers-only even for a
    // direction field.
    //
    // Builds the hover tooltip's content as a list of "blocks" -
    // {type:"text", text} for an ordinary line, {type:"table", ...} for
    // the two ensemble tables below - rather than plain lines of text,
    // so showHoverTooltip can render the tables as real <table>
    // elements (see its own comment for why: a 3x3/3-column grid reads
    // far better as actual table cells than as space-padded text).
    function formatMemberValues (values, unit, isDirection, declinationDeg) {
        if (values.length <= 1) {
            var only = values.length === 1 ? values[0] : null;
            if (only === null) return [{ type: "text", text: "no data" }];
            var block = { type: "text", text: formatHoverValue(only, unit) };
            if (isDirection) block.arrowDeg = directionArrowRotationDeg(only, declinationDeg);
            return [block];
        }

        var normals = computeNormals(values);
        if (normals === null) return [{ type: "text", text: "no data (" + values.length + " members)" }];

        var blocks = [{ type: "text", text: values.length + " members" + (unit ? " (" + unit + ")" : "") + ":" }];

        // The 9 normals as a 3x3 table, one cell per STAT_N_Title entry,
        // in the same row grouping normal.pde's own comment uses:
        // [MidLow, Middle, MidHigh] / [M25, M50, M75] / [Min, Ave, Max].
        // No arrowDeg here - see this function's own doc comment above.
        blocks.push({
            type: "table",
            className: "hover-normals",
            rows: [
                [
                    { label: "Leaning Low", value: roundForDisplay(normals.midLow) },
                    { label: "Well-tempered", value: roundForDisplay(normals.middle) },
                    { label: "Leaning High", value: roundForDisplay(normals.midHigh) }
                ],
                [
                    { label: "25th Percentile", value: roundForDisplay(normals.m25) },
                    { label: "50th P.(Median)", value: roundForDisplay(normals.m50) },
                    { label: "75th Percentile", value: roundForDisplay(normals.m75) }
                ],
                [
                    { label: "Minimum", value: roundForDisplay(normals.min) },
                    { label: "Average", value: roundForDisplay(normals.ave) },
                    { label: "Maximum", value: roundForDisplay(normals.max) }
                ]
            ]
        });

        // The raw per-member values as a 3-column table (so 21 members,
        // GEPS/REPS, comes out 3 columns x 7 rows), filled left-to-right
        // top-to-bottom, same reading order the old 4-per-line text used.
        // Each cell is {text, suffix, arrowDeg} rather than one
        // concatenated string whenever isDirection, so showHoverTooltip
        // can insert the arrow glyph between the number and the trailing
        // comma instead of after it.
        var perRow = 3;
        var memberRows = [];
        for (var start = 0; start < values.length; start += perRow) {
            var row = [];
            for (var j = start; j < Math.min(start + perRow, values.length); j++) {
                var v = values[j];
                var suffix = j < values.length - 1 ? "," : "";
                if (isDirection && v !== null) {
                    row.push({ text: "m" + j + ": " + roundForDisplay(v), suffix: suffix, arrowDeg: directionArrowRotationDeg(v, declinationDeg) });
                } else {
                    row.push("m" + j + ": " + (v === null ? "-" : roundForDisplay(v)) + suffix);
                }
            }
            memberRows.push(row);
        }
        blocks.push({ type: "table", className: "hover-members", rows: memberRows });

        return blocks;
    }

    // Shared by both canvases' pointermove handlers: the variable name
    // and level identify *what* is being hovered (same for every pixel,
    // so shown first), then the lon/lat and per-member value(s) say
    // *where* and *what value(s)* at the cursor. describeVariable/
    // describeLevel just read fields info.js already filled in at
    // decode time, so recomputing them on every pointermove costs
    // nothing extra.
    // declinationDeg - the true bearing "screen up" represents at this
    // exact hovered point (see directionArrowRotationDeg's own comment)
    // - is optional: the two callers below only compute and pass it for
    // a direction field (no reason to do that trig for an ordinary
    // physical field it'll never be used for).
    function hoverLines (grid, lonLat, values, declinationDeg) {
        var blocks = [];
        var variable = describeVariable(grid);
        var level = describeLevel(grid);
        if (variable) blocks.push({ type: "text", text: variable + (level ? " @ " + level : "") });
        blocks.push({ type: "text", text: "Longitude " + lonLat[0].toFixed(3) + ", Latitude " + lonLat[1].toFixed(3) });
        Array.prototype.push.apply(blocks, formatMemberValues(values, describeUnit(grid), isCircularDirectionVariable(grid), declinationDeg));
        return blocks;
    }

    function decodeAndRender (bytes, label) {
        showError("");
        try {
            var data = new Uint8Array(bytes);

            // jpeg2000decoder is bundled with grib2class itself and only
            // actually used if the file's Section 5 needs it (see
            // README.md's "Options" table) - harmless to always pass.
            // numMembers is however many GRIB2 messages are actually in
            // this file (see countGribMessages's own comment) - 1 for a
            // deterministic model, 21 for GEPS/REPS - rather than always
            // just 1, which would silently show only an ensemble's first
            // member instead of the real multi-member average
            // computeRatios already does.
            var grid = new grib2class({
                numMembers: countGribMessages(data),
                jpeg2000decoder: grib2class.jpeg2000decoder
            });
            grid.parse(data);

            var ratios = computeRatios(grid);
            renderGridToCanvas(grid, ratios, canvas);
            // A fresh domain's own cells don't line up with whatever
            // ratio the cursor happened to be over on the PREVIOUS
            // domain's colorbar, so any contour line left over from it
            // would be stale/meaningless here - clear it rather than
            // letting it linger until the next colorbar hover. Resetting
            // currentContourRatio itself (not just the visible line)
            // matters too: renderGlobe() (called a little further down,
            // once pitch/roll/yaw are reset for the new domain) redraws
            // #globeContour at whatever currentContourRatio currently
            // holds, so leaving it at a stale non-null value here would
            // have that redraw immediately put a stale line back.
            currentContourRatio = null;
            drawFlatContour(null);

            // The gradient itself (renderColorbar) is grid-independent
            // and was already drawn once at page load - only the end
            // labels need refreshing per file, with this grid's own
            // actual decoded range and unit (see computeDisplayRange's
            // own comment on what that means for an ensemble).
            var displayRange = computeDisplayRange(grid);
            var displayUnit = describeUnit(grid);
            if (displayRange) {
                colorbarMin.textContent = formatHoverValue(displayRange.min, displayUnit);
                colorbarMid.textContent = formatHoverValue((displayRange.min + displayRange.max) / 2, displayUnit);
                colorbarMax.textContent = formatHoverValue(displayRange.max, displayUnit);
            } else {
                colorbarMin.textContent = colorbarMid.textContent = colorbarMax.textContent = "no data";
            }

            currentGrid = grid;
            currentRatios = ratios;
            currentDisplayRange = displayRange;

            // A new domain starts from the same centered, unrotated
            // globe view every time, regardless of how the previous
            // domain's was left - dragging is a per-domain exploration,
            // not a standing camera setting that should carry over.
            pitch = 0;
            roll = 0;
            yaw = 0;
            renderGlobe();
            // Unlike the globe's camera, the local view's own center/
            // radius aren't reset here - they're a place the person
            // picked, not a per-domain exploration state, so switching
            // samples or uploading a new file keeps looking at the same
            // spot (most useful exactly when comparing how several
            // domains cover - or don't cover - that one location).
            renderLocal();

            var variable = describeVariable(grid);
            var level = describeLevel(grid);
            var type = describeType(grid);
            var runTime = formatRunTime(grid);
            var forecastTime = formatForecastTime(grid);
            var validTime = formatValidTime(grid);
            var centre = grid.meta && grid.meta.IdentificationOfCentre;

            var corner0 = grid.getLonLat(0, 0);
            var cornerN = grid.getLonLat(grid.Nx - 1, grid.Ny - 1);
            info.textContent =
                label + "\n" +
                (variable ? variable + "\n" : "") +
                (level ? "level: " + level + "\n" : "") +
                (type ? "type: " + type + "\n" : "") +
                (runTime ? "run: " + runTime + (forecastTime ? "  forecast: " + forecastTime : "") + (validTime ? "  valid: " + validTime : "") + "\n" : "") +
                (centre ? "centre: " + centre + "\n" : "") +
                grid.Nx + " x " + grid.Ny + " grid points\n" +
                "corner (0,0): lon " + corner0[0].toFixed(3) + ", lat " + corner0[1].toFixed(3) + "\n" +
                "corner (Nx-1,Ny-1): lon " + cornerN[0].toFixed(3) + ", lat " + cornerN[1].toFixed(3);
        } catch (e) {
            // Most likely cause here is a file packed with PNG (Template
            // 5.41, e.g. CMC's HRDPA/RDPA precip-analysis products) -
            // this demo deliberately doesn't wire up a pngdecoder (see
            // README.md's note on why it's not bundled), so those files
            // throw rather than silently rendering nothing.
            showError("Could not decode " + label + ": " + e.message);
            info.textContent = "";
        }
    }

    function loadSample (name) {
        fetch("samples/" + name)
            .then(function (response) {
                if (!response.ok) throw new Error(response.status + " " + response.statusText);
                return response.arrayBuffer();
            })
            .then(function (arrayBuffer) {
                decodeAndRender(arrayBuffer, name);
            })
            .catch(function (e) {
                showError("Could not fetch " + name + ": " + e.message);
            });
    }

    // Shared by both #fileInput's own "change" (the file picker) and the
    // page-wide drag-and-drop below - either way a File object is all
    // that's needed from here on.
    function loadFile (file) {
        var reader = new FileReader();
        reader.onload = function () {
            decodeAndRender(reader.result, file.name);
        };
        reader.onerror = function () {
            showError("Could not read " + file.name);
        };
        reader.readAsArrayBuffer(file);
    }

    // Deep-linking: lets a URL name a sample directly (so a link like
    // archmoj.github.io/grib2class/HRDPS, or this page's own
    // ?sample=HRDPS / #HRDPS, loads straight into that sample instead
    // of the dropdown's default). GitHub Pages is a static host with
    // no server-side routing, so a "pretty" path with no matching file
    // - /grib2class/HRDPS - comes back as a 404, and demo/404.html
    // (see its own comment) is what turns that into a real load: it
    // forwards the path's last segment here as ?sample=HRDPS before
    // this script ever runs. The ?sample=/#hash forms need no such
    // redirect - they're the same index.html request either way - so
    // they're read directly, mainly for convenience while testing
    // locally or linking without relying on 404.html.
    function normalizeSampleName (s) {
        return s.toLowerCase().replace(/\.grib2$/, "").replace(/[^a-z0-9]/g, "");
    }

    // Matches by either the <option>'s value (its real file name, e.g.
    // "HRDPS.grib2") or its visible label (e.g. "Lake Erie", which
    // differs from its value "Lake-Erie.grib2" by a dash vs a space) -
    // normalizeSampleName strips punctuation and the extension from
    // both sides so "HRDPS", "hrdps.grib2", "Lake-Erie" and
    // "lake erie" all resolve the same way.
    function findSampleOptionValue (requestedName) {
        if (!requestedName) return null;
        var target = normalizeSampleName(requestedName);
        for (var i = 0; i < sampleSelect.options.length; i++) {
            var opt = sampleSelect.options[i];
            if (normalizeSampleName(opt.value) === target || normalizeSampleName(opt.textContent) === target) {
                return opt.value;
            }
        }
        return null;
    }

    // Captured once, right here at page load, BEFORE updateUrlForSample()
    // below ever gets to rewrite location.pathname. Either a plain visit
    // or a 404.html deep-link redirect (see that file's own comment)
    // both land on a real request for ".../index.html" - that's the one
    // point in this page's life location.pathname is guaranteed to still
    // end in "index.html", so this is the only safe place to strip it.
    // Deriving this fresh from location.pathname on every
    // updateUrlForSample() call instead (as an earlier version of this
    // did) breaks after the first call: once the address bar has been
    // rewritten to ".../GDPS", it no longer ends in "index.html", so the
    // next call's own strip is a no-op and the whole previous path -
    // "GDPS" included - gets used as the base to append the next sample
    // name onto, piling up into ".../GDPSGDWPSGEFS..." with every
    // further selection instead of replacing it.
    var baseUrlPath = location.pathname.replace(/index\.html$/, "");

    // Keeps the address bar in sync with whichever sample is currently
    // selected, so the URL is always something that can be copied and
    // shared/reopened straight back into the same sample - not just
    // right after landing on a deep link, but after every later
    // dropdown change too. history.replaceState only changes what's
    // displayed, not what's loaded, so this never triggers a reload.
    // Not called for a locally loaded file (the file picker or a
    // dropped file) - there's no URL that could reopen an arbitrary
    // local file, so the address bar is deliberately left alone there,
    // still showing whatever sample it last pointed at.
    //
    // Takes the selected <option>'s own LABEL (e.g. "Lake Erie"), not
    // its value (e.g. "Lake-Erie.grib2") - an earlier version of this
    // instead stripped a trailing ".grib2" off the value with
    // name.replace(/\.grib2$/, ""), which only works for as long as
    // every sample's value happens to end in exactly that literal
    // string. The label was never built with a file extension in the
    // first place, so there's nothing to strip here and nothing that
    // could misbehave if a future sample's own name legitimately
    // contained "grib2" as a non-extension substring (e.g. some
    // American models' own raw naming conventions). encodeURIComponent
    // guards against any other character a future label might contain
    // that isn't safe to put straight into a URL path segment.
    function updateUrlForSample (label) {
        history.replaceState(null, "", baseUrlPath + encodeURIComponent(label.replace(/\s+/g, "-")));
    }

    function selectedSampleLabel () {
        return sampleSelect.options[sampleSelect.selectedIndex].textContent;
    }

    // Applied once, at page load, before the initial loadSample() call
    // below - a later change via the dropdown is instead kept in sync
    // by updateUrlForSample() in the "change" handler just below.
    function applyDeepLinkedSample () {
        var requestedName = new URLSearchParams(location.search).get("sample") || location.hash.replace(/^#/, "");
        var matchedValue = findSampleOptionValue(requestedName);
        if (!matchedValue) return;
        sampleSelect.value = matchedValue;
        updateUrlForSample(selectedSampleLabel());
    }

    sampleSelect.addEventListener("change", function () {
        fileInput.value = "";
        updateUrlForSample(selectedSampleLabel());
        loadSample(sampleSelect.value);
    });

    fileInput.addEventListener("change", function () {
        var file = fileInput.files[0];
        if (!file) return;
        loadFile(file);
    });

    // Dropping a file anywhere on the page is a shortcut for the file
    // picker: after downloading a .grib2 from one of the links above,
    // there's no need to open "Choose file" and navigate back to the
    // Downloads folder by hand - the downloaded file can just be dragged
    // straight from there onto this page instead. preventDefault on
    // dragover is required for drop to fire at all (the browser's
    // default action for a dropped file, with no handler, is to
    // navigate away to it); body.drag-over (demo/index.html) gives a
    // visible cue that a drop will be accepted while one is in progress.
    document.addEventListener("dragover", function (e) {
        e.preventDefault();
        document.body.classList.add("drag-over");
    });

    document.addEventListener("dragleave", function (e) {
        // Fires on every child the pointer crosses while dragging, not
        // just on leaving the page - only clear the cue once the drag
        // has actually left the window (relatedTarget is null there;
        // for a child-to-child move it points at the element entered).
        if (e.relatedTarget === null) document.body.classList.remove("drag-over");
    });

    document.addEventListener("drop", function (e) {
        e.preventDefault();
        document.body.classList.remove("drag-over");

        var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!file) return;

        fileInput.value = ""; // so re-picking this same file via "Choose file" later still fires change
        loadFile(file);
    });

    applyDeepLinkedSample();
    loadSample(sampleSelect.value);
}());
