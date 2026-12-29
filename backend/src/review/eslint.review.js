import { Linter } from "eslint";
import globals from "globals";
import { extractAddedLines } from "../utils/patch.utils.js";

const linter = new Linter();
const rules = {
    "no-console": ["LOW", "Remove debug output or use a logger."],
    "no-unused-vars": ["LOW", "Remove or use this declaration."],
    eqeqeq: ["LOW", "Use strict equality or inequality."],
    "no-empty": ["LOW", "Implement the block or explain why it is empty."],
    "no-debugger": ["MEDIUM", "Remove the debugger statement."],
    "no-undef": ["MEDIUM", "Declare or import this identifier."],
    "no-unreachable": ["MEDIUM", "Remove unreachable code."],
    "no-dupe-keys": ["MEDIUM", "Use distinct object keys."],
    "no-constant-condition": ["MEDIUM", "Check the condition for unintended constants."],
    "no-duplicate-case": ["MEDIUM", "Merge duplicate cases."],
    "no-unsafe-finally": ["MEDIUM", "Move control flow outside finally."],
    "no-eval": ["HIGH", "Replace eval with explicit operations."]
};

const config = {
    languageOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        globals: { ...globals.browser, ...globals.node }
    },
    rules: Object.fromEntries(Object.keys(rules).map(id => [id, "error"]))
};

export class MappingError extends Error {}
export class FindingLimitError extends Error {}

export function analyzeFile(filename, source, patch, additions) {
    const added = extractAddedLines(patch);
    const numbers = new Set(added.map(line => line.lineNumber));
    const lines = source.split("\n").map(line => line.replace(/\r$/, ""));
    if (numbers.size !== additions || added.some(line =>
        lines[line.lineNumber - 1] !== line.code.replace(/\r$/, "")
    )) throw new MappingError("Incomplete or mismatched patch");

    // ESLint counts these separators as newlines, unlike Git diffs.
    if (/\r(?!\n)|[\u2028\u2029]/.test(source)) throw new MappingError("Unsupported line separators");
    const messages = linter.verify(source, config, { allowInlineConfig: false, filename: "review.js" });
    const findings = [];
    let outputSize = 0;
    for (const issue of messages) {
        if (issue.fatal || !Object.hasOwn(rules, issue.ruleId)) throw new Error("Analysis failed");
        if (!numbers.has(issue.line)) continue;
        const [severity, suggestion] = rules[issue.ruleId];
        outputSize += lines[issue.line - 1].length + issue.message.length;
        if (findings.length >= 500 || outputSize > 512 * 1024) throw new FindingLimitError("Finding limit");
        findings.push({
            ruleId: issue.ruleId, filename, lineNumber: issue.line, column: issue.column,
            severity, message: issue.message, suggestion, code: lines[issue.line - 1]
        });
    }
    return findings;
}
