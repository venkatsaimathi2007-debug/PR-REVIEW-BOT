import { test } from "node:test";
import assert from "node:assert/strict";
import { extractAddedLines } from "../src/utils/patch.utils.js";

test("context advances new-file numbers while deletions leave them unchanged", () => {
    const patch = [
        "@@ -10,5 +10,5 @@ function total(items) {",
        "     let sum = 0;",
        "-    sum = items[0];",
        "-    sum += items[1];",
        "+    for (const item of items) sum += item;",
        "     return sum;",
        " }",
        "+export { total };"
    ].join("\n");
    assert.deepEqual(extractAddedLines(patch), [
        { lineNumber: 11, code: "    for (const item of items) sum += item;" },
        { lineNumber: 14, code: "export { total };" }
    ]);
});

test("resets to each hunk's new-file start, including omitted counts", () => {
    const patch = [
        "@@ -3 +3,2 @@",
        " const min = 0;",
        "+const max = 10;",
        "@@ -24 +25 @@",
        "-return value;",
        "+return Math.min(value, max);"
    ].join("\n");
    assert.deepEqual(extractAddedLines(patch), [
        { lineNumber: 4, code: "const max = 10;" },
        { lineNumber: 25, code: "return Math.min(value, max);" }
    ]);
});

test("new files preserve blank lines, indentation and source plus signs", () => {
    const patch = [
        "--- /dev/null",
        "+++ b/count.js",
        "@@ -0,0 +1,4 @@",
        "+let count = 0;",
        "+",
        "+++count;",
        "+\tconsole.log(count);"
    ].join("\n");
    assert.deepEqual(extractAddedLines(patch), [
        { lineNumber: 1, code: "let count = 0;" },
        { lineNumber: 2, code: "" },
        { lineNumber: 3, code: "++count;" },
        { lineNumber: 4, code: "\tconsole.log(count);" }
    ]);
});

test("deletion-only patches yield no additions", () => {
    assert.deepEqual(extractAddedLines("@@ -7,2 +6,0 @@\n-debug();\n-trace();"), []);
});

test("missing, empty and non-string patches yield no additions", () => {
    assert.deepEqual(extractAddedLines(), []);
    for (const patch of [null, "", 42, false, {}, ["+code"]]) {
        assert.deepEqual(extractAddedLines(patch), []);
    }
});

test("no-newline markers do not consume line numbers", () => {
    const patch = [
        "@@ -8 +8,2 @@",
        "-start();",
        "\\ No newline at end of file",
        "+initialize();",
        "+start();",
        "\\ No newline at end of file"
    ].join("\n");
    assert.deepEqual(extractAddedLines(patch), [
        { lineNumber: 8, code: "initialize();" },
        { lineNumber: 9, code: "start();" }
    ]);
});

test("invalid hunk headers suspend extraction until the next valid header", () => {
    const patch = [
        "@@ -0,0 +1 @@",
        "+setup();",
        "@@ -5 +bad @@",
        "-old();",
        "+ignored();",
        "@@ -12 +13 @@",
        "-run();",
        "+finish();"
    ].join("\n");
    assert.deepEqual(extractAddedLines(patch), [
        { lineNumber: 1, code: "setup();" },
        { lineNumber: 13, code: "finish();" }
    ]);
});
