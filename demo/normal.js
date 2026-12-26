"use strict";

/* exported computeNormals */

// computeNormals used to be defined here directly (see postprocess.js's
// own header comment on it for the full math/reasoning) - promoted into
// postprocess.js alongside sampleFlatValues/sampleGlobeValues (same
// "pure data utility, no DOM reference" shape), with this file now just
// aliasing the one shared implementation, the same pattern render.js
// already uses for every postprocess/ringSamples name it needs. Kept as
// its own tiny script (rather than folded into render.js) so index.html
// doesn't need to change: it only needs window.grib2class defined
// first, which grib2class.browser.min.js already guarantees by loading
// before this file.
var computeNormals = window.grib2class.postprocess.computeNormals;
