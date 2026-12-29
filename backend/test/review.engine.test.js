import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewFile } from "../src/review/review.engine.js";

const filename = "src/tasks/run.js";
const logging = { lineNumber: 8, code: "console.log(task);" };
const breakpoint = { lineNumber: 31, code: "    debugger;" };
const clean = { lineNumber: 12, code: "run(task);" };

test("empty additions yield no findings", () => {
    assert.deepEqual(reviewFile(filename, []), []);
});

test("clean additions yield no findings", () => {
    assert.deepEqual(reviewFile(filename, [clean]), []);
});

test("detects console logging", () => {
    const findings = reviewFile(filename, [logging]);
    assert.deepEqual(findings.map(f => f.ruleId), ["no-console-log"]);
});

test("detects debugger statements", () => {
    const findings = reviewFile(filename, [breakpoint]);
    assert.deepEqual(findings.map(f => f.ruleId), ["no-debugger"]);
});

test("collects findings in line order across clean and matching additions", () => {
    const findings = reviewFile(filename, [logging, clean, breakpoint]);
    assert.deepEqual(findings.map(f => [f.lineNumber, f.ruleId]), [
        [8, "no-console-log"],
        [31, "no-debugger"]
    ]);
});

test("both rules can report the same line in registration order", () => {
    const line = { lineNumber: 45, code: "debugger; console.log(task);" };
    const findings = reviewFile(filename, [line]);
    assert.deepEqual(findings.map(f => [f.ruleId, f.code]), [
        ["no-console-log", line.code],
        ["no-debugger", line.code]
    ]);
});

test("preserves the full filename and original new-file line number", () => {
    const findings = reviewFile("lib/other.js", [breakpoint]);
    assert.deepEqual(findings.map(f => [f.filename, f.lineNumber]), [["lib/other.js", 31]]);
});

test("leaves the input array and its line objects unchanged", () => {
    const lines = [{ ...logging }, { ...clean }, { ...breakpoint }];
    const before = structuredClone(lines);
    reviewFile(filename, lines);
    assert.deepEqual(lines, before);
});
