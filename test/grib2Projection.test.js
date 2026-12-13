"use strict";

// Real-geometry corner tests for getLonLat(), across every one of this
// project's 21 real sample domains (test/grib2_samples/*.grib2 - the same
// fixtures grib2_solarchvision's own Grib2ProjectionTest.java uses, copied
// over unchanged). Three domains are deliberately excluded: IFS (Data
// Representation Template 5.42, CCSDS - not a packing this project
// implements), REFS-HI and REFS-PR (Grid Definition Template 3.10,
// Mercator - not a grid this project implements). See README.md's
// "Supported GRIB2 formats" table.
//
// Each domain's 4 real corners (TL=(0,0), TR=(Nx-1,0), BL=(0,Ny-1),
// BR=(Nx-1,Ny-1) in row-major scan order) are checked against real
// eccodes-decoded geography (codes_grib_get_data on the real file) -
// ground truth, not hand-derived. This is the same real-geometry
// discipline Grib2ProjectionTest.java's own allFourCorners tests use, and
// it's what originally caught two real bugs there that a round-trip
// self-consistency check alone could not (a symmetric error cancels out
// in getIxIy(getLonLat(x))===x): the Nx/Ny-vs-(Nx-1)/(Ny-1) grid-index
// divisor, and the Lambert/polar-stereographic Earth-radius constant.
// Both bugs are present in this file's own port of the same formulas
// (_toLongitudeLatitude/_toRotatedLongitudeLatitude's "/ this.Nx" and
// "/ this.Ny", and rEarthKm = 6367.470 instead of GRIB2's own
// shapeOfTheEarth=6 value, 6371.229) - this test file is written to run
// red against that code, then green once grib2class.js is fixed the same
// way.
//
// Parsing uses a real .parse() of the real file, not hand-built grid
// fields, so this also exercises the real Section 0-3 byte-parsing path,
// not just the projection formulas in isolation. jpeg2000decoder/
// pngdecoder are given trivial stubs that return an empty array: Section
// 3's grid-definition fields (Nx, Ny, La1, Lo1, TypeOfProjection, etc.)
// are already fully set by the time Section 7's decode is reached, and an
// out-of-range read from a short/empty decoded array in JavaScript
// yields undefined (NaN downstream), never a thrown exception - so
// .parse() completes normally and getLonLat/getIxIy are exercised
// against the real grid geometry, while the (irrelevant to this test)
// decoded data values themselves are left as NaN.

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("fs");
var path = require("path");
var grib2class = require("../grib2class.js");

function loadSample (name) {
    return fs.readFileSync(path.join(__dirname, "grib2_samples", name + ".grib2"));
}

function parseSample (name) {
    var g = new grib2class({
        numMembers: 1,
        log: false,
        jpeg2000decoder: function () {
            return [];
        },
        pngdecoder: function () {
            return new Uint8Array(0);
        }
    });
    g.parse(loadSample(name));
    return g;
}

function normalizeLon (lon) {
    return lon > 180 ? lon - 360 : lon;
}

// EPS: tolerance for a single forward getLonLat() call against a real,
// independently-sourced (eccodes) expected value - no composition, no
// round trip. Measured worst-case residual across all 21 domains below,
// post-fix, is 5.93e-6 degrees (HRDPS, bottom-left corner's longitude) -
// set just above that measured floor, not padded further. Despite
// JavaScript's plain doubles (no float32 rounding the way
// grib2_solarchvision's Java port has), the rotated-lat/lon domains'
// spherical-rotation formula still accumulates some real floating-point
// error through 3 chained rotations plus 2 trig round trips
// (cos/sin -> asin/atan2); this EPS covers that honestly rather than
// assuming doubles give exact results for free.
var EPS = 1e-5;

var REAL_CORNERS = [
    { domain: "GDPS", Nx: 2400, Ny: 1201, TL: { lon: 0.0, lat: -90.0 }, TR: { lon: 359.85, lat: -90.0 }, BL: { lon: 0.0, lat: 90.0 }, BR: { lon: 359.85, lat: 90.0 } },
    { domain: "GDWPS", Nx: 1440, Ny: 721, TL: { lon: 0.0, lat: -90.0 }, TR: { lon: 359.75, lat: -90.0 }, BL: { lon: 0.0, lat: 90.0 }, BR: { lon: 359.75, lat: 90.0 } },
    { domain: "GEFS", Nx: 1440, Ny: 721, TL: { lon: 0.0, lat: 90.0 }, TR: { lon: 359.75, lat: 90.0 }, BL: { lon: 0.0, lat: -90.0 }, BR: { lon: 359.75, lat: -90.0 } },
    { domain: "GEPS", Nx: 720, Ny: 361, TL: { lon: 0.0, lat: -90.0 }, TR: { lon: 359.5, lat: -90.0 }, BL: { lon: 0.0, lat: 90.0 }, BR: { lon: 359.5, lat: 90.0 } },
    { domain: "GFS", Nx: 1440, Ny: 721, TL: { lon: 0.0, lat: 90.0 }, TR: { lon: 359.75, lat: 90.0 }, BL: { lon: 0.0, lat: -90.0 }, BR: { lon: 359.75, lat: -90.0 } },
    { domain: "GLWU", Nx: 3436, Ny: 2338, TL: { lon: 267.280032, lat: 49.347 }, TR: { lon: 284.455008, lat: 49.347 }, BL: { lon: 267.280032, lat: 41.1675 }, BR: { lon: 284.455008, lat: 41.1675 } },
    { domain: "HRDPA", Nx: 2538, Ny: 1288, TL: { lon: -133.609848, lat: 39.653608 }, TR: { lon: -66.9705, lat: 27.31585 }, BL: { lon: -152.65496, lat: 66.560508 }, BR: { lon: -40.754576, lat: 47.880768 } },
    { domain: "HRDPS", Nx: 2540, Ny: 1290, TL: { lon: -133.62952, lat: 39.626032 }, TR: { lon: -66.966424, lat: 27.284598 }, BL: { lon: -152.730672, lat: 66.56854 }, BR: { lon: -40.70856, lat: 47.876456 } },
    { domain: "HRRR", Nx: 1799, Ny: 1059, TL: { lon: 237.28047200000003, lat: 21.138123000000004 }, TR: { lon: 287.71028150897075, lat: 21.140546625419148 }, BL: { lon: 225.90452026573686, lat: 47.83862349881542 }, BR: { lon: 299.0828072281622, lat: 47.84219502248866 } },
    { domain: "Lake-Erie", Nx: 398, Ny: 210, TL: { lon: 276.393184, lat: 41.219 }, TR: { lon: 281.312014, lat: 41.219 }, BL: { lon: 276.393184, lat: 43.099582 }, BR: { lon: 281.312014, lat: 43.099582 } },
    { domain: "Lake-Huron-Michigan", Nx: 698, Ny: 573, TL: { lon: 271.854784, lat: 41.426 }, TR: { lon: 280.490614, lat: 41.426 }, BL: { lon: 271.854784, lat: 46.572856 }, BR: { lon: 280.490614, lat: 46.572856 } },
    { domain: "Lake-Ontario", Nx: 348, Ny: 158, TL: { lon: 280.0264, lat: 43.064 }, TR: { lon: 284.32573, lat: 43.064 }, BL: { lon: 280.0264, lat: 44.476686 }, BR: { lon: 284.32573, lat: 44.476686 } },
    { domain: "Lake-Superior", Nx: 658, Ny: 318, TL: { lon: 267.688384, lat: 46.259 }, TR: { lon: 275.828614, lat: 46.259 }, BL: { lon: 267.688384, lat: 49.111366 }, BR: { lon: 275.828614, lat: 49.111366 } },
    { domain: "RAP", Nx: 451, Ny: 337, TL: { lon: 233.86199999999997, lat: 16.281000000000027 }, TR: { lon: 290.9620242591358, lat: 17.34023362696923 }, BL: { lon: 220.1438781630076, lat: 54.17241812722448 }, BR: { lon: 302.61892995428195, lat: 55.48131134031465 } },
    { domain: "RDPA", Nx: 1140, Ny: 1045, TL: { lon: -124.613048, lat: -3.771776 }, TR: { lon: -62.588528, lat: -1.638698 }, BL: { lon: 143.157696, lat: 46.6265 }, BR: { lon: 32.106908, lat: 50.039804 } },
    { domain: "RDPS", Nx: 1140, Ny: 1045, TL: { lon: -124.613048, lat: -3.771776 }, TR: { lon: -62.588528, lat: -1.638698 }, BL: { lon: 143.157696, lat: 46.6265 }, BR: { lon: 32.106908, lat: 50.039804 } },
    { domain: "RDWPS", Nx: 2536, Ny: 1286, TL: { lon: -133.590768, lat: 39.681048 }, TR: { lon: -66.974992, lat: 27.347388 }, BL: { lon: -152.580336, lat: 66.5522 }, BR: { lon: -40.800996, lat: 47.885432 } },
    { domain: "REFS-AK", Nx: 1649, Ny: 1105, TL: { lon: 181.429, lat: 40.53 }, TR: { lon: 235.41017677818357, lat: 41.74279374450186 }, BL: { lon: 150.20121547781864, lat: 61.396873191625865 }, BR: { lon: 266.2885648167854, lat: 63.979770154975306 } },
    { domain: "REFS-CONUS", Nx: 1799, Ny: 1059, TL: { lon: 237.28047200000003, lat: 21.138123000000004 }, TR: { lon: 287.71028150897075, lat: 21.140546625419148 }, BL: { lon: 225.90452026573686, lat: 47.83862349881542 }, BR: { lon: 299.0828072281622, lat: 47.84219502248866 } },
    { domain: "REPS", Nx: 908, Ny: 960, TL: { lon: -118.38128, lat: 2.778652 }, TR: { lon: -69.565184, lat: 7.930714 }, BL: { lon: 154.04808, lat: 48.173972 }, BR: { lon: 26.612812, lat: 59.34858 } },
    { domain: "RRFS", Nx: 1799, Ny: 1059, TL: { lon: 237.28047200000003, lat: 21.138123000000004 }, TR: { lon: 287.71028150897075, lat: 21.140546625419148 }, BL: { lon: 225.90452026573686, lat: 47.83862349881542 }, BR: { lon: 299.0828072281622, lat: 47.84219502248866 } }
];

REAL_CORNERS.forEach(function (row) {
    test("getLonLat(): " + row.domain + " - all 4 real corners match eccodes-decoded geography", function () {
        var g = parseSample(row.domain);

        assert.equal(g.Nx, row.Nx, row.domain + ": Nx parsed from the real file");
        assert.equal(g.Ny, row.Ny, row.domain + ": Ny parsed from the real file");

        var corners = {
            "TL(0,0)": g.getLonLat(0, 0),
            "TR(Nx-1,0)": g.getLonLat(g.Nx - 1, 0),
            "BL(0,Ny-1)": g.getLonLat(0, g.Ny - 1),
            "BR(Nx-1,Ny-1)": g.getLonLat(g.Nx - 1, g.Ny - 1)
        };

        ["TL", "TR", "BL", "BR"].forEach(function (key, i) {
            var label = ["TL(0,0)", "TR(Nx-1,0)", "BL(0,Ny-1)", "BR(Nx-1,Ny-1)"][i];
            var actual = corners[label];
            var expected = row[key];

            var actualLon = normalizeLon(actual[0]);
            var expectedLon = normalizeLon(expected.lon);

            assert.ok(
                Math.abs(actualLon - expectedLon) <= EPS,
                row.domain + " " + label + " lon: expected " + expectedLon + ", got " + actualLon
            );
            assert.ok(
                Math.abs(actual[1] - expected.lat) <= EPS,
                row.domain + " " + label + " lat: expected " + expected.lat + ", got " + actual[1]
            );
        });
    });
});
