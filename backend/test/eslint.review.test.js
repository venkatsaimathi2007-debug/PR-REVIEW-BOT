import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeFile } from "../src/review/eslint.review.js";

function analyze(source, filename = "src/run.js") {
    const lines = source ? source.split("\n") : [];
    return analyzeFile(filename, source, ["@@ -0,0 +1 @@", ...lines.map(s => "+" + s)].join("\n"), lines.length);
}

test("exact normalized console and debugger findings on the same line", () => {
    const code = "console.log (1); debugger";
    assert.deepEqual(analyze(code), [
        { filename: "src/run.js", lineNumber: 1, column: 1, code, ruleId: "no-console", severity: "LOW",
            message: "Unexpected console statement.", suggestion: "Remove debug output or use a logger." },
        { filename: "src/run.js", lineNumber: 1, column: 18, code, ruleId: "no-debugger", severity: "MEDIUM",
            message: "Unexpected 'debugger' statement.", suggestion: "Remove the debugger statement." }
    ]);
});

test("comments, strings, empty files, modules and common globals", () => {
    for (const code of ["", "// console.log(1); debugger;", "export default 'debugger; console.log()';",
        "module.exports = require('fs');", "export default window.location;", "export default process.pid;"]) {
        assert.deepEqual(analyze(code), []);
    }
});

test("inline directives and repository config paths cannot alter rules", () => {
    const results = analyze("/* eslint-disable */\n/* global unknownVar */\nconsole.log(unknownVar);\ndebugger;", "../../eslint.config.js");
    assert.deepEqual(results.map(f => f.ruleId), ["no-console", "no-undef", "no-debugger"]);
});

test("only added starts count, including references to unchanged declarations", () => {
    const source = "const x = 1;\nconsole.log(x);\nconsole.warn(x);";
    const patch = "@@ -1,3 +1,3 @@\n const x = 1;\n console.log(x);\n-debugger;\n+console.warn(x);";
    const findings = analyzeFile("app.js", source, patch, 1);
    assert.deepEqual(findings.map(f => [f.filename, f.lineNumber, f.ruleId]), [["app.js", 3, "no-console"]]);
    assert.throws(() => analyzeFile("app.js", source, patch, 2), /patch/);
    assert.throws(() => analyzeFile("app.js", source, patch.replace("warn", "log"), 1), /patch/);
});

test("parse errors outside additions fail the file", () => {
    assert.throws(() => analyzeFile("a.js", "const = ;\ndebugger;", "@@ -1 +2 @@\n+debugger;", 1), /Analysis failed/);
});

for (const [id, severity, source] of [
    ["no-unused-vars", "LOW", "const x = 1;"],
    ["eqeqeq", "LOW", "export default process.pid == 2;"],
    ["no-empty", "LOW", "if (process.pid) {}"],
    ["no-eval", "HIGH", "eval('throw 1');"],
    ["no-undef", "MEDIUM", "missing();"],
    ["no-unreachable", "MEDIUM", "export function f(){ return; alert(); }"],
    ["no-dupe-keys", "MEDIUM", "export default {a:1,a:2};"],
    ["no-constant-condition", "MEDIUM", "if (true) alert();"],
    ["no-duplicate-case", "MEDIUM", "switch(process.pid){case 1: break; case 1: break;}"],
    ["no-unsafe-finally", "MEDIUM", "export function f(){try {alert();} finally {return;} }"]
]) {
    test(id, () => assert.deepEqual(analyze(source).map(f => [f.ruleId, f.severity]), [[id, severity]]));
}
