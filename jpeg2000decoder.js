"use strict";

// Ready-to-use `jpeg2000decoder` option, wrapping the vendored
// vendor/jpeg2000/jpx.js (OHIF image-JPEG2000, Apache-2.0 - see
// license.md and README.md). jpx.js expects a browser `window` global;
// this shim makes it load under plain Node.
//
// `typeof window` (not `typeof global.window`) deliberately - `typeof`
// only tolerates an undeclared *identifier*, not a property read on one,
// so checking `global.window` throws ReferenceError: global is not
// defined the moment this file is bundled for a browser target (esbuild/
// webpack/etc. don't polyfill Node's `global` the way Node itself always
// has one). `typeof window` is the one form that's actually safe
// everywhere: undefined in Node (so the shim below still runs there,
// unchanged), already defined and truthy in every real browser (so this
// whole block is a no-op there, which is correct - jpx.js's own
// `vendor/jpeg2000/jpx.js` reads `window` directly and finds the real one).
if (typeof window === "undefined") {
    global.window = global;
}

var JpxImage = require("./vendor/jpeg2000/jpx.js");

module.exports = function jpeg2000decoder (imageBytes) {
    var jpeg2000 = new JpxImage();
    jpeg2000.parse(imageBytes);
    return jpeg2000.tiles[0].items;
};
