"use strict";

// Unit tests of ccsdsDecoder.js in isolation (bitstream-level correctness),
// as opposed to parseIntegration.test.js's end-to-end test through the real
// public API (new grib2class(options).parse(bytes)) against the real
// ECMWF IFS.grib2 fixture.
//
// Fixtures: a compact, structurally diverse subset of the official CCSDS
// 121B2 reference test vector corpus bundled with libaec
// (https://github.com/MathisRosenhauer/libaec,
// data/121B2TestData/{AllOptions,LowEntropyOptions,ExtendedParameters}) -
// the same corpus CCSDS itself publishes to validate any implementation of
// the 121.0-B-2/B-3 standard against. Only a handful of the full ~120-file
// corpus is bundled here (the full corpus was used during development to
// validate ccsdsDecoder.js bit-exact against all 56 compressed/uncompressed
// pairs; see this repo's own history/PR description for that), chosen to
// exercise every structurally distinct code path at least once:
//
// - test_p256n01{-basic,-restricted}.rz / test_p256n01.dat: smallest
//   possible bit depth (1 bit/sample), both with and without the
//   RESTRICTED flag (which changes idLen's computation for bitsPerSample
//   <= 4 - see ccsdsDecoder.js's own header comment).
// - test_p256n09.rz / test_p256n09.dat: bitsPerSample=9, matching the real
//   ECMWF IFS.grib2 fixture's own bit depth (see parseIntegration.test.js).
// - test_p512n17.rz / test_p512n17.dat: bitsPerSample=17, the first value
//   where idLen jumps from 4 to 5 bits (aec_decode_init's own
//   bitsPerSample>16 threshold).
// - Lowset2_8bit.n01-basic.rz, Lowset2_8bit.n05.rz / Lowset2_8bit.dat:
//   data patterns specifically designed to trigger the low-entropy code
//   option (id===0, both its second-extension and zero-block-run-length
//   sub-branches) - the branch containing the subtle reference-sample/
//   sub-id ordering bug this decoder's development caught and fixed (see
//   ccsdsDecoder.js's own comment on that branch).
// - sar32bit.j16.r256.rz / sar32bit.dat: bitsPerSample=32 (exercises the
//   >2^53-safe bit-accumulation path - see BitReader.readBits()'s own
//   comment) with the PAD_RSI flag set (byte-aligns at the end of every
//   RSI), block size 16, RSI 256.
//
// All .rz files are compressed CCSDS/AEC bitstreams; all .dat files are
// the plain decoded reference output, little-endian multi-byte samples
// (confirmed against libaec's own graec/sampledata.sh default invocation,
// which doesn't pass the -m flag that would select big-endian/MSB-first
// byte output - a mistake this decoder's own test harness made and fixed
// during development, see PR history).

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var ccsdsDecoder = require("../ccsdsDecoder.js");

var FLAG_PREPROCESS = 8;
var FLAG_RESTRICTED = 16;
var FLAG_PAD_RSI = 32;

function fixture (name) {
    return path.join(__dirname, "ccsds_vectors", name);
}

function loadDat (name, bitsPerSample) {
    var buf = fs.readFileSync(fixture(name));
    var bytesPerSample = bitsPerSample > 16 ? 4 : (bitsPerSample > 8 ? 2 : 1);
    var n = Math.floor(buf.length / bytesPerSample);
    var out = new Array(n);
    var i, b, v;
    for (i = 0; i < n; i++) {
        v = 0;
        for (b = bytesPerSample - 1; b >= 0; b--) {
            v = v * 256 + buf[i * bytesPerSample + b];
        }
        out[i] = v;
    }
    return out;
}

function assertDecodesTo (label, rzName, datName, bitsPerSample, blockSize, rsi, flags) {
    var payload = fs.readFileSync(fixture(rzName));
    var expected = loadDat(datName, bitsPerSample);
    var got = ccsdsDecoder(payload, {
        numberOfDataPoints: expected.length,
        bitsPerSample: bitsPerSample,
        blockSize: blockSize,
        rsi: rsi,
        flags: flags
    });

    assert.equal(got.length, expected.length, label + ": sample count");
    for (var i = 0; i < expected.length; i++) {
        assert.equal(got[i], expected[i], label + ": mismatch at sample " + i);
    }
}

test("ccsdsDecoder(): 1 bit/sample, basic code options (official CCSDS 121B2 vector)", function () {
    assertDecodesTo("p256n01-basic", "test_p256n01-basic.rz", "test_p256n01.dat", 1, 16, 16, FLAG_PREPROCESS);
});

test("ccsdsDecoder(): 1 bit/sample, RESTRICTED code options (official CCSDS 121B2 vector)", function () {
    assertDecodesTo("p256n01-restricted", "test_p256n01-restricted.rz", "test_p256n01.dat", 1, 16, 16, FLAG_PREPROCESS | FLAG_RESTRICTED);
});

test("ccsdsDecoder(): 9 bits/sample, same bit depth as the real ECMWF IFS.grib2 fixture (official CCSDS 121B2 vector)", function () {
    assertDecodesTo("p256n09", "test_p256n09.rz", "test_p256n09.dat", 9, 16, 16, FLAG_PREPROCESS);
});

test("ccsdsDecoder(): 17 bits/sample, idLen's 4-to-5-bit threshold (official CCSDS 121B2 vector)", function () {
    assertDecodesTo("p512n17", "test_p512n17.rz", "test_p512n17.dat", 17, 16, 32, FLAG_PREPROCESS);
});

test("ccsdsDecoder(): low-entropy code option, basic (official CCSDS 121B2 LowEntropyOptions vector)", function () {
    assertDecodesTo("Lowset2-n01-basic", "Lowset2_8bit.n01-basic.rz", "Lowset2_8bit.dat", 1, 16, 64, FLAG_PREPROCESS);
});

test("ccsdsDecoder(): low-entropy code option, 5 bits/sample (official CCSDS 121B2 LowEntropyOptions vector) - regression: reference sample must be read AFTER the low-entropy sub-id bit, not before", function () {
    // This is exactly the bug real-world ECMWF IFS data caught (see
    // ccsdsDecoder.js's own comment on the id===0 branch, and
    // parseIntegration.test.js's IFS.grib2 test below) - libaec's
    // m_low_entropy_ref() reads the 1-bit sub-id BEFORE the reference
    // sample, not after. None of the official vectors happen to combine
    // "low-entropy option as a RSI's first (reference-bearing) block",
    // so this alone wouldn't have caught the bug either - it's kept here
    // as a basic low-entropy-path regression, with the real ordering bug
    // covered end-to-end by the real IFS.grib2 fixture instead.
    assertDecodesTo("Lowset2-n05", "Lowset2_8bit.n05.rz", "Lowset2_8bit.dat", 5, 16, 64, FLAG_PREPROCESS);
});

test("ccsdsDecoder(): 32 bits/sample with PAD_RSI (official CCSDS 121B2 ExtendedParameters vector)", function () {
    assertDecodesTo("sar32bit-j16-r256", "sar32bit.j16.r256.rz", "sar32bit.dat", 32, 16, 256, FLAG_PREPROCESS | FLAG_PAD_RSI);
});

test("ccsdsDecoder(): throws rather than silently zero-padding on a truncated/corrupt bitstream", function () {
    var payload = fs.readFileSync(fixture("test_p256n09.rz"));
    var truncated = payload.slice(0, payload.length - 10);
    assert.throws(function () {
        ccsdsDecoder(truncated, { numberOfDataPoints: 256, bitsPerSample: 9, blockSize: 16, rsi: 16, flags: FLAG_PREPROCESS });
    }, /unexpected end of CCSDS\/AEC input/);
});

test("ccsdsDecoder.SCOPE documents this as a GRIB2 Template 5.42 decoder, not a general-purpose CCSDS/AEC implementation", function () {
    assert.equal(typeof ccsdsDecoder.SCOPE, "string");
    assert.match(ccsdsDecoder.SCOPE, /Template 5\.42/);
    assert.match(ccsdsDecoder.SCOPE, /not a general-purpose/i);
});

test("ccsdsDecoder.SUPPORTED_FLAGS documents exactly which of GRIB2 octet 22's 6 bits this decoder actually reads", function () {
    var flags = ccsdsDecoder.SUPPORTED_FLAGS;
    var expectedBits = { signed: 1, threeByte: 2, msbFirst: 4, preprocess: 8, restricted: 16, padRsi: 32 };
    var expectedSupported = { signed: true, threeByte: false, msbFirst: false, preprocess: true, restricted: true, padRsi: true };

    Object.keys(expectedBits).forEach(function (name) {
        assert.ok(flags[name], "SUPPORTED_FLAGS must have an entry for " + name);
        assert.equal(flags[name].bit, expectedBits[name], name + ": wrong bit value");
        assert.equal(flags[name].supported, expectedSupported[name], name + ": wrong supported flag");
        assert.equal(typeof flags[name].note, "string", name + ": must document why");
    });

    // Every bit GRIB2's own 1-byte compression-options-mask octet can
    // carry (0-5) is accounted for exactly once - this would catch a
    // typo'd bit value (e.g. two entries both claiming bit 8) just as
    // much as a missing one.
    var seenBits = Object.keys(flags).map(function (name) {
        return flags[name].bit;
    }).sort(function (a, b) {
        return a - b;
    });
    assert.deepEqual(seenBits, [1, 2, 4, 8, 16, 32]);
});
