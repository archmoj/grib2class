"use strict";

// Post-processing/rendering logic (colorScale, the flat/globe/local
// canvas renderers, contour tracing, ...) lives in grib2class's own
// postprocess module; these are just local aliases to it.
var postprocess = window.grib2class.postprocess;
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
// Same idea: describe-module aliases, shared by the hover tooltip and
// the static info panel (decodeAndRender below).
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

// GRIB2 messages are concatenated back-to-back with no index: one
// message per ensemble member, each starting with a 16-byte Section 0
// ("GRIB" + reserved + discipline + edition + an 8-byte total length).
// A multi-message file isn't necessarily an ensemble, though - it can
// bundle unrelated parameters as consecutive messages instead - so this
// only counts further messages as members if their Section 4 parameter
// category+number match the first message's; it stops at the first
// mismatch or unrecognized layout rather than guessing. This is how the
// demo picks numMembers automatically instead of hard-coding it.
//
// BigInt avoids overflow reading Section 0's 8-byte length field (a
// plain 32-bit `<<` can't); every real message size here is far below
// Number.MAX_SAFE_INTEGER, so the Number() conversion is always exact.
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
    // Two side-by-side copies of the same place: a "Local-Range" panel
    // ("fit") and a "Base-Range" panel ("windowed"), sharing one set of
    // lat/lon/radius inputs so they always show the same window and
    // only differ in how they color it (see renderLocal below).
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
    var hoverTooltip = document.getElementById("hoverTooltip");
    var colorbarCanvas = document.getElementById("colorbar");
    var colorbarMin = document.getElementById("colorbarMin");
    var colorbarMid = document.getElementById("colorbarMid");
    var colorbarMax = document.getElementById("colorbarMax");
    var plotContourCanvas = document.getElementById("plotContour");
    var globeContourCanvas = document.getElementById("globeContour");

    // Grid-independent (colorScale() takes only a 0..1 ratio), so these
    // draw once here rather than on every decode; decodeAndRender/
    // updateLocalColorbar just update their text labels afterward.
    // localWindowColorbar isn't drawn here since its range does change
    // per render - renderLocal draws it fresh each time.
    renderColorbar(colorbarCanvas);
    renderColorbar(localFitColorbar);

    // grib2class.browser.min.js loads as a plain synchronous <script>
    // right before this one, so window.grib2class should already exist
    // by the time this IIFE runs - unless that script's own request
    // failed (dropped connection, stale cache, an ad/script blocker).
    // Checking once up front gives an accurate error message instead of
    // a confusing "grib2class is not defined" surfacing later as if the
    // sample file itself were the problem, and skips wiring up handlers
    // that would all hit the same missing global. Not retried
    // automatically - a plain page reload is the actual fix.
    if (typeof grib2class === "undefined") {
        errorBox.textContent =
            "grib2class.browser.min.js failed to load, so nothing here can be decoded. " +
            "This is almost always a dropped network connection partway through loading the page " +
            "(common on a slow or spotty mobile connection) rather than a problem with this browser " +
            "or any particular file - reloading the page usually fixes it.";
        errorBox.hidden = false;
        return;
    }

    // The currently-decoded grid, cached so a window resize or drag can
    // redraw the globe alone without re-fetching/re-decoding.
    var currentGrid = null;
    var currentRatios = null;
    // Decoded min/max in physical units, cached so the colorbar labels
    // and the "Base-Range" panel can convert a ratio back without
    // recomputing it (see computeDisplayRange).
    var currentDisplayRange = null;
    // The ratio the shared Flat/Globe colorbar is currently hovered at
    // (null otherwise), kept around so a window resize can redraw the
    // contour line at the same threshold instead of leaving it stale
    // until the next mousemove.
    var currentContourRatio = null;
    // Same idea, per local panel: last-rendered {ratioMin, ratioMax} plus
    // the hovered bar-fraction, enough to redraw that panel's contour
    // line after a center/radius change or resize.
    var currentLocalFitRange = null;
    var currentLocalWindowRange = null;
    var currentLocalFitContourRatio = null;
    var currentLocalWindowContourRatio = null;

    // Current view orientation, in radians - reset whenever a new domain
    // is decoded, persists across resizes. roll stays fixed at 0 (the
    // drag handler only changes pitch/yaw), keeping the globe's vertical
    // axis pointing straight up on screen; yaw spins around the N-S
    // polar axis.
    var pitch = 0;
    var roll = 0;
    var yaw = 0;

    // The camera values projectToScreen/unprojectFromScreen/
    // drawGlobeGraticule all need, factored out once so its three call
    // sites (hover readout, right-click recenter, graticule) can't drift
    // apart. margin matches renderGridToGlobeCanvas's own, so this circle
    // lines up with the sphere that function painted.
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

    // #plot and #globe are fixed, equally-sized squares via CSS; #globe
    // still needs its backing-store resolution set in JS since that's a
    // canvas property. Set to exactly the frame's CSS size (not a
    // multiple of it) so the browser never scales this canvas itself -
    // any anti-aliasing comes from renderGridToGlobeCanvas's own
    // supersampling instead, since a browser's own downscale isn't
    // guaranteed to stay pixel-exact.
    //
    // Redraws #globeContour alone (hover line, graticule, local-view
    // window marker) without the expensive full-sphere raster
    // (renderGridToGlobeCanvas). Called after every full render, and
    // on its own whenever only the local view changes.
    function redrawGlobeOverlay () {
        if (!currentGrid) return;
        var contourRect = globeContourCanvas.getBoundingClientRect();
        if (contourRect.width <= 0) return;

        var orientation = { pitch: pitch, roll: roll, yaw: yaw };
        drawGlobeContour(globeContourCanvas, currentGrid, orientation,
            currentContourRatio === null ? null : ratioToValue(currentContourRatio));

        // Drawn after drawGlobeContour (which clears the canvas first),
        // onto the same overlay rather than a separate canvas.
        var basis = globeCameraBasis(contourRect.width);
        var ctx = globeContourCanvas.getContext("2d");
        drawGlobeGraticule(ctx, basis, contourRect.width);

        // The local view's window, drawn last so it wins over the
        // graticule; skipped if the local lat/lon inputs aren't valid
        // numbers right now (mid-edit, empty).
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


    // Updates one local panel's colorbar labels from the
    // {ratioMin, ratioMax} renderGridToLocalCanvas actually used (null if
    // the window missed the grid's coverage entirely). Only the labels
    // change here - the gradient itself is drawn once, up above.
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

    // Redraws one local panel's contour line from whatever bar-fraction
    // (0..1, or null if not hovered) its colorbar is at, converting that
    // through this panel's CURRENT {ratioMin, ratioMax} to a physical
    // threshold - recomputed fresh each time since "fit" mode's range
    // can shift on every render.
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

    // The local view's radius bounds, shared by every place that reads
    // localRadiusInput. min=20 keeps a window from zooming in past the
    // grid's own resolution; max=2000 keeps "local" from meaning the
    // same thing as the flat/globe views that already show it all.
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
        // Redrawn every call, unlike localFitColorbar above - the
        // "Base-Range" key isn't grid-independent, its range changes.
        renderColorbar(localWindowColorbar, windowRatioRange.min, windowRatioRange.max);
        localWindowCanvas.width = windowSize;
        localWindowCanvas.height = windowSize;
        var windowRange = renderGridToLocalCanvas(localWindowCanvas, currentGrid, currentRatios, where, "windowed", windowRatioRange);
        updateLocalColorbar(localWindowColorbarMin, localWindowColorbarMid, localWindowColorbarMax, windowRange, unit);
        currentLocalWindowRange = windowRange;
        redrawLocalContour(localWindowContourCanvas, windowRange, currentLocalWindowContourRatio, where);
    }

    // Every local-view change (drag, wheel-zoom, recenter, direct input
    // edit) needs both renderLocal and redrawGlobeOverlay - one shared
    // wrapper instead of pairing them at each of the 6 call sites.
    function renderLocalAndGlobeOverlay () {
        renderLocal();
        redrawGlobeOverlay();
        updateLocalViewUrlParams();
    }

    // Dragging the globe tilts it (pitch) and spins it around the N-S
    // axis (yaw), but never rolls it, so the graticule's vertical axis
    // always stays up on screen. Pointer events cover mouse/touch/pen in
    // one path; #globe's touch-action: none (index.html) stops a
    // touch-drag from also scrolling the page.
    var dragging = false;
    var lastPointerX = 0;
    var lastPointerY = 0;
    var DRAG_SENSITIVITY = 0.002; // radians per CSS pixel dragged
    var MAX_PITCH = Math.PI / 2 - 0.001; // stop just short of edge-on, never flip upside down

    globeCanvas.addEventListener("pointerdown", function (e) {
        // Chrome, unlike Firefox, can treat a mouse-drag starting on a
        // canvas as a native image-drag/text-selection gesture, which
        // swallows the pointermove events this handler needs.
        e.preventDefault();
        dragging = true;
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        globeCanvas.setPointerCapture(e.pointerId);
        // The hover handler skips its own work while dragging, so clear
        // any tooltip left showing rather than let it sit there stale.
        hideHoverTooltip();
    });

    globeCanvas.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        var dx = e.clientX - lastPointerX;
        var dy = e.clientY - lastPointerY;
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;

        // Vertical drag maps to pitch (clamped so the pole can't flip
        // overhead); horizontal drag maps to yaw (unclamped, wraps via
        // sin/cos), sign chosen so content tracks the cursor like
        // spinning a globe by hand.
        pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch + dy * DRAG_SENSITIVITY));
        yaw -= dx * DRAG_SENSITIVITY;
        renderGlobe();
    });

    function endGlobeDrag () {
        dragging = false;
    }
    globeCanvas.addEventListener("pointerup", endGlobeDrag);
    globeCanvas.addEventListener("pointercancel", endGlobeDrag);

    // blocks is the list hoverLines() builds: plain text lines plus, for
    // an ensemble point, the normals/members tables. Built with
    // createElement/textContent throughout, never innerHTML, since
    // nothing here needs to be raw markup.
    // A small rotated-glyph span for a direction value - arrowDeg is the
    // "points where it's headed" angle, applied as a CSS rotation.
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
                            // arrow, then trailing "," (if any).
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
        // Offset past the cursor tip so the tooltip doesn't sit directly
        // under the pointer and flicker; pointer-events:none on it
        // (index.html) is the other half of that.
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

    // Right-click on the flat map recenters the Local view there instead
    // of opening the browser's context menu (same shortcut as the
    // globe's contextmenu handler below).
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
    // Shared by colorbarHoverBlocks and every drawXContour call site, so
    // the number shown and the line drawn always agree.
    function ratioToValue (ratio) {
        return currentDisplayRange.min + ratio * (currentDisplayRange.max - currentDisplayRange.min);
    }

    // Just the variable's name (no level, unlike hoverLines' point
    // tooltip) plus the physical value this ratio converts to.
    function colorbarHoverBlocks (ratio) {
        var blocks = [];
        var variable = describeVariable(currentGrid);
        if (variable) blocks.push({ type: "text", text: variable });
        blocks.push({ type: "text", text: formatValueWithUnit(ratioToValue(ratio), describeUnit(currentGrid)) });
        return blocks;
    }

    // Hovering the main colorbar traces that value onto both the flat
    // view and the globe at once, since they share this one colorbar.
    colorbarCanvas.addEventListener("pointermove", function (e) {
        var rect = colorbarCanvas.getBoundingClientRect();
        var ratio = (e.clientX - rect.left) / rect.width;
        currentContourRatio = Math.max(0, Math.min(1, ratio));

        if (currentGrid && currentDisplayRange) {
            var value = ratioToValue(currentContourRatio);
            drawFlatContour(plotContourCanvas, currentGrid, value);
            // redrawGlobeOverlay, not drawGlobeContour directly: the
            // latter clears the whole overlay first, so this is the one
            // place that redraws the graticule/window marker after it.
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

    // Same idea as the main colorbar's hover pair above, parameterized
    // over which local panel (getRange/setBarRatio). A local colorbar's
    // 0..1 bar-fraction has to be re-expanded through that panel's
    // current {ratioMin, ratioMax} window before it means the same
    // "global" ratio colorbarHoverBlocks/currentDisplayRange expect.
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

    // Right-click on the globe recenters the Local view there, same as
    // the flat view's contextmenu handler - shares its screen-to-lon/lat
    // inversion with the hover handler above, so a point that can't be
    // hovered is simply ignored here too.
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

    // Drag-to-pan state for the local view's two panels, set by
    // startLocalDrag/moveLocalDrag/endLocalDrag further down.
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
    // under the cursor on this rendered picture." Takes lat/lon/radiusKm
    // as plain arguments rather than reading the inputs directly - the
    // drag handlers further down need to solve this against a frozen
    // drag-start center, not today's live input values.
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

    // No declinationDeg passed for a direction field here, unlike the
    // flat/globe views: this view is north-up by construction, so
    // "screen up" already is true north everywhere in it. Shared by
    // both panels, which always show the same place/radius. Skips its
    // own work while a drag is in progress.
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
    // The dragged point, not a fixed pixels-per-degree rate, decides how
    // far the center moves: localScreenToLonLat solves for the anchor
    // point once at pointerdown, then re-solves on every move and shifts
    // the center by the difference, so the grabbed point stays under the
    // cursor - this also absorbs the view's latitude-dependent east/west
    // scale automatically.
    //
    // localDragCenterLat/Lon/RadiusKm freeze the drag's starting center
    // for the whole gesture - re-reading the live inputs mid-drag would
    // double-count every earlier move's own delta.
    function startLocalDrag (canvasEl, e) {
        if (!currentGrid) return;
        var lat = parseFloat(localLatInput.value);
        var lon = parseFloat(localLonInput.value);
        var radiusKm = clampLocalRadiusKm(parseFloat(localRadiusInput.value));
        if (isNaN(lat) || isNaN(lon)) return;

        // Same Chrome image-drag issue as globeCanvas's pointerdown handler.
        e.preventDefault();
        localDragging = true;
        localDragCanvas = canvasEl;
        localDragCenterLat = lat;
        localDragCenterLon = lon;
        localDragRadiusKm = radiusKm;
        localDragAnchorLonLat = localScreenToLonLat(canvasEl, e.clientX, e.clientY, lat, lon, radiusKm);
        canvasEl.setPointerCapture(e.pointerId);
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
    // Shared by both panels, same as dragging: one shared radius, so a
    // wheel event on either one zooms both.
    //
    // Multiplicative (radiusKm *= factor), not additive, so a step feels
    // like the same amount of zoom at any scale - the usual map-zoom
    // convention. factor derives from e.deltaY exponentially so a big
    // flick and a small one scale proportionately, clamped per event so
    // one large delta can't jump the radius too far; the result is
    // clamped again through clampLocalRadiusKm.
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

    // #plot is scaled down (never up) to fit its square frame via CSS -
    // the full extent is always visible, so unlike the globe there's
    // nothing here to drag or pan.

    // Redraws the globe/local panels whenever their frame's size changes
    // (window resize, or any other reflow), not just once at load.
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

    // "input" (not "change") so a spinner click or arrow-key nudge
    // updates live rather than only once the field loses focus.
    localLatInput.addEventListener("input", renderLocalAndGlobeOverlay);
    localLonInput.addEventListener("input", renderLocalAndGlobeOverlay);
    localRadiusInput.addEventListener("input", renderLocalAndGlobeOverlay);

    function showError (message) {
        errorBox.textContent = message;
        errorBox.hidden = !message;
    }

    // values is one entry per ensemble member (null where missing/masked
    // at this point). A single-member domain shows just one value; an
    // ensemble shows computeNormals' 9 representative values as a 3x3
    // table, then every raw member value in a 3-column table below it.
    //
    // isDirection adds a rotated-arrow glyph next to real readings, but
    // never to the 3x3 normals table: computeNormals does plain linear
    // min/max/percentile/average math, which isn't circular-aware (an
    // "average" of 350 and 10 degrees comes out 180, backwards for a
    // direction), so those cells stay numbers-only.
    //
    // Builds the tooltip as a list of "blocks" ({type:"text"} or
    // {type:"table"}) rather than plain text lines, so showHoverTooltip
    // can render the tables as real <table> elements.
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

        // The 9 normals as a 3x3 table: [MidLow, Middle, MidHigh] /
        // [M25, M50, M75] / [Min, Ave, Max]. No arrowDeg - see above.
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

        // Raw per-member values as a 3-column table, filled left-to-right
        // top-to-bottom. Each cell is {text, suffix, arrowDeg} rather
        // than one string, so showHoverTooltip can place the arrow glyph
        // between the number and the trailing comma.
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

    // Shared by both canvases' pointermove handlers: variable/level first
    // (what's being hovered), then lon/lat and member value(s). declinationDeg
    // is optional - only computed for a direction field.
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

            // jpeg2000decoder/ccsdsDecoder are harmless to pass regardless
            // of domain - only used if the file's Section 5 needs them.
            // numMembers comes from countGribMessages rather than always
            // 1, so an ensemble file shows all its members, not just the
            // first.
            var grid = new grib2class({
                numMembers: countGribMessages(data),
                jpeg2000decoder: grib2class.jpeg2000decoder,
                ccsdsDecoder: grib2class.ccsdsDecoder
            });
            grid.parse(data);

            var ratios = computeRatios(grid);
            renderGridToCanvas(canvas, grid, ratios);
            // A stale contour line from the previous domain's colorbar
            // hover wouldn't mean anything here - clear it, and reset
            // currentContourRatio itself so renderGlobe() below doesn't
            // immediately redraw #globeContour at the old value.
            currentContourRatio = null;
            drawFlatContour(plotContourCanvas, currentGrid, null);

            // The gradient itself is grid-independent and already drawn
            // at page load - only the end labels need refreshing per file.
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

            // Globe camera resets to centered/unrotated for each new
            // domain - dragging is per-domain exploration, not a
            // standing setting. The local view's center/radius are NOT
            // reset: they're a place the person picked, so switching
            // samples keeps looking at the same spot.
            pitch = 0;
            roll = 0;
            yaw = 0;
            renderGlobe();
            renderLocal();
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
            // Most likely cause: a PNG-packed file (Template 5.41) - this
            // demo doesn't wire up a pngdecoder, so those throw.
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

    // Shared by #fileInput's "change" and the page-wide drag-and-drop below.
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

    // Deep-linking: lets a URL name a sample directly, e.g.
    // archmoj.github.io/grib2class/HRDPS or ?sample=HRDPS/#HRDPS. The
    // pretty-path form comes in via demo/404.html's redirect (GitHub
    // Pages has no server-side routing); the ?sample=/#hash forms are
    // read directly.
    function normalizeSampleName (s) {
        return s.toLowerCase().replace(/\.grib2$/, "").replace(/[^a-z0-9]/g, "");
    }

    // Matches by either the <option>'s value or its visible label -
    // normalizeSampleName strips punctuation/extension from both sides
    // so "HRDPS", "hrdps.grib2", "Lake-Erie" and "lake erie" all match.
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

    // Must be captured once, here, before updateUrlForSample() below
    // ever rewrites location.pathname - that's the only point it's
    // guaranteed to still end in "index.html". Re-deriving it from
    // location.pathname on every call instead would pile the previous
    // sample name onto the next one after the first rewrite.
    var baseUrlPath = location.pathname.replace(/index\.html$/, "");

    // Same reason: updateUrlForSample() replaces the whole address, so
    // any ?lat=/?lon=/?radiusKm= a deep link arrived with has to be read
    // into this var before that first replaceState, not later.
    var initialUrlParams = new URLSearchParams(location.search);

    // Keeps the address bar in sync with the selected sample so the URL
    // can always be copied/reopened into the same one. Not called for a
    // locally loaded file - there's no URL that could reopen it.
    //
    // Takes the selected <option>'s LABEL (e.g. "Lake Erie"), not its
    // value (e.g. "Lake-Erie.grib2"), since the label carries no file
    // extension to strip. Re-appends ?lat=/?lon=/?radiusKm= right after,
    // since replaceState wipes the whole address first.
    function updateUrlForSample (label) {
        history.replaceState(null, "", baseUrlPath + encodeURIComponent(label.replace(/\s+/g, "-")));
        updateLocalViewUrlParams();
    }

    function selectedSampleLabel () {
        return sampleSelect.options[sampleSelect.selectedIndex].textContent;
    }

    // Mirrors updateUrlForSample for the local view's center/radius, so
    // a copied link reopens looking at the same spot, not just the same
    // sample. Skipped while lat/lon aren't valid numbers yet.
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

    // Applied once at page load, before the initial loadSample() call.
    function applyDeepLinkedSample () {
        var requestedName = initialUrlParams.get("sample") || location.hash.replace(/^#/, "");
        var matchedValue = findSampleOptionValue(requestedName);
        if (!matchedValue) return;
        sampleSelect.value = matchedValue;
        updateUrlForSample(selectedSampleLabel());
    }

    // Restores the local view's center/radius from a shared link. Reads
    // from initialUrlParams, not location.search directly - by now
    // applyDeepLinkedSample() has already rewritten the address and
    // dropped the query string.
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

    // PageUp/PageDown/Home/End jump straight to another option on a
    // focused <select>, which is more surprising than useful here; left
    // to the arrow keys, which step one at a time.
    sampleSelect.addEventListener("keydown", function (event) {
        if (event.key === "PageUp" || event.key === "PageDown" ||
            event.key === "Home" || event.key === "End") {
            event.preventDefault();
        }
    });

    fileInput.addEventListener("change", function () {
        var file = fileInput.files[0];
        if (!file) return;
        loadFile(file);
    });

    // Dropping a file anywhere on the page is a shortcut for the file
    // picker. preventDefault on dragover is required for drop to fire at
    // all (the browser's default is to navigate away to the file);
    // body.drag-over gives a visible drop cue.
    document.addEventListener("dragover", function (e) {
        e.preventDefault();
        document.body.classList.add("drag-over");
    });

    document.addEventListener("dragleave", function (e) {
        // Fires on every child the pointer crosses, not just on leaving
        // the page - only clear the cue once the drag leaves the window
        // (relatedTarget is null there).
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
