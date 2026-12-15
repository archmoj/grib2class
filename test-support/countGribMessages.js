"use strict";

// GRIB2 messages are simply concatenated back-to-back in a file, with no
// index or wrapper around them - one message per ensemble member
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
// own real HRDPA/RDPA fixtures: message 1 is total precipitation,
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
// recognize, rather than guessing.
//
// Same implementation as demo/render.js's own countGribMessages (kept
// as a separate copy there since that file ships to a browser with no
// module system to require() this from) - used here so the image-
// render tests exercise real multi-member ensemble decoding (GEPS,
// REPS) the same way the demo does, rather than every domain silently
// getting numMembers: 1 regardless of how many members its file
// actually has, and without mis-averaging HRDPA/RDPA's two unrelated
// bundled parameters together.
//
// BigInt is needed to read Section 0's 8-byte length field without
// overflow, the same way and for the same reason as grib2class.js's own
// uNumX8 (an 8-byte integer overflows a plain 32-bit `<<`) - every real
// message size here is trivially far below Number.MAX_SAFE_INTEGER, so
// the Number() conversion is always exact.
module.exports = function countGribMessages (bytes) {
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
};
