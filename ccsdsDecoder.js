"use strict";

// Ready-to-use `ccsdsDecoder` option for Data Representation Template
// 5.42 ("Grid point data - CCSDS recommended lossless compression"),
// the packing ECMWF's IFS (and AIFS) open-data GRIB2 files use - see
// https://codes.ecmwf.int/grib/format/grib2/templates/5/42. No pure-JS
// CCSDS/AEC implementation existed to vendor, so this is an
// from-scratch port, cross-checked against two independent reference
// implementations while being written (never copied from either):
// libaec (the C reference impl, github.com/MathisRosenhauer/libaec,
// src/decode.c - the primary structural reference) and shyrmapp/aec (a
// pure-Go port, confirming the standard is independently portable).
//
// What "CCSDS" means here: NOT JPEG2000/PNG-style image compression.
// GRIB2 template 5.42 runs the scaled, reference-subtracted grid
// through CCSDS 121.0-B-3, an adaptive Golomb-Rice entropy coder with
// an optional predictive preprocessor - a compact, well-specified
// bitstream algorithm, not remotely JPEG2000-scale.
//
// GRIB2 Section 5 octet 22 ("CCSDS compression options mask") is a
// direct, same-bit-position passthrough of libaec's own AEC_DATA_*
// flags: bit 0 = signed samples, bit 1 = 3-byte sample storage, bit 2 =
// MSB-first sample storage, bit 3 = predictive preprocessor enabled,
// bit 4 = restricted code-option set, bit 5 = pad each reference-sample-
// interval to a byte boundary. Only bits 0, 3, 4 and 5 affect anything
// decoded here - see FLAG_* below.
var FLAG_SIGNED = 1; // AEC_DATA_SIGNED
// Bits 1/2 are libaec flags that only control how *decoded* samples get
// serialized back into a packed byte buffer for the C API's own output
// (container width / byte order) - they say nothing about how the
// bitstream itself is read. This decoder returns plain JS numbers, one
// per sample, with no byte-serialization step, so both are read from
// the flags octet but never tested in the decode loop below.
var FLAG_3BYTE = 2; // AEC_DATA_3BYTE
var FLAG_MSB = 4; // AEC_DATA_MSB
var FLAG_PREPROCESS = 8; // AEC_DATA_PREPROCESS
var FLAG_RESTRICTED = 16; // AEC_RESTRICTED
var FLAG_PAD_RSI = 32; // AEC_PAD_RSI

// Second-extension option lookup table (CCSDS 121.0-B-3's low-entropy
// "second extension" codes jointly encode PAIRS of samples as a single
// triangular-number-indexed unary code). Ported from libaec's
// create_se_table(): table[2k] holds the row index i and table[2k+1]
// holds that row's starting cumulative index, for (i, j) pairs with
// 0 <= j <= i <= 12. Built once at module load - fixed, file-independent.
var SE_TABLE_SIZE = 90;
var SE_TABLE = buildSecondExtensionTable(SE_TABLE_SIZE);

function buildSecondExtensionTable (size) {
    var table = new Int32Array(2 * (size + 1));
    var k = 0;
    for (var i = 0; i < 13; i++) {
        var rowStart = k;
        for (var j = 0; j <= i; j++) {
            table[2 * k] = i;
            table[2 * k + 1] = rowStart;
            k++;
        }
    }
    return table;
}

// MSB-first bit reader over the Section 7 payload bytes. GRIB2/CCSDS
// streams are read bit-by-bit from the most significant bit of each
// octet down, same as libaec's direct_get()/direct_get_fs(). libaec
// keeps a 64-bit accumulator purely for streaming-speed reasons; this
// decoder always has the whole payload in memory, so a plain
// bit-at-a-time cursor is simplest and fast enough at GRIB2's sample
// counts (single-digit millions).
function BitReader (bytes) {
    this.bytes = bytes;
    this.byteLength = bytes.length;
    this.bytePos = 0;
    this.bitPos = 0; // next bit to read within bytes[bytePos], 0 = MSB (bit 7)
}

BitReader.prototype.readBit = function () {
    if (this.bytePos >= this.byteLength) {
        throw new Error("ccsdsDecoder: unexpected end of CCSDS/AEC input");
    }
    var bit = (this.bytes[this.bytePos] >> (7 - this.bitPos)) & 1;
    this.bitPos++;
    if (this.bitPos === 8) {
        this.bitPos = 0;
        this.bytePos++;
    }
    return bit;
};

// Reads an n-bit unsigned integer, MSB first. n is always <= 32 here
// (bits-per-sample or a Rice parameter k, both well within that bound),
// so plain `value * 2 + bit` (rather than `(value << 1) | bit`) is used
// to build it up - exact for doubles up to 2^53, and sidesteps 32-bit
// bitwise-operator wraparound for the rare bits-per-sample === 32 case.
BitReader.prototype.readBits = function (n) {
    var value = 0;
    for (var i = 0; i < n; i++) {
        value = value * 2 + this.readBit();
    }
    return value;
};

// Reads a CCSDS "fundamental sequence": counts zero bits until (and
// consuming) the terminating one bit. This is the unary prefix of every
// Golomb-Rice code and the run-length code used by the zero-block and
// second-extension options. Guards against runaway loops on truncated
// or corrupt input by way of readBit() itself throwing once the input
// is exhausted, rather than silently padding with zeros forever.
BitReader.prototype.readUnary = function () {
    var count = 0;
    while (this.readBit() === 0) {
        count++;
    }
    return count;
};

// AEC_PAD_RSI: discards any partial byte so the next reference sample
// interval starts on a byte boundary. ECMWF's own files haven't been
// seen needing it, but the CCSDS 121B2 reference vectors (sar32bit.*)
// exercise it, so it's supported here rather than assumed away.
BitReader.prototype.alignToByte = function () {
    if (this.bitPos !== 0) {
        this.bitPos = 0;
        this.bytePos++;
    }
};

// Decodes a Data Representation Template 5.42 (CCSDS/AEC) Section 7
// payload into `params.numberOfDataPoints` raw integer samples - the
// same "packed but not yet reference/scale-reconstructed" values
// grib2class.js gets back from options.jpeg2000decoder() for Template
// 5.40, before the shared `(X * 2^E + R) / 10^D` step. Unlike
// jpeg2000decoder/pngdecoder, this needs a second argument: a bare
// CCSDS/AEC bitstream carries no width/height/bit-depth of its own, so
// the caller must pass GRIB2 Section 5's octets through.
//
// params:
//   numberOfDataPoints - Section 5 octets 6-9 (same count used for every
//                        other template)
//   bitsPerSample      - Section 5 octet 20 ("number of bits used for
//                        each packed value")
//   blockSize          - Section 5 (template 5.42) octet 23
//   rsi                - Section 5 (template 5.42) octets 24-25,
//                        reference sample interval in blocks
//   flags              - Section 5 (template 5.42) octet 22, passed
//                        through unchanged (see FLAG_* above)
module.exports = function ccsdsDecoder (payloadBytes, params) {
    var numberOfDataPoints = params.numberOfDataPoints;
    var bitsPerSample = params.bitsPerSample;
    var blockSize = params.blockSize;
    var rsiBlocks = params.rsi;
    var flags = params.flags || 0;

    if (bitsPerSample <= 0 || bitsPerSample > 32) {
        throw new Error("ccsdsDecoder: bitsPerSample must be 1-32, got " + bitsPerSample);
    }
    if (!(blockSize > 0) || !(rsiBlocks > 0)) {
        throw new Error("ccsdsDecoder: blockSize and rsi must both be positive");
    }

    var signed = (flags & FLAG_SIGNED) !== 0;
    var preprocess = (flags & FLAG_PREPROCESS) !== 0;
    var restricted = (flags & FLAG_RESTRICTED) !== 0;
    var padRsi = (flags & FLAG_PAD_RSI) !== 0;

    // Code-option identifier length, mirrors libaec's aec_decode_init().
    // id 0 selects the "low entropy" family (further split below into
    // the zero-block run-length and second-extension options); the
    // maximum id selects the uncompressed/literal option; everything in
    // between selects split-sample (Golomb-Rice) with k = id - 1.
    var idLen;
    if (bitsPerSample > 16) {
        idLen = 5;
    } else if (bitsPerSample > 8) {
        idLen = 4;
    } else if (restricted) {
        if (bitsPerSample <= 2) {
            idLen = 1;
        } else if (bitsPerSample <= 4) {
            idLen = 2;
        } else {
            throw new Error("ccsdsDecoder: the restricted code-option set needs bitsPerSample <= 4, got " + bitsPerSample);
        }
    } else {
        idLen = 3;
    }
    var uncompressedId = (1 << idLen) - 1;

    // Range of a sample's predictive-residual ("theta"-folded) code,
    // used only by the preprocessor's inverse mapping below. Mirrors
    // libaec's own xmin/xmax setup exactly, using Math.pow rather than
    // `<<`/`~` so bitsPerSample === 32 doesn't run into 32-bit signed
    // bitwise-operator wraparound.
    var xmax, xmin;
    if (signed) {
        xmax = Math.pow(2, bitsPerSample - 1) - 1;
        xmin = -(xmax + 1);
    } else {
        xmax = Math.pow(2, bitsPerSample) - 1;
        xmin = 0;
    }

    var reader = new BitReader(payloadBytes);
    var output = new Float64Array(numberOfDataPoints);
    var outPos = 0;
    var rsiSampleCount = rsiBlocks * blockSize;
    var ROS = 5; // "remainder of segment" zero-block marker, CCSDS 121.0-B-3 Sec. 5.4.5

    while (outPos < numberOfDataPoints) {
        // rawBlock holds this reference-sample-interval's own decoded
        // (but not yet postprocessed) codes, exactly mirroring libaec's
        // per-RSI rsi_buffer - including, at index 0, the literal
        // reference sample when preprocess is on, which flush_KIND()
        // (ported as the postprocessing loop below) seeds last_out from
        // rather than treats as a predictive residual.
        var rawBlock = new Float64Array(rsiSampleCount);
        var rawPos = 0;
        var ref = preprocess ? 1 : 0; // only the RSI's first block carries a reference sample

        // A stream's final reference sample interval is often shorter
        // than the nominal `rsi` blocks (numberOfDataPoints need not be
        // a multiple of rsiSampleCount). Each block is still read as a
        // whole unit once started, but no *new* block starts once enough
        // raw samples are already queued to cover everything still
        // needed - the encoder stops there too.
        while (rawPos < rsiSampleCount && (outPos + rawPos) < numberOfDataPoints) {
            var id = reader.readBits(idLen);

            if (id === uncompressedId) {
                // Uncompressed/literal block: every one of its
                // blockSize samples - including the first, when this is
                // the RSI's first block - is a raw bitsPerSample-wide
                // value. No separate reference-sample read is needed:
                // rawBlock[0] already *is* the literal reference sample
                // in that case, exactly as libaec's own m_uncomp()
                // ignores state->ref entirely.
                for (var u = 0; u < blockSize; u++) {
                    rawBlock[rawPos++] = reader.readBits(bitsPerSample);
                }
            } else if (id === 0) {
                // The low-entropy sub-selector bit comes BEFORE the
                // reference sample on the wire (unlike split-sample
                // below, where the id itself IS the Rice parameter with
                // nothing left to read first) - easy to get backwards,
                // since libaec's m_id() reads this bit, then the
                // reference sample, then dispatches to m_se()/
                // m_zero_block() based on it.
                var lowEntropySubId = reader.readBits(1);
                if (ref) {
                    rawBlock[rawPos++] = reader.readBits(bitsPerSample);
                }
                if (lowEntropySubId === 1) {
                    // Second extension option: decode pairs of samples
                    // from one fundamental-sequence code each, via
                    // SE_TABLE. `i` tracks position within this block's
                    // span purely for pairing parity/loop bound.
                    var i = ref;
                    while (i < blockSize) {
                        var m = reader.readUnary();
                        if (m > SE_TABLE_SIZE) {
                            throw new Error("ccsdsDecoder: corrupt stream (second-extension code " + m + " out of range)");
                        }
                        var d1 = m - SE_TABLE[2 * m + 1];
                        if ((i & 1) === 0) {
                            rawBlock[rawPos++] = SE_TABLE[2 * m] - d1;
                            i++;
                        }
                        rawBlock[rawPos++] = d1;
                        i++;
                    }
                } else {
                    // Zero-block run-length option: one code can stand
                    // for several whole blocks of all-zero residuals at
                    // once (a flat/constant region needs no per-sample
                    // coding). ROS signals "the rest of this RSI",
                    // capped to a 64-block chunk per CCSDS 121.0-B-3.
                    var zeroBlocks = reader.readUnary() + 1;
                    if (zeroBlocks === ROS) {
                        var blocksAlreadyDone = Math.floor(rawPos / blockSize);
                        zeroBlocks = Math.min(rsiBlocks - blocksAlreadyDone, 64 - (blocksAlreadyDone % 64));
                    } else if (zeroBlocks > ROS) {
                        zeroBlocks -= 1;
                    }
                    var zeroSamples = zeroBlocks * blockSize - ref;
                    for (var z = 0; z < zeroSamples; z++) {
                        rawBlock[rawPos++] = 0;
                    }
                }
            } else {
                // Split-sample (Golomb-Rice) option: each sample is the
                // unary-coded high part (fundamental sequence, shifted
                // left by k) plus a literal k-bit low part, k = id - 1.
                var k = id - 1;
                if (ref) {
                    rawBlock[rawPos++] = reader.readBits(bitsPerSample);
                }
                var encodedBlockSize = blockSize - ref;
                var base = rawPos;
                for (var f = 0; f < encodedBlockSize; f++) {
                    rawBlock[base + f] = reader.readUnary() * Math.pow(2, k);
                }
                if (k > 0) {
                    for (var s = 0; s < encodedBlockSize; s++) {
                        rawBlock[base + s] += reader.readBits(k);
                    }
                }
                rawPos += encodedBlockSize;
            }

            ref = 0; // only the RSI's very first block ever carries a reference sample
        }

        if (padRsi) {
            reader.alignToByte();
        }

        // Postprocessing: undoes CCSDS 121.0-B-3's predictive
        // "theta"-folded mapping (ported from libaec's FLUSH() macro).
        // Each raw code is a signed delta from the running prediction
        // `data`, zig-zag coded as 2*delta (delta >= 0) or -2*delta-1
        // (delta < 0), except where that delta would carry `data` past
        // the sample's own [xmin, xmax] range - there the standard
        // "folds" the code back into range instead, reversed in the
        // `else` branch of each loop below.
        if (!preprocess) {
            var directCount = Math.min(rsiSampleCount, numberOfDataPoints - outPos);
            for (var d = 0; d < directCount; d++) {
                output[outPos++] = rawBlock[d];
            }
        } else {
            var lastOut = rawBlock[0];
            if (signed && lastOut >= Math.pow(2, bitsPerSample - 1)) {
                // Sign-extend the literal reference sample: it's stored
                // as a plain bitsPerSample-wide unsigned pattern even
                // when the field's own samples are signed.
                lastOut -= Math.pow(2, bitsPerSample);
            }
            if (outPos < numberOfDataPoints) {
                output[outPos++] = lastOut;
            }
            var data = lastOut;

            if (xmin === 0) {
                // Unsigned range: CCSDS's fold point is the sample
                // range's midpoint (med = floor(xmax/2) + 1, the top bit
                // of a valid sample). libaec computes this via bit
                // tricks; the direct `data >= med` comparisons below are
                // equivalent, clearer arithmetic.
                var med = Math.floor(xmax / 2) + 1;
                for (var p = 1; p < rsiSampleCount && outPos < numberOfDataPoints; p++) {
                    var rawCode = rawBlock[p];
                    var halfCode = Math.floor(rawCode / 2) + (rawCode % 2); // ceil(rawCode / 2)
                    var delta = (rawCode % 2 === 0) ? (rawCode / 2) : -((rawCode + 1) / 2);
                    if (data >= med) {
                        data = (halfCode <= xmax - data) ? (data + delta) : (xmax - rawCode);
                    } else {
                        data = (halfCode <= data) ? (data + delta) : rawCode;
                    }
                    output[outPos++] = data;
                }
            } else {
                // Signed range: xmin = -(xmax + 1), so the fold point is
                // simply data's own sign rather than a midpoint compare.
                for (var p2 = 1; p2 < rsiSampleCount && outPos < numberOfDataPoints; p2++) {
                    var rawCode2 = rawBlock[p2];
                    var halfCode2 = Math.floor(rawCode2 / 2) + (rawCode2 % 2);
                    var delta2 = (rawCode2 % 2 === 0) ? (rawCode2 / 2) : -((rawCode2 + 1) / 2);
                    if (data < 0) {
                        data = (halfCode2 <= xmax + data + 1) ? (data + delta2) : (rawCode2 - xmax - 1);
                    } else {
                        data = (halfCode2 <= xmax - data) ? (data + delta2) : (xmax - rawCode2);
                    }
                    output[outPos++] = data;
                }
            }
        }
    }

    return output;
};

// What this decoder actually covers, discoverable at runtime: a decoder
// for Template 5.42 specifically, not a general-purpose CCSDS
// 121.0-B-3/AEC implementation - no encode path, no streaming API (the
// whole payload goes in and the whole output comes out in one call).
module.exports.SCOPE = "GRIB2 Data Representation Template 5.42 (CCSDS recommended lossless " +
    "compression) decode only - not a general-purpose CCSDS 121.0-B-3/AEC " +
    "implementation. No encode path. No streaming API: the whole payload " +
    "and the whole decoded output array are held in memory at once, " +
    "unlike libaec's own chunked C API.";

// One entry per bit of GRIB2 Section 5 octet 22 ("CCSDS compression
// options mask"). `supported: false` means the bit is still read from
// `flags` (nothing throws or misbehaves if a real file sets it - AEC_DATA_3BYTE
// and AEC_DATA_MSB are both on by default), it just never changes the
// output, for the reason given in each entry's own `note`.
module.exports.SUPPORTED_FLAGS = {
    signed: { bit: FLAG_SIGNED, supported: true, note: "AEC_DATA_SIGNED - whether decoded samples can be negative." },
    threeByte: { bit: FLAG_3BYTE, supported: false, note: "AEC_DATA_3BYTE - governs only libaec's own C-API output byte-serialization width; has no effect on a decoder that returns plain JS numbers rather than packed bytes." },
    msbFirst: { bit: FLAG_MSB, supported: false, note: "AEC_DATA_MSB - governs only libaec's own C-API output byte order; the bitstream itself is always read MSB-first regardless of this flag, so there's nothing for it to change here." },
    preprocess: { bit: FLAG_PREPROCESS, supported: true, note: "AEC_DATA_PREPROCESS - the predictive (reference-sample) preprocessor." },
    restricted: { bit: FLAG_RESTRICTED, supported: true, note: "AEC_RESTRICTED - the restricted code-option set; the standard itself only defines this for bitsPerSample <= 4, enforced above (throws otherwise)." },
    padRsi: { bit: FLAG_PAD_RSI, supported: true, note: "AEC_PAD_RSI - byte-aligns the bitstream at the end of every reference sample interval." }
};
