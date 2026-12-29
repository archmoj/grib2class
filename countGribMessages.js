"use strict";

// Counts how many consecutive GRIB2 messages at the start of `bytes`
// are further members of the SAME field (ensemble members), as opposed
// to the file bundling several different parameters back to back.
// grib2class's own parse() needs numMembers up front, so this walks
// into each message's Section 4 to read its parameter category+number
// and keeps counting only while consecutive messages match the first.
// Stops at the first mismatch, truncated file, or unrecognized layout.
//
// The canonical implementation - exposed off the main module as
// grib2class.countGribMessages (see grib2class.js's own lazy getter),
// the same way ringSamples/postprocess/describe/windDerive are. demo/
// render.js reads it from there rather than defining its own copy.
function countGribMessages (bytes) {
    // Same big-endian-uint32 bit math as grib2class.js's own uNumX4,
    // just offset-indexed into a raw buffer here instead of four
    // already-split bytes - kept private and separate rather than
    // reaching into grib2class.js's test-only uNumX4 export, which
    // would also create a require() cycle (grib2class.js requires this
    // file, not the other way around).
    function readUint32 (offset) {
        return (
      (bytes[offset] * 0x1000000) +
      (bytes[offset + 1] << 16) +
      (bytes[offset + 2] << 8) +
      bytes[offset + 3]
        );
    }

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

module.exports = countGribMessages;
