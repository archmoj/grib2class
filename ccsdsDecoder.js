"use strict";

// Ready-to-use `ccsdsDecoder` option for Data Representation Template
// 5.42 ("Grid point data - CCSDS recommended lossless compression"),
// the packing ECMWF's IFS (and AIFS) open-data GRIB2 files use - see
// https://codes.ecmwf.int/grib/format/grib2/templates/5/42. Unlike
// jpeg2000decoder.js and the (not yet written) pngdecoder, this isn't a
// thin wrapper around a vendored third-party codec: no pure-JS CCSDS/AEC
// implementation existed to vendor, so this is an original, from-scratch
// port written directly against the published algorithm, cross-checked
// against two independent reference implementations while being
// written (never copied from either):
//   - libaec (the C reference impl ECMWF's own eccodes links against;
//     https://github.com/MathisRosenhauer/libaec, src/decode.c) - the
//     primary structural reference for the block/RSI loop and the
//     postprocessor's inverse-folding arithmetic below.
//   - shyrmapp/aec (a from-scratch pure-Go port; confirms the standard
//     is independently portable without libaec, and its own doc
//     comments on Flag3Byte/FlagMSB having "no effect" on a decoder
//     that returns plain numbers - not packed/serialized bytes -
//     matches the simplification made here, explained below).
//
// What "CCSDS" means here: NOT JPEG2000/PNG-style image compression.
// GRIB2 template 5.42 packs the scaled, reference-subtracted grid as if
// it were a grayscale image and runs it through the CCSDS recommended
// standard for lossless data compression, CCSDS 121.0-B-3 - an adaptive
// Golomb-Rice (extended-options) entropy coder with an optional
// predictive preprocessor, not a transform codec. That makes it a
// compact, well-specified bitstream algorithm (on the order of a few
// hundred lines), not remotely JPEG2000-scale.
//
// GRIB2 Section 5 octet 22 ("CCSDS compression options mask") is a
// direct, same-bit-position passthrough of libaec's own AEC_DATA_*
// flags (confirmed against both libaec's include/libaec.h.in and
// rust-aec's own flags_from_grib2_ccsds_flags() helper, which performs
// the identical bit-for-bit mapping): bit 0 = signed samples, bit 1 =
// 3-byte sample storage, bit 2 = MSB-first sample storage, bit 3 =
// predictive preprocessor enabled, bit 4 = restricted code-option set,
// bit 5 = pad each reference-sample-interval to a byte boundary. Only
// bits 0, 3, 4 and 5 affect anything decoded here - see FLAG_* below.
var FLAG_SIGNED = 1; // AEC_DATA_SIGNED
// Bits 1 (AEC_DATA_3BYTE) and 2 (AEC_DATA_MSB) get constants now (they
// didn't originally - see module.exports.SUPPORTED_FLAGS below for why
// that changed), but are still never tested anywhere in the decode loop
// further down. Both are libaec flags that only control how *decoded*
// samples get serialized back into a packed byte buffer for the C API's
// own output (3-byte vs 4-byte container width; MSB-first vs LSB-first
// byte order within that container) - they say nothing about how the
// *bitstream itself* is read (direct_get() in libaec's decode.c always
// reads bits MSB-first regardless of this flag; that's a property of
// the coding standard, not a configurable option). This decoder returns
// plain JS numbers, one per sample, exactly like jpeg2000decoder.js's
// own `jpeg2000.tiles[0].items` - there is no byte-serialization step
// for either flag to govern, so both are simply left untested in the
// `flags` octet passed through from GRIB2 Section 5, same conclusion
// shyrmapp/aec's own doc comments reach for the identical reason.
var FLAG_3BYTE = 2; // AEC_DATA_3BYTE
var FLAG_MSB = 4; // AEC_DATA_MSB
var FLAG_PREPROCESS = 8; // AEC_DATA_PREPROCESS
var FLAG_RESTRICTED = 16; // AEC_RESTRICTED
var FLAG_PAD_RSI = 32; // AEC_PAD_RSI

// Second-extension option lookup table (CCSDS 121.0-B-3's low-entropy
// "second extension" codes jointly encode PAIRS of samples as a single
// triangular-number-indexed unary code). Ported 1:1 from libaec's
// create_se_table() in decode.c: table[2k] holds the row index i and
// table[2k+1] holds that row's starting cumulative index, for the
// triangular arrangement of (i, j) pairs with 0 <= j <= i <= 12. Built
// once at module load, not per decode call - it's a fixed 91-entry
// table with no dependency on any file's own parameters.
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
// keeps a 64-bit accumulator purely so it can refill from the input in
// large (up to 7-byte) chunks for speed; this decoder always has the
// whole compressed payload in memory already (no streaming, no
// bounded-buffer fast/slow-path split like libaec's own dual
// BUFFERSPACE()-gated code paths - both of those produce identical
// decoded output, see decode.c's own m_split/m_se/m_uncomp pairs of
// "fast" vs "slow" branches, so only the simpler, single-path logic is
// ported here), so a plain bit-at-a-time cursor is simplest and fast
// enough at the sample counts GRIB2 fields use (single-digit millions).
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
// interval starts on a byte boundary. "Only used for decoding some
// CCSDS sample data" per libaec's own header comment - ECMWF's own
// files haven't been seen needing it (bit 5 was clear in the IFS.grib2
// sample this was validated against), but the CCSDS 121B2
// ExtendedParameters reference vectors (sar32bit.*) exercise it, so
// it's supported here rather than assumed away.
BitReader.prototype.alignToByte = function () {
    if (this.bitPos !== 0) {
        this.bitPos = 0;
        this.bytePos++;
    }
};

// Decodes a Data Representation Template 5.42 (CCSDS/AEC) Section 7
// payload into `params.numberOfDataPoints` raw integer samples - the
// same "packed but not yet reference/scale-reconstructed" values
// grib2class.js already gets back from options.jpeg2000decoder() for
// Template 5.40, before the shared `(X * 2^E + R) / 10^D` step. Unlike
// jpeg2000decoder/pngdecoder, this needs a second argument: JPEG2000
// and PNG both carry their own width/height/bit-depth in the codestream
// itself, but a bare CCSDS/AEC bitstream carries none of that - GRIB2
// Section 5's own octets are its only source of bits-per-sample, block
// size, RSI and the options mask, so the caller must pass them through.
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

        // A GRIB2/CCSDS stream's final reference sample interval is
        // often shorter than the nominal `rsi` blocks (numberOfDataPoints
        // need not be a multiple of rsiSampleCount - true of the very
        // IFS.grib2 sample this was validated against: 1,038,240 points
        // with rsi=128/blockSize=32 leaves a final, 61-block interval,
        // not the full 128). Each block is still read as a whole unit
        // once started (a block's own id+data can't be split), but no
        // *new* block is started once enough raw samples are already
        // queued to cover everything still needed in `output` - the
        // encoder itself stops there too, so there's nothing further in
        // the bitstream to read. Confirmed against the CCSDS 121B2
        // LowEntropyOptions reference vectors, whose own Lowset1 case
        // encodes a single, deliberately short (27-of-64-block) RSI.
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
                // reference sample on the wire - libaec's own m_id()
                // dispatches id 0 to m_low_entropy(), which reads this
                // bit first; m_low_entropy_ref() only reads the
                // reference sample (via copysample()) afterward, then
                // dispatches to m_se()/m_zero_block() based on it. Easy
                // to get backwards (as a first pass of this port did)
                // since split-sample's own ordering, just below, reads
                // its reference sample first with nothing ahead of it -
                // but the two options' id bits serve different roles:
                // split-sample's id directly IS its Rice parameter, so
                // there's nothing left to read before the data; the
                // low-entropy option's single extra bit is itself a
                // second, inner selector libaec reads before deciding
                // whether a reference sample even gets consumed next.
                var lowEntropySubId = reader.readBits(1);
                if (ref) {
                    rawBlock[rawPos++] = reader.readBits(bitsPerSample);
                }
                if (lowEntropySubId === 1) {
                    // Second extension option: decode pairs of samples
                    // from one fundamental-sequence code each, via
                    // SE_TABLE. `i` tracks position within this block's
                    // own blockSize-sample span purely to know the
                    // pairing parity and loop bound - actual writes go
                    // to rawBlock at rawPos, already advanced past the
                    // reference sample above when ref is set, exactly
                    // mirroring libaec's own m_se()/i-vs-rsip split.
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
                    // coding at all). ROS signals "the rest of this
                    // RSI", capped to a 64-block chunk per CCSDS
                    // 121.0-B-3's own rule - ported verbatim from
                    // libaec's m_zero_block().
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
        // "theta"-folded mapping (ported from libaec's FLUSH() macro in
        // decode.c, specialized to the pure sample-value case since
        // there's no byte-serialization step here - see the FLAG_3BYTE/
        // FLAG_MSB note above). Each raw code is a signed delta from the
        // running prediction `data`, zig-zag coded as 2*delta (delta
        // >= 0) or -2*delta-1 (delta < 0), except where that delta would
        // carry `data` past the sample's own [xmin, xmax] range: there
        // the standard "folds" the code back into range instead, which
        // this reverses in the `else` branch of each loop below.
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
                // range's own midpoint (med = floor(xmax/2) + 1, i.e.
                // the top bit of a valid sample) - libaec computes this
                // fold via `data & med`/`mask ^ d` bit tricks that only
                // work because xmax is exactly (2^bitsPerSample - 1);
                // the direct `data >= med` comparisons below are the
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

// What this decoder actually covers, discoverable at runtime rather than
// only in this file's own header comment above - the same
// "SCREAMING_SNAKE_CASE constant attached to the export" idiom
// fetchLinks.js's own SUPPORTED_DOMAINS/SUPPORTED_FIELDS already use for
// the same purpose. This is a decoder for GRIB2 Data Representation
// Template 5.42 specifically, not a general-purpose, standalone
// implementation of the full CCSDS 121.0-B-3/AEC standard: no encode
// path (it only ever runs in the direction a GRIB2 reader needs), and no
// streaming API (the whole payload goes in and the whole decoded sample
// array comes out in one call, unlike libaec's own chunked C stream
// interface) - that scope is exactly what GRIB2's own use of the format
// needs, and this constant exists so a caller can see that without
// reading the implementation.
module.exports.SCOPE = "GRIB2 Data Representation Template 5.42 (CCSDS recommended lossless " +
    "compression) decode only - not a general-purpose CCSDS 121.0-B-3/AEC " +
    "implementation. No encode path. No streaming API: the whole payload " +
    "and the whole decoded output array are held in memory at once, " +
    "unlike libaec's own chunked C API.";

// One entry per bit of GRIB2 Section 5 octet 22 ("CCSDS compression
// options mask" - see this file's own header comment for the full
// bit-to-AEC-flag mapping this mirrors). `supported: false` means the
// bit is still read from the `flags` parameter (so nothing throws or
// silently misbehaves if a real file sets it - AEC_DATA_3BYTE and
// AEC_DATA_MSB are both on by default per GRIB2's own template.5.42.def,
// so every real file sets them), it just never changes what comes out
// of this decoder, for the reason given in each entry's own `note`.
module.exports.SUPPORTED_FLAGS = {
    signed: { bit: FLAG_SIGNED, supported: true, note: "AEC_DATA_SIGNED - whether decoded samples can be negative." },
    threeByte: { bit: FLAG_3BYTE, supported: false, note: "AEC_DATA_3BYTE - governs only libaec's own C-API output byte-serialization width; has no effect on a decoder that returns plain JS numbers rather than packed bytes." },
    msbFirst: { bit: FLAG_MSB, supported: false, note: "AEC_DATA_MSB - governs only libaec's own C-API output byte order; the bitstream itself is always read MSB-first regardless of this flag, so there's nothing for it to change here." },
    preprocess: { bit: FLAG_PREPROCESS, supported: true, note: "AEC_DATA_PREPROCESS - the predictive (reference-sample) preprocessor." },
    restricted: { bit: FLAG_RESTRICTED, supported: true, note: "AEC_RESTRICTED - the restricted code-option set; the standard itself only defines this for bitsPerSample <= 4, enforced above (throws otherwise)." },
    padRsi: { bit: FLAG_PAD_RSI, supported: true, note: "AEC_PAD_RSI - byte-aligns the bitstream at the end of every reference sample interval." }
};
