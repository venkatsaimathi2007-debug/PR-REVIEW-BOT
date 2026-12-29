
export function checkDebugger(filename, line) {
    if (!line.code.includes("debugger;")) {
        return null;
    }

    return {
        ruleId: "no-debugger",
        filename: filename,
        lineNumber: line.lineNumber,
        severity: "MEDIUM",
        message: "Debugger statement detected.",
        suggestion: "Remove the debugger statement before merging.",
        code: line.code
    };
}
