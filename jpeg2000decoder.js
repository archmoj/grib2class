"use strict";

// Ready-to-use `jpeg2000decoder` option, wrapping the vendored
// vendor/jpeg2000/jpx.js (OHIF image-JPEG2000, Apache-2.0 - see
// license.md and README.md). jpx.js expects a browser `window` global;
// this shim makes it load under plain Node.
if (typeof global.window === "undefined") {
    global.window = global;
}

var JpxImage = require("./vendor/jpeg2000/jpx.js");

module.exports = function jpeg2000decoder (imageBytes) {
    var jpeg2000 = new JpxImage();
    jpeg2000.parse(imageBytes);
    return jpeg2000.tiles[0].items;
};
