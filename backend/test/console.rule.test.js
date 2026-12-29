import { test } from "node:test";
import assert from "node:assert/strict";
import { checkConsoleLog } from "../src/review/rules/console.rule.js";

test("checkConsoleLog returns the exact finding including indentation", () => {
    const line = { lineNumber: 17, code: "    console.log(value);" };
    assert.deepEqual(checkConsoleLog("src/run.js", line), {
        ruleId: "no-console-log",
        filename: "src/run.js",
        lineNumber: 17,
        severity: "LOW",
        message: "Potential debug logging detected.",
        suggestion: "Remove unnecessary logging or use a proper logger.",
        code: "    console.log(value);"
    });
});

test("checkConsoleLog returns null for non-matching code", () => {
    const line = { lineNumber: 3, code: "console.warn(value);" };
    assert.equal(checkConsoleLog("src/run.js", line), null);
});
