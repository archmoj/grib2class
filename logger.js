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

// Calls printst(...) directly, not this.printst(...): callers destructure
// these off module.exports and call them bare (`cout(c)`), which leaves
// `this` undefined in strict mode.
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
