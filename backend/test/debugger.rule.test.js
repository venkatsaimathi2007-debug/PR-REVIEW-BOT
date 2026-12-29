import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDebugger } from "../src/review/rules/debugger.rule.js";

test("checkDebugger returns the exact finding including indentation", () => {
    const line = { lineNumber: 17, code: "    debugger;" };
    assert.deepEqual(checkDebugger("src/run.js", line), {
        ruleId: "no-debugger",
        filename: "src/run.js",
        lineNumber: 17,
        severity: "MEDIUM",
        message: "Debugger statement detected.",
        suggestion: "Remove the debugger statement before merging.",
        code: "    debugger;"
    });
});

test("checkDebugger returns null for non-matching code", () => {
    const line = { lineNumber: 3, code: "const debuggerEnabled = false;" };
    assert.equal(checkDebugger("src/run.js", line), null);
});
