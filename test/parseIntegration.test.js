"use strict";

// End-to-end tests of the real public API - new grib2class(options).parse(bytes)
// - against actual GRIB2 byte layouts, as opposed to numericDecodeHelpers.test.js's
// unit tests of the private helpers in isolation. Nothing before this file
// exercised readGrib2Members() itself.
//
// Two fixtures:
//
// 1. simple-packing-ramp-496pts.grib2 (Data Representation Template 5.0):
//    a REAL GRIB2 message, not hand-built. It's the same fixture
//    grib2_solarchvision's own Grib2DecodeTest.java uses (copied over
//    unchanged) - generated with ecCodes against the stock
//    "regular_ll_sfc_grib2" sample (16x31 = 496 points, every grid point
//    set to the ramp "index % 50"), independently verified there against a
//    standalone Python unpacker. See that file's own header comment for
//    the full provenance. This gives grib2class.js a real round-trip
//    check against bytes nothing in this project's own code produced.
//
// 2. png-template41-synthetic-496pts.grib2 (Data Representation Template
//    5.41, PNG): built from fixture 1 above by flipping only Section 5's
//    template-number field to 41 and zeroing its Reference/Binary-scale/
//    Decimal-scale fields (see the comment above its own test below for
//    the exact byte offsets) - everything else (Section 0/1/3/4/6/8, and
//    even Section 7's now-irrelevant byte length) is untouched, so this
//    is still grounded in a real, valid GRIB2 byte layout, not assembled
//    from scratch. Section 7's actual bytes are never examined by the
//    PNG decode path in grib2class.js (that's the whole point of the
//    injected `pngdecoder` option - see README.md's Options table) so
//    they're left as whatever fixture 1 already had there; only the
//    stub pngdecoder's *return value* drives the assertions below.
//    It deliberately does NOT exercise a real PNG decoder, to isolate
//    the wiring itself (Section 7 extraction / options.pngdecoder
//    hand-off / 24-bit RGB-to-value assembly, all this project's own
//    code) from any particular decoder library's own behavior. See
//    fixture 3 below for the real-codec counterpart.
//
// 3. png-template41-real-codec-496pts.grib2: also derived from fixture 1
//    (same Section 5 edit as fixture 2), but with Section 7 replaced by
//    an actual PNG file - encoded for real with `pngjs` (a pure-JS PNG
//    encoder/decoder, test-only devDependency), not hand-built bytes -
//    whose length differs from fixture 1's original Section 7, so
//    Section 7's own length field and Section 0's total-message-length
//    field are recomputed to match exactly, as a real GRIB2 producer's
//    would be. Decoded here with test-support/pngjsDecoder.js, a real
//    `pngdecoder` implementation (not a stub) - so this is a genuine
//    PNG encode -> embed -> decode round trip through this project's
//    own code, closing the gap fixture 2 deliberately leaves open.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var grib2class = require("../grib2class.js");
var pngjsDecoder = require("../test-support/pngjsDecoder.js");

function loadFixture (name) {
    return fs.readFileSync(path.join(__dirname, "resources", name));
}

test(".parse(): simple packing (Template 5.0) decodes a real GRIB2 message correctly", function () {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(loadFixture("simple-packing-ramp-496pts.grib2"));

    assert.equal(g.Nx * g.Ny, 496, "16x31 Lat-Lon grid");
    assert.equal(g.DataValues.length, 1);
    assert.equal(g.DataValues[0].length, 496);

    // Full-grid check (not just a few points): a one-byte Section 7 offset
    // error desyncs the whole bitstream, which a partial check could miss.
    var decoded = g.DataValues[0];
    for (var i = 0; i < decoded.length; i++) {
        assert.equal(decoded[i], i % 50, "mismatch at grid point " + i);
    }
});

test(".parse(): simple packing - values cross the ramp's wrap-around boundary cleanly", function () {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(loadFixture("simple-packing-ramp-496pts.grib2"));

    var decoded = g.DataValues[0];
    assert.equal(decoded[48], 48);
    assert.equal(decoded[49], 49);
    assert.equal(decoded[50], 0); // wraps
    assert.equal(decoded[51], 1);
});

test(".parse(): log: true decodes correctly and doesn't throw (regression - logger.js's cout() used to lose its own `this`)", function () {
    // grib2class.js destructures logger.cout off logger.js's exports
    // (var cout = logger.cout;) and calls it bare (cout(c), not
    // logger.cout(c)) - cout's own body used to read `this.printst(c)`,
    // which is undefined under "use strict" once called that way, and
    // readGrib2Members() hits that path unconditionally (not just when
    // something looks unusual), crashing every real .parse() call made
    // with log: true with "Cannot read properties of undefined (reading
    // 'printst')". Nothing else in this suite ever sets log: true, which
    // is exactly why this was never caught before. console.log is
    // stubbed for the duration (log: true is deliberately verbose - one
    // line per decoded byte/field - and this test cares that parsing
    // completes and decodes correctly, not what gets printed), and
    // restored in finally so a failing assertion can't leave it stubbed
    // for every test file after this one.
    var originalLog = console.log;
    console.log = function () {};
    try {
        var g = new grib2class({ numMembers: 1, log: true });
        g.parse(loadFixture("simple-packing-ramp-496pts.grib2"));

        assert.equal(g.Nx * g.Ny, 496, "16x31 Lat-Lon grid");
        var decoded = g.DataValues[0];
        for (var i = 0; i < decoded.length; i++) {
            assert.equal(decoded[i], i % 50, "mismatch at grid point " + i);
        }
    } finally {
        console.log = originalLog;
    }
});

test(".parse(): PNG packing (Template 5.41) hands Section 7 to options.pngdecoder and assembles its RGB bytes correctly", function () {
    var Npts = 496;
    var rgb = Buffer.alloc(Npts * 3);
    // R, G and B all vary independently (and are never 0 together) so this
    // actually exercises png24BitValue()'s byte weighting, rather than
    // masking a wrong channel order behind an always-0 byte - see the
    // regression test right below this one for why that matters.
    for (var q = 0; q < Npts; q++) {
        rgb[q * 3] = (q * 3 + 7) % 256;        // R (most-significant byte)
        rgb[q * 3 + 1] = (q * 5 + 11) % 256;   // G (middle byte)
        rgb[q * 3 + 2] = (q * 2 + 13) % 256;   // B (least-significant byte)
    }

    var seenImageBytes = null;
    var g = new grib2class({
        numMembers: 1,
        log: false,
        pngdecoder: function (imageBytes) {
            seenImageBytes = imageBytes;
            return rgb;
        }
    });

    g.parse(loadFixture("png-template41-synthetic-496pts.grib2"));

    assert.equal(g.DataRepresentationTemplateNumber, 41);
    assert.ok(seenImageBytes !== null, "options.pngdecoder should have been called");
    assert.equal(g.Nx * g.Ny, Npts);
    assert.equal(g.DataValues[0].length, Npts);

    // ReferenceValue/BinaryScaleFactor/DecimalScaleFactor are all zeroed in
    // this fixture, so the decoded value is exactly the raw 24-bit
    // R*65536+G*256+B sample (R most-significant, per Template 5.41 and
    // png24BitValue()'s own doc comment) - full-grid check, same discipline
    // as the simple-packing test above.
    var decoded = g.DataValues[0];
    for (var i = 0; i < Npts; i++) {
        var r = (i * 3 + 7) % 256;
        var g2 = (i * 5 + 11) % 256;
        var b = (i * 2 + 13) % 256;
        var expected = r * 65536 + g2 * 256 + b;
        assert.equal(decoded[i], expected, "mismatch at grid point " + i);
    }
});

test(".parse(): PNG packing (Template 5.41) - R and B channels are not swapped (regression - png24BitValue() used to pack B as the high byte and R as the low byte)", function () {
    // Isolates exactly the bug fixed in png24BitValue(): a single pixel
    // with distinct, nonzero R and B (G=0) decodes to R*65536+B, not
    // B*65536+R. The two existing PNG tests in this file can't catch this
    // on their own - the stub test above now varies all three channels,
    // but png-template41-real-codec-496pts.grib2's embedded picture (used
    // by the "real round trip" test further down) still bakes in B=0 for
    // every pixel, which collapses the two byte orders onto formulas that
    // merely look different but were never actually compared against a
    // real nonzero-B, nonzero-R pixel until this test.
    var Npts = 496;
    var rgb = Buffer.alloc(Npts * 3);
    rgb[0] = 0x12; // R
    rgb[1] = 0x00; // G
    rgb[2] = 0x34; // B
    for (var q = 1; q < Npts; q++) {
        rgb[q * 3] = 0;
        rgb[q * 3 + 1] = 0;
        rgb[q * 3 + 2] = 0;
    }

    var g = new grib2class({
        numMembers: 1,
        log: false,
        pngdecoder: function () {
            return rgb;
        }
    });
    g.parse(loadFixture("png-template41-synthetic-496pts.grib2"));

    assert.equal(g.DataValues[0][0], 0x120034, "R must be the high byte and B the low byte, not the reverse");
});

test(".parse(): PNG packing (Template 5.41) - real round trip through an actual PNG codec (pngjs), not a stub", function () {
    var Npts = 496;

    var g = new grib2class({ numMembers: 1, log: false, pngdecoder: pngjsDecoder });
    g.parse(loadFixture("png-template41-real-codec-496pts.grib2"));

    assert.equal(g.DataRepresentationTemplateNumber, 41);
    assert.equal(g.Nx * g.Ny, Npts);
    assert.equal(g.DataValues[0].length, Npts);

    // This fixture's embedded picture was baked in with R=i%256,
    // G=floor(i/256)%256, B=0 for every pixel (see imageRender.test.js,
    // which builds the same picture) - so, same as before, it went through
    // a real PNG encode (when the fixture itself was built) and a real PNG
    // decode (right now, via pngjsDecoder), but with B always 0 this round
    // trip alone can't distinguish R*65536+G*256+B from G*256+R: see the
    // regression test above, which uses a genuinely nonzero B, for that.
    var decoded = g.DataValues[0];
    for (var i = 0; i < Npts; i++) {
        var expected = (i % 256) * 65536 + (Math.floor(i / 256) % 256) * 256;
        assert.equal(decoded[i], expected, "mismatch at grid point " + i);
    }
});

test(".parse(): CCSDS recommended lossless compression (Template 5.42) decodes a real ECMWF IFS GRIB2 message correctly", function () {
    // test/grib2_samples/IFS.grib2 is a real, single-message ECMWF IFS
    // GRIB2 file (copied unchanged from grib2_solarchvision's own
    // test/grib2_samples/IFS.grib2 fixture) - 1440x721 points on ECMWF's
    // standard 0.25-degree global regular lat-lon grid, packed with Data
    // Representation Template 5.42 (CCSDS recommended lossless
    // compression), bitsPerValue=9, binaryScaleFactor=-2,
    // decimalScaleFactor=0. Unlike the synthetic PNG fixtures above, this
    // is not derived/hand-edited from another fixture - it's a genuine
    // IFS message, so this is a real round trip through
    // ccsdsDecoder.js's bit-level CCSDS/AEC decode, not just the Section
    // 5/7 wiring in isolation (see ccsdsDecoder.test.js for that, against
    // the official CCSDS 121B2 reference vectors).
    var g = new grib2class({ numMembers: 1, log: false, ccsdsDecoder: grib2class.ccsdsDecoder });
    g.parse(loadFixture(path.join("..", "grib2_samples", "IFS.grib2")));

    assert.equal(g.DataRepresentationTemplateNumber, 42);
    assert.equal(g.Nx, 1440);
    assert.equal(g.Ny, 721);
    assert.equal(g.NumberOfDataPoints, 1038240);
    assert.equal(g.DataValues[0].length, 1038240);

    // A single mis-decoded bit near the start of the bitstream desyncs
    // everything after it (see ccsdsDecoder.js's own development history -
    // the reference-sample/sub-id ordering bug this exact fixture caught
    // produced wild out-of-range raw samples, e.g. -45056/80959, instead
    // of this), so a full-grid bounds + sanity check (not just a handful
    // of points) is the meaningful assertion here.
    var decoded = g.DataValues[0];
    var min = Infinity;
    var max = -Infinity;
    var sum = 0;
    for (var i = 0; i < decoded.length; i++) {
        var v = decoded[i];
        assert.ok(isFinite(v), "value at " + i + " must be finite");
        if (v < min) {
            min = v;
        }
        if (v > max) {
            max = v;
        }
        sum += v;
    }
    // Raw 9-bit samples (0-511) mapped through
    // (raw * 2^-2 + 218.46531677246094) / 10^0 - verified during
    // development to land at exactly min=0/max=402 for this fixture's
    // real payload; checked here with slack since the point is to catch
    // gross bitstream desync (producing wildly wrong/negative/huge
    // values), not to pin the exact reference decode to the last bit.
    assert.ok(min >= 218 && min < 230, "min value " + min + " should be a plausible near-surface temperature in Kelvin, not a desync artifact");
    assert.ok(max > 280 && max < 340, "max value " + max + " should be a plausible near-surface temperature in Kelvin, not a desync artifact");
    var mean = sum / decoded.length;
    assert.ok(mean > 250 && mean < 300, "mean value " + mean + " should be physically plausible");
});

// ECMWF cloud-cover percent fix (2026-12-27): ECMWF (IdentificationOfCentre
// 98) reports Total/Low/Medium/High Cloud Cover (ParameterCategory 6,
// ParameterNumber 1/3/4/5 - info.js's own table says "(%)" for all 4) as a
// 0-1 fraction instead of a true percent, a real-world encoder quirk
// mirroring grib2_solarchvision's own, already-shipped
// SCALE_PERCENT_LAYERS_ECMWF() in App.java - see grib2class.js's own
// comment just above its equivalent fix for the full rationale. These
// tests patch simple-packing-ramp-496pts.grib2 (the same real fixture the
// very first test above uses) rather than building bytes from scratch:
// that fixture's own Section 1 already has IdentificationOfCentre === 98
// (confirmed byte-for-byte below), so only Section 4's ParameterCategory/
// ParameterNumber octets (10/11, at byte offsets 118/119 - Section 4
// starts at byte 109: length(4) + number(1) + NV(2) + PDT-number(2) = 9
// bytes of header before ParameterCategory) need patching to land on a
// cloud-cover parameter; nothing else about the message changes.
function loadPatchedSimplePackingFixture (parameterCategory, parameterNumber) {
    var bytes = Buffer.from(loadFixture("simple-packing-ramp-496pts.grib2"));
    assert.equal(bytes.readUInt16BE(21), 98, "fixture's own IdentificationOfCentre must already be ECMWF (98) for this helper to mean what its name says");
    bytes[118] = parameterCategory;
    bytes[119] = parameterNumber;
    return bytes;
}

test(".parse(): ECMWF Total Cloud Cover (ParameterCategory 6, ParameterNumber 1) is scaled from a 0-1 fraction to a true percent", function () {
    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(loadPatchedSimplePackingFixture(6, 1));

    assert.equal(g.IdentificationOfCentre, 98);
    assert.equal(g.CategoryOfParametersByProductDiscipline, 6);
    assert.equal(g.ParameterNumberByProductDisciplineAndParameterCategory, 1);

    var decoded = g.DataValues[0];
    for (var i = 0; i < decoded.length; i++) {
        assert.equal(decoded[i], (i % 50) * 100, "mismatch at grid point " + i);
    }
});

test(".parse(): ECMWF Low/Medium/High Cloud Cover (ParameterNumber 3/4/5) are scaled the same way as Total Cloud Cover", function () {
    [3, 4, 5].forEach(function (parameterNumber) {
        var g = new grib2class({ numMembers: 1, log: false });
        g.parse(loadPatchedSimplePackingFixture(6, parameterNumber));

        var decoded = g.DataValues[0];
        assert.equal(decoded[0], 0);
        assert.equal(decoded[1], 100);
        assert.equal(decoded[49], 4900);
        assert.equal(decoded[50], 0); // wraps, same as the unscaled fixture's own 0 % 50
    });
});

test(".parse(): a non-cloud ECMWF parameter (ParameterCategory 0, Temperature) is left unscaled", function () {
    var g = new grib2class({ numMembers: 1, log: false });
    // ParameterCategory/Number 0/0 is exactly what the unpatched fixture
    // already has (Temperature) - patching to the same values here keeps
    // this test's intent explicit rather than relying on the fixture's
    // own untouched defaults.
    g.parse(loadPatchedSimplePackingFixture(0, 0));

    assert.equal(g.IdentificationOfCentre, 98);
    var decoded = g.DataValues[0];
    for (var i = 0; i < decoded.length; i++) {
        assert.equal(decoded[i], i % 50, "a non-cloud ECMWF parameter must not be scaled");
    }
});

test(".parse(): a Cloud-category parameter from a non-ECMWF centre is left unscaled", function () {
    var bytes = loadPatchedSimplePackingFixture(6, 1); // Total Cloud Cover
    bytes.writeUInt16BE(7, 21); // IdentificationOfCentre 7 = NCEP, not ECMWF

    var g = new grib2class({ numMembers: 1, log: false });
    g.parse(bytes);

    assert.equal(g.IdentificationOfCentre, 7);
    assert.equal(g.CategoryOfParametersByProductDiscipline, 6);
    var decoded = g.DataValues[0];
    for (var i = 0; i < decoded.length; i++) {
        assert.equal(decoded[i], i % 50, "a non-ECMWF centre's Cloud Cover must not be scaled, even with the same parameter numbers ECMWF uses");
    }
});
