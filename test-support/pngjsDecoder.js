"use strict";

// A real `pngdecoder` option (see README.md's Options table) built on
// [`pngjs`](https://www.npmjs.com/package/pngjs) (pure JavaScript, MIT,
// a test-only devDependency - never a dependency of grib2class.js
// itself). pngjs always decodes to RGBA (4 bytes/pixel, alpha filled to
// 255 for a source PNG with no alpha channel), regardless of the
// source PNG's own color type; grib2class.js's PNG decode path (Template
// 5.41) expects a flat R,G,B byte array, 3 bytes per grid point, same
// layout grib2_solarchvision's Java port reads off a decoded
// BufferedImage's raster - so this just drops the alpha byte.
module.exports = function pngjsDecoder (imageBytes) {
    var PNG = require("pngjs").PNG;
    var decoded = PNG.sync.read(Buffer.from(imageBytes));
    var out = new Uint8Array(decoded.width * decoded.height * 3);
    for (var q = 0; q < decoded.width * decoded.height; q++) {
        out[q * 3] = decoded.data[q * 4];
        out[q * 3 + 1] = decoded.data[q * 4 + 1];
        out[q * 3 + 2] = decoded.data[q * 4 + 2];
    }
    return out;
};
