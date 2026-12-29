"use strict";

// Ready-to-use `jpeg2000decoder` option, wrapping the vendored
// vendor/jpeg2000/jpx.js (OHIF image-JPEG2000, Apache-2.0). jpx.js
// expects a browser `window` global; this shim makes it load under
// plain Node.
//
// `typeof window`, not `typeof global.window`: a property read on an
// undeclared identifier throws, so checking global.window would crash
// the moment this is bundled for a browser target (bundlers don't
// polyfill Node's `global`). `typeof window` is safe everywhere -
// undefined in Node, already truthy in a real browser (a no-op there).
if (typeof window === "undefined") {
    global.window = global;
}

var JpxImage = require("./vendor/jpeg2000/jpx.js");

module.exports = function jpeg2000decoder (imageBytes) {
    var jpeg2000 = new JpxImage();
    jpeg2000.parse(imageBytes);
    return jpeg2000.tiles[0].items;
};
