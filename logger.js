"use strict";

var asciiTable = ["NUL", "SOH", "STX", "ETX", "EOT", "ENQ", "ACK", "BEL", "BS", "HT", "LF", "VT", "FF", "CR", "SO", "SI", "DLE", "DC1", "DC2", "DC3", "DC4", "NAK", "SYN", "ETB", "CAN", "EM", "SUB", "ESC", "FS", "GS", "RS", "US"];

var /* boolean */ log = false; // can be enabled by options

function disable (state) {
    log = !state;
}

function println (/* optional String */ a, /* optional String */ b) {
    var s =
        (a === undefined) ? "" :
            (b === undefined) ? a : a + " " + b;

    if (log) {
        console.log(s);
        // process.stdout.write(s + '\n'); // node.js
    }

    return s;
}

function printst (/* String */ c) {
    if (log) {
        console.log(c);
        // process.stdout.write(c); // node.js
    }

    return c;
}

// Calls printst(...) directly (a closure over the function above), not
// this.printst(...) - grib2class.js's own `var cout = logger.cout;` (and
// `var printst = logger.printst;`) destructures these off this module's
// exports and calls them bare (plain `cout(c)`, not `logger.cout(c)`),
// which left `this` undefined inside cout in strict mode and crashed
// every `log: true` parse with "Cannot read properties of undefined
// (reading 'printst')". A direct function reference has no `this` to
// lose, so it works the same way called either way.
function cout (/* int */ c) {
    if (!log) return;
    if (c > 31) printst(c);
    else {
        printst("[" + asciiTable[c] + "]");
        // exports.printst("_");
    }
}

module.exports = {
    disable: disable,
    println: println,
    printst: printst,
    cout: cout
};
