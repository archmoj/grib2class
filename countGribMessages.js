"use strict";

// Counts how many consecutive GRIB2 messages at the start of `bytes`
// are further members of the SAME field (ensemble members), as opposed
// to the file simply bundling several different parameters back to
// back (confirmed on this project's own HRDPA/RDPA fixtures: message 1
// is total precipitation, message 2 is an unrelated categorical flag).
// Needed before calling grib2class's own parse() - its `numMembers`
// option has to be told up front how many messages to read, rather than
// discovering it as it goes - so this is a thin, pure pre-pass over the
// raw bytes: walk into each message's own Section 4 (Product
// Definition) far enough to read its parameter category+number (the
// same two bytes grib2class.js's own ParameterNumberByProduct... reads,
// at section-relative offsets 9/10), and keep counting only while
// consecutive messages share the first one's category+number. Stops
// (without counting further) at the first mismatch, truncated file, or
// any section layout it doesn't recognize, rather than guessing.
//
// This is a standalone copy of demo/render.js's own countGribMessages
// (same file this project's demo page uses to pick the right
// numMembers for whatever sample it loads), kept here instead of
// required from there since demo/render.js's own module scope also
// touches `document`/`window` elsewhere and isn't meant to be
// require()'d from Node - see that file's own copy for the full
// reasoning behind this approach (ensemble vs. distinct-fields,
// BigInt's own need for Section 0's 8-byte length). Kept in sync by eye
// with that copy, the same discipline this project's own header
// comments already describe elsewhere for small ported functions like
// this.
function countGribMessages (bytes) {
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
