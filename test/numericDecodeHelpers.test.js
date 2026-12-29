"use strict";

// Tests for grib2class.js's own byte/bit-level decode helpers
// (uNumX2/sNumX2/uNumX4/sNumX4/uNumX8/uNumXI/sNumXI/getNthBit/hex/
// binary/integerToBinaryString/IntToBinary32/IEEE32) - the same helper
// set, same names, as grib2_solarchvision's Grib2NumericCodec.java this
// file was ported from (see grib2class.js's own header comment). Before
// this file, none of them had a direct test: they're plain top-level
// `function`s in grib2class.js, private to that module's closure, only
// reachable indirectly through a full `new grib2class(...).parse(bytes)`
// of a real GRIB2 message - a regression in any one of them would surface
// only as "the decoded grid came out wrong" rather than pointing at the
// actual broken function.
//
// grib2class.js now exports these under `.testHelpers` (a plain object
// of function references attached to the already-exported constructor
// function - see grib2class.js's own comment on that export) specifically
// so they can be required and called directly here, without changing the
// existing `new grib2class(options)` / `.parse(bytes)` public API at all.
//
// Every expected value below was computed by actually running the real
// function first (not hand-derived from the source alone) and read off
// that output, same discipline as grib2_solarchvision's own test suite.
//
// Written in the same ES5 style as the rest of this repo (var, plain
// function expressions, double quotes, 4-space indent) to match
// .eslintrc's own `parserOptions.ecmaVersion: 5` - not because node:test
// needs it, but because this project's existing source does.

var test = require("node:test");
var assert = require("node:assert/strict");

var h = require("../grib2class.js").testHelpers;

test("uNumX2: big-endian unsigned 2-byte assembly", function () {
    assert.equal(h.uNumX2(1, 0), 256);
    assert.equal(h.uNumX2(0, 255), 255);
    assert.equal(h.uNumX2(255, 255), 65535); // unsigned max for 2 bytes
});

test("sNumX2: top bit of the high byte is a sign flag, not two's complement", function () {
    assert.equal(h.sNumX2(0, 5), 5);
    assert.equal(h.sNumX2(128, 5), -5); // sign bit set, magnitude 5
    assert.equal(h.sNumX2(129, 0), -256); // sign bit set, magnitude 256
});

test("uNumX4: big-endian unsigned 4-byte assembly, including the >>> 0 reinterpretation", function () {
    assert.equal(h.uNumX4(0, 0, 1, 0), 256);
    // m4=255 makes "m4 << 24" overflow into the int32 sign bit in plain
    // JS arithmetic - the >>> 0 at the end is what reinterprets the full
    // bit pattern back as unsigned (see the function's own comment).
    // Without it this would come out negative instead of 4294967295.
    assert.equal(h.uNumX4(255, 255, 255, 255), 4294967295);
});

test("sNumX4: same sign-flag convention as sNumX2, one byte wider", function () {
    assert.equal(h.sNumX4(0, 0, 0, 5), 5);
    assert.equal(h.sNumX4(128, 0, 0, 5), -5);
    assert.equal(h.sNumX4(129, 0, 0, 0), -16777216);
});

test("uNumX8: realistic (small) GRIB2 message lengths decode correctly", function () {
    assert.equal(h.uNumX8(0, 0, 0, 0, 0, 0, 0, 10), 10);
    assert.equal(h.uNumX8(0, 0, 0, 0, 0, 0, 1, 0), 256);
});

test("uNumX8: a message length needing the high-order bytes beyond 32 bits", function () {
    // This is exactly the case the function's own comment documents as
    // previously broken in a naive port: JS's << always operates on (and
    // masks its shift count to) a 32-bit int, so a plain left-shift of
    // the high bytes would silently collide with the low 32 bits instead
    // of extending past them. The fix (BigInt assembly, converted back
    // to a plain Number at the end) is what this pins down: m5's bit
    // must land at 2^32, not get masked back down into the low 32 bits.
    assert.equal(h.uNumX8(0, 0, 0, 1, 0, 0, 0, 0), 4294967296);
});

test("png24BitValue: assembles R,G,B (in that byte order) into one big-endian 24-bit sample", function () {
    // Template 5.41 (PNG) packs each sample as 3 bytes R,G,B, where R is
    // the most-significant byte, G the middle byte, B the least-significant
    // byte (regression - this used to assert the reverse, B high/R low,
    // copied from a misreading of grib2_solarchvision's Java GRIB2CLASS:
    // that code's own byte order only looks the same because Java's
    // BufferedImage/TYPE_3BYTE_BGR raster stores each pixel as B,G,R in
    // memory, not because Template 5.41 itself is little-endian).
    assert.equal(h.png24BitValue([0x01, 0x02, 0x03], 0), 0x010203);
    assert.equal(h.png24BitValue([0, 0, 0], 0), 0);
    assert.equal(h.png24BitValue([0xFF, 0xFF, 0xFF], 0), 0xFFFFFF);
    // a second pixel at pos=3, to confirm the pos offset is honored
    assert.equal(h.png24BitValue([0, 0, 0, 0x10, 0x20, 0x30], 3), 0x102030);
});

test("uNumXI: MSB-first bit array, read as a plain binary number", function () {
    assert.equal(h.uNumXI([1, 0, 1]), 5);
    assert.equal(h.uNumXI([1, 1, 1, 1]), 15);
    assert.equal(h.uNumXI([0, 0, 0, 0]), 0);
});

test("uNumXI: a bit array wide enough to need BigInt assembly (40 bits)", function () {
    // Same 32-bit-shift trap uNumX8's own test above pins down, except
    // this is the general-purpose bit-array assembler Section 5's own
    // complex-packing path calls for an arbitrary width (packed values,
    // group widths/lengths/references, and the spatial-differencing
    // first-values/overall-minimum fields) - none of this repo's own
    // bundled samples currently need a field this wide (the widest seen
    // is REFS-CONUS at 22 bits), but nothing in the GRIB2 format caps it
    // there, and the old `<<`-based assembly would have silently wrapped
    // a width like this back into the low 32 bits instead of extending
    // past them, the same way a naive uNumX8 once did.
    var bits = new Array(40).fill(1);
    assert.equal(h.uNumXI(bits), 1099511627775); // 2^40 - 1
});

test("sNumXI: first bit is a sign flag, not part of the two's-complement magnitude", function () {
    assert.equal(h.sNumXI([0, 1, 0, 1]), 5);
    assert.equal(h.sNumXI([1, 1, 0, 1]), -5); // same remaining bits, sign bit set
});

test("sNumXI: the same wide-field (40-bit) case, sign bit included", function () {
    var bits = new Array(40).fill(1);
    assert.equal(h.sNumXI(bits), -549755813887); // sign bit set, 39 one-bits of magnitude (2^39 - 1)
    bits[0] = 0;
    assert.equal(h.sNumXI(bits), 549755813887); // same magnitude, sign bit clear
});

test("getNthBit: posBit counts from the MSB (bit 0 = leftmost)", function () {
    assert.equal(h.getNthBit(128, 0), 1); // MSB of 0b10000000
    assert.equal(h.getNthBit(128, 7), 0); // LSB of 0b10000000
    assert.equal(h.getNthBit(1, 7), 1); // LSB of 0b00000001
    assert.equal(h.getNthBit(16, 3), 1); // bit 3 of 0b00010000
});

test("hex: uppercase, zero-padded 2-digit hex of a single byte", function () {
    assert.equal(h.hex(255), "FF");
    assert.equal(h.hex(16), "10");
    assert.equal(h.hex(0), "00");
});

test("binary: zero-padded binary string of a fixed width", function () {
    assert.equal(h.binary(5, 8), "00000101");
    assert.equal(h.binary(255, 8), "11111111");
});

test("integerToBinaryString: plain non-negative binary conversion", function () {
    assert.equal(h.integerToBinaryString(5), "101");
    assert.equal(h.integerToBinaryString(0), "0");
});

test("IntToBinary32: pads a realistic (non-negative) value to full 32-bit width", function () {
    // Every real call site in grib2class.js feeds this the result of
    // uNumX4(...), which is always non-negative (it ends in ">>> 0" -
    // see uNumX4's own test above) - this is the only input shape that's
    // actually reachable in production.
    assert.equal(h.IntToBinary32(5), "00000000000000000000000000000101");
});

test("IntToBinary32: KNOWN QUIRK, negative input - not a live bug, never reached in production", function () {
    // integerToBinaryString(-1) returns "-1" (JS's Number.toString(2)
    // prepends a sign character; it does not produce Java-style 32-bit
    // two's-complement output the way Integer.toBinaryString(-1) would).
    // IntToBinary32's padding loop then computes "32 - len" against that
    // 2-character "-1" string and left-pads it with zeros, producing a
    // 34-character garbled result - not 32 one-bits, and not valid
    // binary at all.
    //
    // This was flagged, not silently changed, because every actual call
    // site of IntToBinary32 in grib2class.js (grep-confirmed: all three)
    // only ever feeds it uNumX4(...)'s result, which is unconditionally
    // non-negative - so this path is unreachable today. Pinning the
    // current (odd) behavior here rather than "fixing" it, since this
    // function is also exported for outside use via .testHelpers now,
    // and changing undocumented behavior without being asked to is a
    // production change, not a test.
    assert.equal(h.IntToBinary32(-1), "000000000000000000000000000000-1");
});

test("IEEE32: zero and the sign bit on an all-zero mantissa/exponent", function () {
    assert.equal(h.IEEE32(new Array(33).join("0")), 0); // +0
    assert.equal(Object.is(h.IEEE32("1" + new Array(32).join("0")), -0), true); // -0
});

test("sinDeg/cosDeg: exact values at the angles IEEE754 gets exactly right", function () {
    // Math.sin(90° in radians) and Math.cos(0) both land on exact
    // IEEE754 values - no tolerance needed for these two specific angles.
    assert.equal(h.sinDeg(90), 1);
    assert.equal(h.cosDeg(0), 1);
});
