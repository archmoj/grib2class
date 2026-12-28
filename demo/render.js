"use strict";

// Post-processing/rendering logic (colorScale, the flat/globe/local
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
// isCircularDirectionVariable used to be hand-duplicated here (see
// ringSamples.test.js's own comment on why its copy was "kept in
// sync... not re-derived independently" - the same drift risk a hand-
// copied constant would have anywhere else) - aliased from the one
// shared implementation now, the same as every postprocess name below.
// isCategoricalVariable/bearingBetween used to be aliased here too, but
// their only call sites (inside sampleGlobeValues/flatScreenUpBearingDeg
// respectively) have since moved into postprocess.js alongside them.
var ringSamples = window.grib2class.ringSamples;
var isCircularDirectionVariable = ringSamples.isCircularDirectionVariable;
var computeRatios = postprocess.computeRatios;
var computeDisplayRange = postprocess.computeDisplayRange;
var renderColorbar = postprocess.renderColorbar;
var flatRowIsFlipped = postprocess.flatRowIsFlipped;
var renderGridToCanvas = postprocess.renderGridToCanvas;
var unprojectFromScreen = postprocess.unprojectFromScreen;
var renderGridToGlobeCanvas = postprocess.renderGridToGlobeCanvas;
var renderGridToLocalCanvas = postprocess.renderGridToLocalCanvas;
var drawFlatContour = postprocess.drawFlatContour;
var flatCanvasToColRow = postprocess.flatCanvasToColRow;
var drawLocalContour = postprocess.drawLocalContour;
var drawGlobeContour = postprocess.drawGlobeContour;
var drawGlobeGraticule = postprocess.drawGlobeGraticule;
var drawLocalWindowOnGlobe = postprocess.drawLocalWindowOnGlobe;
var drawLocalCrosshair = postprocess.drawLocalCrosshair;
var sampleFlatValues = postprocess.sampleFlatValues;
var sampleGlobeValues = postprocess.sampleGlobeValues;
var pickWindowRatioRange = postprocess.pickWindowRatioRange;
var flatScreenUpBearingDeg = postprocess.flatScreenUpBearingDeg;
var globeTrueNorthScreenAngleDeg = postprocess.globeTrueNorthScreenAngleDeg;
var directionArrowRotationDeg = postprocess.directionArrowRotationDeg;
var computeNormals = postprocess.computeNormals;
// describeVariable/describeLevel/describeType/formatRunTime/
// formatForecastTime/formatValidTime/describeUnit/roundForDisplay/
// formatValueWithUnit used to be this file's own function declarations too
// - moved into grib2class's own describe module (see its header
// comment) once it became clear the hover tooltip (formatMemberValues/
// hoverLines, which stay here - see describe.js's own header comment on
// why) and this file's own static info panel (decodeAndRender below)
// both needed the exact same describers, aliased the same way as every
// postprocess/ringSamples name above.
var describe = window.grib2class.describe;
var describeVariable = describe.describeVariable;
var describeLevel = describe.describeLevel;
var describeType = describe.describeType;
var describeAttribution = describe.describeAttribution;
var formatRunTime = describe.formatRunTime;
var formatForecastTime = describe.formatForecastTime;
var formatValidTime = describe.formatValidTime;
var describeUnit = describe.describeUnit;
var roundForDisplay = describe.roundForDisplay;
var formatValueWithUnit = describe.formatValueWithUnit;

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
    var attribution = document.getElementById("attribution");
    var errorBox = document.getElementById("error");
    var sampleSelect = document.getElementById("sampleSelect");
    var fileInput = document.getElementById("fileInput");
    var ifsDateLink = document.getElementById("ifsDateLink");
    var ifsIndexInput = document.getElementById("ifsIndexInput");
    var ifsIndexNote = document.getElementById("ifsIndexNote");
    var ifsFieldList = document.getElementById("ifsFieldList");
    var hoverTooltip = document.getElementById("hoverTooltip");
    var colorbarCanvas = document.getElementById("colorbar");
    var colorbarMin = document.getElementById("colorbarMin");
    var colorbarMid = document.getElementById("colorbarMid");
    var colorbarMax = document.getElementById("colorbarMax");
    var plotContourCanvas = document.getElementById("plotContour");
    var globeContourCanvas = document.getElementById("globeContour");

    // Grid-independent (colorScale() takes only a 0..1 ratio - see its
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
    // drawGlobeGraticule all need to place themselves on the current globe
    // view - lon0 (the domain's own mid-point longitude, offset by the
    // current yaw) plus pitch/roll/lat0 broken into their sin/cos pairs,
    // and the view's own screen-space circle (cx, cy, radius) for a
    // `size`-square canvas. Factored out once here rather than
    // recomputed inline at each of its three call sites (the hover
    // readout, the right-click recenter, and drawGlobeGraticule below) -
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
    // was quietly blending colorScale()'s already-correct per-pixel
    // colors together on display, for every field, not just a visually
    // noisier ensemble-derived one.
    // Redraws #globeContour alone - drawGlobeContour's own hover line
    // (if any), the graticule, and the local view's own window marker -
    // without touching #globe's own full raster (renderGridToGlobeCanvas
    // below, the expensive part: a full per-pixel projection of the
    // whole grid over the whole sphere). Called by renderGlobe itself
    // (right after that raster redraw, so every full render still ends
    // with an up to date overlay too) and, just as often, on its own:
    // dragging or wheel-zooming the LOCAL view, or recentering it from a
    // flat/globe click, happens far more often than the globe's own
    // grid/orientation actually changes, and only moves the window
    // marker drawn here - re-rastering the whole sphere for every one of
    // those would be pure waste.
    function redrawGlobeOverlay () {
        if (!currentGrid) return;
        var contourRect = globeContourCanvas.getBoundingClientRect();
        if (contourRect.width <= 0) return;

        // Keeps #globeContour's own backing store in sync with its CSS
        // size on every redraw (resize, drag-rotate, a fresh decode, or
        // any of the local-view changes above), the same way
        // drawFlatContour already does for #plotContour.
        // currentContourRatio is only ever non-null while the main
        // colorbar is actively being hovered, which a drag can't be
        // happening during at the same time (dragging starts on #globe
        // itself, only reachable once the pointer has already left the
        // colorbar and cleared this back to null) - so this never
        // actually draws a fresh line mid-drag, just keeps the (usually
        // empty) overlay correctly sized.
        var orientation = { pitch: pitch, roll: roll, yaw: yaw };
        drawGlobeContour(globeContourCanvas, currentGrid, orientation,
            currentContourRatio === null ? null : ratioToValue(currentContourRatio));

        // Drawn after drawGlobeContour, onto the same #globeContour
        // overlay, never before it - drawGlobeContour's own first act on
        // every call is ctx.clearRect() over the whole canvas (see its
        // own comment), so anything drawn earlier would simply be wiped
        // the instant a contour line toggles on or off. Sharing the
        // overlay rather than adding more canvases keeps this to a
        // couple of extra vector-stroke passes on top of whatever
        // drawGlobeContour just left there, in the exact CSS-pixel
        // coordinate space (and dpr transform) that function's own
        // setTransform call already set up and left active.
        var basis = globeCameraBasis(contourRect.width);
        var ctx = globeContourCanvas.getContext("2d");
        drawGlobeGraticule(ctx, basis, contourRect.width);

        // The local view's own window, drawn last so it always wins
        // over the (fainter) graticule beneath it - see
        // drawLocalWindowOnGlobe's own comment. Skipped only if the
        // local view's own lat/lon inputs aren't currently valid numbers
        // (e.g. mid-edit, empty) - same guard renderLocal itself uses.
        var localLat = parseFloat(localLatInput.value);
        var localLon = parseFloat(localLonInput.value);
        if (!isNaN(localLat) && !isNaN(localLon)) {
            var localRadiusKm = clampLocalRadiusKm(parseFloat(localRadiusInput.value));
            drawLocalWindowOnGlobe(ctx, basis, { lat: localLat, lon: localLon, radiusKm: localRadiusKm });
        }
    }

    function renderGlobe () {
        if (!currentGrid) return;
        var displaySize = globeFrame.clientWidth;
        if (displaySize <= 0) return;

        globeCanvas.width = displaySize;
        globeCanvas.height = displaySize;
        var orientation = { pitch: pitch, roll: roll, yaw: yaw };
        renderGridToGlobeCanvas(globeCanvas, currentGrid, currentRatios, orientation);
        redrawGlobeOverlay();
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
        minEl.textContent = formatValueWithUnit(physMin, unit);
        midEl.textContent = formatValueWithUnit((physMin + physMax) / 2, unit);
        maxEl.textContent = formatValueWithUnit(physMax, unit);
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
    function redrawLocalContour (contourCanvasEl, range, barRatio, where) {
        if (barRatio === null || !range) {
            drawLocalContour(contourCanvasEl, null, where, null);
        } else {
            var actualRatio = range.ratioMin + barRatio * (range.ratioMax - range.ratioMin);
            drawLocalContour(contourCanvasEl, currentGrid, where, ratioToValue(actualRatio));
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

    // The local view's own radius bounds - shared by every place below
    // that reads localRadiusInput (renderLocal, the colorbar hover
    // handlers, handleLocalPointerMove, startLocalDrag, and the wheel-
    // zoom handler further down), so there's exactly one place that
    // decides what counts as too close or too far out, not a magic
    // number repeated at each call site. min=20 keeps the view from
    // zooming into a window so small the grid's own resolution (rather
    // than anything genuinely worth seeing) dominates the picture;
    // max=2000 keeps it from zooming out so far the "local" view stops
    // meaning anything next to the flat/globe views that already show
    // the whole grid.
    var LOCAL_RADIUS_MIN_KM = 20;
    var LOCAL_RADIUS_MAX_KM = 2000;

    function clampLocalRadiusKm (radiusKm) {
        if (isNaN(radiusKm)) return LOCAL_RADIUS_MIN_KM;
        return Math.max(LOCAL_RADIUS_MIN_KM, Math.min(LOCAL_RADIUS_MAX_KM, radiusKm));
    }

    function renderLocal () {
        if (!currentGrid) return;
        var fitSize = localFitFrame.clientWidth;
        var windowSize = localWindowFrame.clientWidth;
        if (fitSize <= 0 || windowSize <= 0) return;

        var lat = parseFloat(localLatInput.value);
        var lon = parseFloat(localLonInput.value);
        var radiusKm = clampLocalRadiusKm(parseFloat(localRadiusInput.value));
        if (isNaN(lat) || isNaN(lon)) return;
        var where = { lat: lat, lon: lon, radiusKm: radiusKm };

        var unit = describeUnit(currentGrid);

        localFitCanvas.width = fitSize;
        localFitCanvas.height = fitSize;
        var fitRange = renderGridToLocalCanvas(localFitCanvas, currentGrid, currentRatios, where, "fit");
        updateLocalColorbar(localFitColorbarMin, localFitColorbarMid, localFitColorbarMax, fitRange, unit);
        currentLocalFitRange = fitRange;
        redrawLocalContour(localFitContourCanvas, fitRange, currentLocalFitContourRatio, where);

        var windowRatioRange = pickWindowRatioRange(currentGrid, lat, lon, currentDisplayRange);
        // Redrawn every call, not just once like localFitColorbar above -
        // see renderColorbar's own header comment on why the "Base-Range"
        // key isn't grid-independent the way the other two are: this is
        // the one place the picked half's own {min, max} actually changes
        // which slice of colorScale() gets drawn.
        renderColorbar(localWindowColorbar, windowRatioRange.min, windowRatioRange.max);
        localWindowCanvas.width = windowSize;
        localWindowCanvas.height = windowSize;
        var windowRange = renderGridToLocalCanvas(localWindowCanvas, currentGrid, currentRatios, where, "windowed", windowRatioRange);
        updateLocalColorbar(localWindowColorbarMin, localWindowColorbarMid, localWindowColorbarMax, windowRange, unit);
        currentLocalWindowRange = windowRange;
        redrawLocalContour(localWindowContourCanvas, windowRange, currentLocalWindowContourRatio, where);
    }

    // Every place that changes the local view's own lat/lon/radius -
    // dragging or wheel-zooming either panel, recentering from a flat/
    // globe click, or editing the inputs directly - needs both of these
    // run together: renderLocal to redraw the two local panels
    // themselves, and redrawGlobeOverlay so the window marker
    // drawLocalWindowOnGlobe just added tracks the same change on the
    // globe. One shared wrapper rather than pairing the two calls at
    // each of those 6 call sites separately, so there's one place that
    // knows a local-view change always means both, not six places that
    // each have to remember it.
    function renderLocalAndGlobeOverlay () {
        renderLocal();
        redrawGlobeOverlay();
        updateLocalViewUrlParams();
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


    canvas.addEventListener("pointermove", function (e) {
        if (!currentGrid) return;

        var hit = flatCanvasToColRow(canvas, currentGrid, e.clientX, e.clientY);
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
    // grid-index lookup (flatCanvasToColRow, shared with the pointermove
    // handler just above) rather than the globe's inverse projection,
    // since #plot is a 1:1 pixel grid and the globe isn't.
    canvas.addEventListener("contextmenu", function (e) {
        e.preventDefault();
        if (!currentGrid) return;

        var hit = flatCanvasToColRow(canvas, currentGrid, e.clientX, e.clientY);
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
        renderLocalAndGlobeOverlay();
    });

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
        blocks.push({ type: "text", text: formatValueWithUnit(ratioToValue(ratio), describeUnit(currentGrid)) });
        return blocks;
    }

    // Hovering the main colorbar traces the exact value under the cursor
    // back onto BOTH the flat view (drawFlatContour, above) and the
    // globe (drawGlobeContour) - they share this one colorbar, so one
    // hover drives both overlays at once - and shows that same value as
    // a regular hover tooltip (showHoverTooltip, shared with #plot's and
    // the globe's own hover handling). ratio is just the fraction of the
    // way across the bar's own width, since renderColorbar draws
    // colorScale()'s full 0..1 gradient edge to edge with no margin.
    colorbarCanvas.addEventListener("pointermove", function (e) {
        var rect = colorbarCanvas.getBoundingClientRect();
        var ratio = (e.clientX - rect.left) / rect.width;
        currentContourRatio = Math.max(0, Math.min(1, ratio));

        if (currentGrid && currentDisplayRange) {
            var value = ratioToValue(currentContourRatio);
            drawFlatContour(plotContourCanvas, currentGrid, value);
            // redrawGlobeOverlay, not drawGlobeContour directly: that
            // function's own first act is ctx.clearRect() over the whole
            // overlay (see its own comment), which would otherwise wipe
            // the graticule and the local view's own window marker
            // (drawLocalWindowOnGlobe) every time this fires, with
            // nothing below to put them back - redrawGlobeOverlay is the
            // one place that draws the contour AND redraws both of those
            // after it, reading currentContourRatio (just set above)
            // itself rather than needing value passed in again.
            redrawGlobeOverlay();
            showHoverTooltip(e.clientX, e.clientY, colorbarHoverBlocks(currentContourRatio));
        } else {
            drawFlatContour(plotContourCanvas, currentGrid, null);
            redrawGlobeOverlay();
            hideHoverTooltip();
        }
    });
    colorbarCanvas.addEventListener("pointerleave", function () {
        currentContourRatio = null;
        drawFlatContour(plotContourCanvas, currentGrid, null);
        redrawGlobeOverlay();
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
            var radiusKm = clampLocalRadiusKm(parseFloat(localRadiusInput.value));
            if (isNaN(lat) || isNaN(lon)) return;

            var rect = colorbarCanvasEl.getBoundingClientRect();
            var barRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            setBarRatio(barRatio);

            var range = getRange();
            redrawLocalContour(contourCanvasEl, range, barRatio, { lat: lat, lon: lon, radiusKm: radiusKm });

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
            var radiusKm = clampLocalRadiusKm(parseFloat(localRadiusInput.value));
            if (!isNaN(lat) && !isNaN(lon)) {
                redrawLocalContour(contourCanvasEl, null, null, { lat: lat, lon: lon, radiusKm: radiusKm });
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
            declinationDeg = globeTrueNorthScreenAngleDeg(lonLat[0], lonLat[1], basis);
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
        renderLocalAndGlobeOverlay();
    });

    // Drag-to-pan state for the local view's own two panels - declared
    // here, ahead of localScreenToLonLat/handleLocalPointerMove below,
    // because handleLocalPointerMove reads localDragging on every hover
    // move (see its own comment on why); startLocalDrag/moveLocalDrag/
    // endLocalDrag (further down, where the rest of the drag gesture's
    // own comment lives) are what actually set it.
    var localDragging = false;
    var localDragCanvas = null;
    var localDragCenterLat = 0;
    var localDragCenterLon = 0;
    var localDragRadiusKm = 0;
    var localDragAnchorLonLat = null;

    // The local view's own inverse projection - screen position back to
    // lon/lat - mirrors renderGridToLocalCanvas's forward one exactly
    // (same center/scale, solved backward), rather than calling
    // grid.getIxIy: that would answer "which native grid cell is this
    // geographic point in", a question about the DATA's own coordinate
    // system, whereas what's needed here is "what geographic point is
    // under the cursor on THIS rendered picture" - a question about the
    // view, answered by this view's own projection alone, independent
    // of whatever grid happens to be loaded. Takes lat/lon/radiusKm as
    // plain arguments rather than reading localLatInput/localLonInput/
    // localRadiusInput itself - handleLocalPointerMove below always
    // wants today's live values, but the drag handlers further down
    // need to solve this same projection against a frozen drag-start
    // center instead (see their own comment on why), so neither caller
    // can just be "whatever the inputs currently say" baked in here.
    // canvasEl is whichever of localFitCanvas/localWindowCanvas the
    // caller is working with.
    function localScreenToLonLat (canvasEl, clientX, clientY, lat, lon, radiusKm) {
        var rect = canvasEl.getBoundingClientRect();
        var scalePx = canvasEl.width / rect.width;
        var sx = (clientX - rect.left) * scalePx;
        var sy = (clientY - rect.top) * scalePx;

        var size = canvasEl.width;
        var cx = size / 2;
        var cy = size / 2;
        var scale = size / (2 * radiusKm);
        var cosLat = Math.cos(lat * Math.PI / 180);
        var kmPerDegLon = 111.32 * Math.max(0.01, cosLat);

        var eastKm = (sx - cx) / scale;
        var northKm = (cy - sy) / scale;
        return [lon + eastKm / kmPerDegLon, lat + northKm / 111.32];
    }

    // grid.getValue (below) is what actually reads the data at that
    // point, the same bilinear/nearest/circular lookup sampleGlobeValues
    // above uses, for the same reasons given on its own comment - a
    // hovered screen pixel only rarely lands exactly on a native grid
    // vertex here either.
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
    // Skips its own work while a drag is in progress (see
    // startLocalDrag's own comment) - same reasoning, and same
    // dragging-flag-checked-first shape, as globeCanvas's own hover
    // pointermove handler further up.
    function handleLocalPointerMove (canvasEl, e) {
        if (localDragging || !currentGrid) return;

        var lat = parseFloat(localLatInput.value);
        var lon = parseFloat(localLonInput.value);
        var radiusKm = clampLocalRadiusKm(parseFloat(localRadiusInput.value));
        if (isNaN(lat) || isNaN(lon)) return;

        var lonLat = localScreenToLonLat(canvasEl, e.clientX, e.clientY, lat, lon, radiusKm);

        var values = sampleGlobeValues(currentGrid, lonLat[0], lonLat[1]);
        var anyValid = values.some(function (v) {
            return v !== null;
        });
        if (!anyValid) {
            hideHoverTooltip(); // in the view's own window, but outside this grid's own coverage
            return;
        }

        showHoverTooltip(e.clientX, e.clientY, hoverLines(currentGrid, lonLat, values));
    }

    // Drag-to-pan for the local view's own two panels. Unlike the globe
    // (orbit/rotate around a fixed sphere) or #plot (always shows the
    // whole grid - see its own comment on why there's nothing there to
    // drag), this view's camera is a movable lat/lon/radius window, so
    // dragging it recenters rather than rotates. Shared by both panels
    // (see renderLocal's own comment: both always show the same place/
    // radius) - a drag started on either one updates the same
    // localLatInput/localLonInput and so redraws both.
    //
    // The dragged point itself, not a fixed pixels-per-degree rate,
    // decides how far the center moves: localScreenToLonLat solves for
    // the anchor geographic point once at pointerdown, then on every
    // later move re-solves where that same screen position would fall
    // if the center hadn't moved yet, and shifts the center by exactly
    // the difference - so the point originally grabbed stays under the
    // cursor for the whole gesture, the same feel as dragging a real
    // map. That also absorbs this view's own latitude-dependent east/
    // west scale (localScreenToLonLat's kmPerDegLon) automatically,
    // rather than needing a separate guessed-at sensitivity constant the
    // way the globe's own DRAG_SENSITIVITY is.
    //
    // localDragCenterLat/Lon/RadiusKm freeze the drag's own starting
    // center/radius for the whole gesture rather than re-reading
    // localLatInput/localLonInput on every move: re-reading them mid-
    // drag would mean solving against a center that this same drag has
    // already shifted, double-counting every earlier move's own delta.
    // (State itself declared up with localScreenToLonLat, above - see
    // that comment for why.)
    function startLocalDrag (canvasEl, e) {
        if (!currentGrid) return;
        var lat = parseFloat(localLatInput.value);
        var lon = parseFloat(localLonInput.value);
        var radiusKm = clampLocalRadiusKm(parseFloat(localRadiusInput.value));
        if (isNaN(lat) || isNaN(lon)) return;

        // Same reasoning as globeCanvas's own pointerdown handler:
        // without this, Chrome can treat the drag as a native image-
        // drag/text-selection gesture instead, swallowing the
        // pointermove events this needs.
        e.preventDefault();
        localDragging = true;
        localDragCanvas = canvasEl;
        localDragCenterLat = lat;
        localDragCenterLon = lon;
        localDragRadiusKm = radiusKm;
        localDragAnchorLonLat = localScreenToLonLat(canvasEl, e.clientX, e.clientY, lat, lon, radiusKm);
        canvasEl.setPointerCapture(e.pointerId);
        // Same reasoning as globeCanvas's own pointerdown handler: a
        // tooltip left over from before the drag started would
        // otherwise just sit there, frozen and increasingly wrong, for
        // the whole gesture.
        hideHoverTooltip();
    }

    function moveLocalDrag (e) {
        if (!localDragging) return;
        var currentLonLat = localScreenToLonLat(
            localDragCanvas, e.clientX, e.clientY,
            localDragCenterLat, localDragCenterLon, localDragRadiusKm
        );
        localLonInput.value = (localDragCenterLon + (localDragAnchorLonLat[0] - currentLonLat[0])).toFixed(4);
        localLatInput.value = (localDragCenterLat + (localDragAnchorLonLat[1] - currentLonLat[1])).toFixed(4);
        renderLocalAndGlobeOverlay();
    }

    function endLocalDrag () {
        localDragging = false;
        localDragCanvas = null;
    }

    // Scroll-to-zoom for the local view's own two panels - changes
    // localRadiusInput (the "window" half-width in km) rather than the
    // center, which startLocalDrag/moveLocalDrag above already handle.
    // Shared by both panels for the same reason dragging is: renderLocal
    // reads one shared radius for both, so a wheel event on either one
    // zooms both together.
    //
    // A multiplicative step (radiusKm *= factor), not an additive one
    // (radiusKm -= fixedKm): a fixed km step would feel huge once
    // zoomed in close (a 50km step on an already-5km view) and
    // imperceptible zoomed way out (that same 50km step on a 2000km
    // view), where a percentage change feels like the same amount of
    // "zoom" at any scale - the usual convention for map zoom.
    //
    // factor is derived from e.deltaY itself (exponentially) rather
    // than a fixed per-event step, so one big trackpad flick and one
    // small one scale proportionately instead of just counting as "one
    // zoom step" each - deltaY's own sign and magnitude already vary a
    // lot between a notched mouse wheel (usually chunky ~100-per-notch
    // jumps) and a trackpad's smooth, continuous pixel deltas, and this
    // treats both the same way rather than special-casing e.deltaMode.
    // Clamped to a sane per-event range so one unusually large delta
    // (some trackpads/touchpads can report a big burst at once) can't
    // jump the radius by an extreme multiple in a single tick. The
    // resulting radius is then clamped again through the same
    // clampLocalRadiusKm used everywhere else (LOCAL_RADIUS_MIN_KM/
    // LOCAL_RADIUS_MAX_KM, above renderLocal) - zooming in stops at 20km
    // and zooming out stops at 2000km, not a separate zoom-only bound.
    var LOCAL_ZOOM_WHEEL_SENSITIVITY = 0.0015;

    function handleLocalWheelZoom (e) {
        if (!currentGrid) return;
        e.preventDefault();

        var radiusKm = clampLocalRadiusKm(parseFloat(localRadiusInput.value));

        var factor = Math.exp(e.deltaY * LOCAL_ZOOM_WHEEL_SENSITIVITY);
        factor = Math.max(0.5, Math.min(2, factor));

        var newRadiusKm = clampLocalRadiusKm(radiusKm * factor);
        localRadiusInput.value = Math.round(newRadiusKm * 100) / 100;
        renderLocalAndGlobeOverlay();
    }

    [localFitCanvas, localWindowCanvas].forEach(function (canvasEl) {
        canvasEl.addEventListener("pointerdown", function (e) {
            startLocalDrag(canvasEl, e);
        });
        canvasEl.addEventListener("pointermove", function (e) {
            if (localDragging) {
                moveLocalDrag(e);
                return;
            }
            handleLocalPointerMove(canvasEl, e);
        });
        canvasEl.addEventListener("pointerup", endLocalDrag);
        canvasEl.addEventListener("pointercancel", endLocalDrag);
        canvasEl.addEventListener("pointerleave", hideHoverTooltip);
        // { passive: false } so preventDefault above actually stops the
        // page itself from scrolling under the cursor while zooming -
        // browsers default wheel listeners to passive (silently
        // ignoring preventDefault) unless told otherwise.
        canvasEl.addEventListener("wheel", handleLocalWheelZoom, { passive: false });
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
            drawFlatContour(plotContourCanvas, currentGrid, currentContourRatio === null ? null : ratioToValue(currentContourRatio));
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
    localLatInput.addEventListener("input", renderLocalAndGlobeOverlay);
    localLonInput.addEventListener("input", renderLocalAndGlobeOverlay);
    localRadiusInput.addEventListener("input", renderLocalAndGlobeOverlay);

    function showError (message) {
        errorBox.textContent = message;
        errorBox.hidden = !message;
    }

    // values is one entry per ensemble member (null where that member is
    // missing/masked at this exact point) - see sampleFlatValues/
    // sampleGlobeValues above. A single-member domain (GDPS, GFS, ...)
    // shows just like before: one value, no member labels, since there's
    // only ever one to show. An ensemble (GEPS, REPS, ...) instead shows
    // computeNormals' 9 representative values (postprocess.js) as a 3x3
    // table, then every raw member value as a 3-column table below it.
    //
    // isDirection (isCircularDirectionVariable(grid), passed down from
    // hoverLines) adds a little rotated-arrow glyph next to the single
    // value and next to every raw per-member value below - real
    // readings, always meaningful to point an arrow at. The 3x3 normals
    // table deliberately never gets one: computeNormals (postprocess.js) does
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
            var block = { type: "text", text: formatValueWithUnit(only, unit) };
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

            // jpeg2000decoder/ccsdsDecoder are both bundled with
            // grib2class itself and only actually used if the file's
            // Section 5 needs them (see README.md's "Options" table) -
            // harmless to always pass both regardless of which domain is
            // loaded (pngdecoder is the one option deliberately left
            // unwired here - see the catch block below).
            // numMembers is however many GRIB2 messages are actually in
            // this file (see countGribMessages's own comment) - 1 for a
            // deterministic model, 21 for GEPS/REPS - rather than always
            // just 1, which would silently show only an ensemble's first
            // member instead of the real multi-member average
            // computeRatios already does.
            var grid = new grib2class({
                numMembers: countGribMessages(data),
                jpeg2000decoder: grib2class.jpeg2000decoder,
                ccsdsDecoder: grib2class.ccsdsDecoder
            });
            grid.parse(data);

            var ratios = computeRatios(grid);
            renderGridToCanvas(canvas, grid, ratios);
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
            drawFlatContour(plotContourCanvas, currentGrid, null);

            // The gradient itself (renderColorbar) is grid-independent
            // and was already drawn once at page load - only the end
            // labels need refreshing per file, with this grid's own
            // actual decoded range and unit (see computeDisplayRange's
            // own comment on what that means for an ensemble).
            var displayRange = computeDisplayRange(grid);
            var displayUnit = describeUnit(grid);
            if (displayRange) {
                colorbarMin.textContent = formatValueWithUnit(displayRange.min, displayUnit);
                colorbarMid.textContent = formatValueWithUnit((displayRange.min + displayRange.max) / 2, displayUnit);
                colorbarMax.textContent = formatValueWithUnit(displayRange.max, displayUnit);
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
            // Keeps ?lat=/?lon=/?radiusKm= on the address bar even on a
            // sample switch or file upload - updateUrlForSample() above
            // (called from the "change" handler, before loadSample() got
            // here) already does this too, but only from whatever the
            // inputs held at that moment; a deep-linked ?lat=/?lon=
            // applied via applyDeepLinkedLocalView() just before the very
            // first loadSample() call hasn't been written back yet until
            // this runs.
            updateLocalViewUrlParams();

            var variable = describeVariable(grid);
            var level = describeLevel(grid);
            var type = describeType(grid);
            var runTime = formatRunTime(grid);
            var forecastTime = formatForecastTime(grid);
            var validTime = formatValidTime(grid);
            var centre = grid.meta && grid.meta.IdentificationOfCentre;

            var corner0 = grid.getLonLat(0, 0);
            var cornerN = grid.getLonLat(grid.Nx - 1, grid.Ny - 1);
            // Set alongside info.textContent (not as its own first line
            // inside it) so it stays visually distinct from the decoded
            // fields below it - see its own CSS comment in index.html.
            attribution.textContent = describeAttribution(grid) || "";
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
            attribution.textContent = "";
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

    // Points "today's runs" (the fresher-data-details disclosure's own
    // ECMWF link) at today's actual UTC date folder on data.ecmwf.int -
    // there's no "today" alias there the way dd.weather.gc.ca's CMC links
    // get to rely on, so this has to be computed, not hardcoded. Left as
    // a date-folder link, not a deep link into one specific run/hour/
    // file: which runs are actually published yet varies through the day,
    // so (as with the CMC links above) this hands the person ECMWF's own
    // browsable listing to pick a real file from, rather than guessing
    // one that might still be a 404.
    (function pointIfsLinkAtToday () {
        function pad2 (n) {
            return (n < 10 ? "0" : "") + n;
        }
        var now = new Date();
        var yyyymmdd = now.getUTCFullYear() + pad2(now.getUTCMonth() + 1) + pad2(now.getUTCDate());
        ifsDateLink.href = "https://data.ecmwf.int/forecasts/" + yyyymmdd + "/";
    })();

    // Parses an uploaded ECMWF ".index" file's text: one JSON object per
    // line (not a JSON array - the file as a whole isn't valid JSON, only
    // each line is), each describing one field inside the matching
    // .grib2 file - mirrors fetchLinks.js's own parseEcmwfIndexRange, but
    // lists every record instead of matching one by param/levtype (the
    // whole point here is letting the person browse every field this
    // particular file actually has, not just the 3 this demo's own build
    // pipeline fetches).
    function parseEcmwfIndexLines (text) {
        var records = [];
        text.split("\n").forEach(function (line) {
            line = line.trim();
            if (!line) return;
            try {
                records.push(JSON.parse(line));
            } catch (e) {
                // a stray blank/malformed line shouldn't abort the whole file
            }
        });
        return records;
    }

    // "2t (sfc)", "t 850 (pl)", "gh 500 (pl)" - param first since that's
    // what a person is most likely scanning for, levelist (when present -
    // surface fields have none) right after it so pressure-level fields
    // sharing a param sort together, levtype last as the least
    // distinguishing part of the label.
    function ifsFieldLabel (record) {
        return record.param +
            (record.levelist ? " " + record.levelist : "") +
            " (" + record.levtype + ")";
    }

    // Rebuilds the one real .grib2 URL this record lives in, purely from
    // fields already inside the index record itself (date/time/stream/
    // type) - deliberately not from the uploaded File object's own .name,
    // which a browser is free to have renamed (e.g. appending "(1)" on a
    // repeat download) and which some OSes mangle further still. Mirrors
    // fetchLinks.js's own buildIfsRequest() URL shape exactly.
    function buildIfsGrib2Url (record) {
        var runHour = record.time.slice(0, 2);
        var filename = record.date + "000000-" + record.step + "h-" + record.stream + "-" + record.type + ".grib2";
        return "https://data.ecmwf.int/forecasts/" + record.date + "/" + runHour + "z/ifs/0p25/" + record.stream + "/" + filename;
    }

    // Fetches just one field's own byte range out of the real .grib2 file
    // - the whole reason to have parsed the .index file at all, rather
    // than asking the person to download the (often 100+ MB) real file in
    // full. A single ranged response for one field is itself a complete,
    // standalone, directly-decodable GRIB2 message (confirmed against
    // grib2_solarchvision's own production ECMWF fetch, which has relied
    // on exactly this for its own byte-range IFS reads) - handed to
    // decodeAndRender() exactly like a locally-picked file would be.
    //
    // This is the one part of this feature with a real, unresolved risk:
    // data.ecmwf.int may not send back the Access-Control-Allow-Origin
    // header a cross-origin browser fetch() needs to read the response at
    // all (unlike the plain top-level downloads the "today's runs"/
    // .index links above rely on, which aren't subject to that check in
    // the first place) - nothing here could confirm one way or the other
    // ahead of a real browser actually trying it against the live site,
    // so this fails toward a working fallback (download the whole file
    // normally, then use it like any other local file) rather than a
    // dead end.
    function fetchIfsFieldByteRange (record, button) {
        var url = buildIfsGrib2Url(record);
        var label = ifsFieldLabel(record);
        var originalText = button.textContent;
        button.disabled = true;
        button.textContent = label + " \u2026";
        showError("");

        function resetButton () {
            button.disabled = false;
            button.textContent = originalText;
        }

        fetch(url, { headers: { Range: "bytes=" + record._offset + "-" + (record._offset + record._length) } })
            .then(function (response) {
                if (response.status !== 206) {
                    // The server ignored the Range header and sent the
                    // whole multi-field file (or refused outright) -
                    // either way, decoding it as if it were just this one
                    // field would misread it as that many ensemble
                    // members of one field instead.
                    throw new Error("server did not honor the byte-range request (got HTTP " + response.status + ", expected 206)");
                }
                return response.arrayBuffer();
            })
            .then(function (arrayBuffer) {
                decodeAndRender(arrayBuffer, label);
                resetButton();
            })
            .catch(function (e) {
                showError(
                    "Could not fetch " + label + " directly (" + e.message + ") - this is most likely " +
                    "data.ecmwf.int's CORS policy blocking a cross-origin request from this page, not a " +
                    "problem with the field itself. You can still get it: open " + url + " in a new tab to " +
                    "download the whole file, then drag it onto the drop zone above (or open it with " +
                    "\"Choose file\") to render it."
                );
                resetButton();
            });
    }

    function renderIfsFieldList (records) {
        ifsFieldList.textContent = "";
        records
            .slice()
            .sort(function (a, b) {
                return ifsFieldLabel(a) < ifsFieldLabel(b) ? -1 : 1;
            })
            .forEach(function (record) {
                var button = document.createElement("button");
                button.type = "button";
                button.className = "ifs-field-btn";
                button.textContent = ifsFieldLabel(record);
                button.addEventListener("click", function () {
                    fetchIfsFieldByteRange(record, button);
                });
                ifsFieldList.appendChild(button);
            });
        ifsFieldList.hidden = records.length === 0;
    }

    ifsIndexInput.addEventListener("change", function () {
        var file = ifsIndexInput.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
            var records = parseEcmwfIndexLines(reader.result);
            if (records.length === 0) {
                ifsIndexNote.textContent = "Could not find any fields in " + file.name + " - is this really an ECMWF .index file?";
                ifsFieldList.hidden = true;
                return;
            }
            ifsIndexNote.textContent = file.name + ": " + records.length + " field(s) - pick one to fetch just that field's bytes.";
            renderIfsFieldList(records);
        };
        reader.onerror = function () {
            ifsIndexNote.textContent = "Could not read " + file.name;
        };
        reader.readAsText(file);
    });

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

    // Captured once, right alongside baseUrlPath above and for the same
    // reason: updateUrlForSample() below replaces the whole address
    // (path AND query/hash) with just baseUrlPath + the sample name, so
    // any ?lat=/?lon=/?radiusKm= (or legacy ?sample=/#hash) a deep link
    // arrived with would already be gone by the time a function reads
    // location.search itself. Reading it fresh into this var before
    // that first replaceState is the only point in the page's life
    // those params are guaranteed to still be there.
    var initialUrlParams = new URLSearchParams(location.search);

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
    //
    // This wipes any existing ?lat=/?lon=/?radiusKm= query string along
    // with everything else in the address, so it always re-appends them
    // right away from the local view's own current values - the address
    // bar never sits, even briefly, on a URL missing the local view
    // that's actually on screen.
    function updateUrlForSample (label) {
        history.replaceState(null, "", baseUrlPath + encodeURIComponent(label.replace(/\s+/g, "-")));
        updateLocalViewUrlParams();
    }

    function selectedSampleLabel () {
        return sampleSelect.options[sampleSelect.selectedIndex].textContent;
    }

    // Mirrors updateUrlForSample, but for the local view's own center/
    // radius: keeps ?lat=/?lon=/?radiusKm= on the current URL (whatever
    // path updateUrlForSample last set) in sync with localLatInput/
    // localLonInput/localRadiusInput, so a copied link reopens looking
    // at the same spot, not just the same sample. Called from
    // renderLocalAndGlobeOverlay() (every pan, zoom, recenter, or typed
    // edit) and once more from updateUrlForSample() above (a sample
    // switch doesn't move the local view - see renderLocalAndGlobeOverlay's
    // own comment on that - but it does blank these params out, so they
    // need putting straight back). Skipped while lat/lon aren't valid
    // numbers yet (e.g. the very first call before any grid has loaded
    // and the inputs still hold their blank/placeholder state).
    function updateLocalViewUrlParams () {
        var lat = parseFloat(localLatInput.value);
        var lon = parseFloat(localLonInput.value);
        if (isNaN(lat) || isNaN(lon)) return;
        var radiusKm = clampLocalRadiusKm(parseFloat(localRadiusInput.value));
        var params = new URLSearchParams(location.search);
        params.set("lat", lat.toFixed(4));
        params.set("lon", lon.toFixed(4));
        params.set("radiusKm", Math.round(radiusKm * 100) / 100);
        history.replaceState(null, "", location.pathname + "?" + params.toString());
    }

    // Applied once, at page load, before the initial loadSample() call
    // below - a later change via the dropdown is instead kept in sync
    // by updateUrlForSample() in the "change" handler just below.
    function applyDeepLinkedSample () {
        var requestedName = initialUrlParams.get("sample") || location.hash.replace(/^#/, "");
        var matchedValue = findSampleOptionValue(requestedName);
        if (!matchedValue) return;
        sampleSelect.value = matchedValue;
        updateUrlForSample(selectedSampleLabel());
    }

    // Applied once, at page load, before the initial loadSample() call
    // below - restores the local view's own center/radius from a
    // shared link's ?lat=/?lon=/?radiusKm=, the same way
    // applyDeepLinkedSample() above restores which sample is selected.
    // Must read from initialUrlParams (captured before any
    // replaceState), not location.search directly: applyDeepLinkedSample()
    // runs right before this at page load and, via updateUrlForSample(),
    // already rewrites the address to drop the query string entirely.
    // Leaves the inputs at whatever default the HTML gives them if the
    // link didn't specify a valid lat/lon - loadSample() below still
    // renders the local view at that default, same as a plain visit.
    function applyDeepLinkedLocalView () {
        var lat = parseFloat(initialUrlParams.get("lat"));
        var lon = parseFloat(initialUrlParams.get("lon"));
        if (isNaN(lat) || isNaN(lon)) return;
        localLatInput.value = lat;
        localLonInput.value = lon;
        var radiusKm = parseFloat(initialUrlParams.get("radiusKm"));
        if (!isNaN(radiusKm)) localRadiusInput.value = clampLocalRadiusKm(radiusKm);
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
    applyDeepLinkedLocalView();
    loadSample(sampleSelect.value);
}());
