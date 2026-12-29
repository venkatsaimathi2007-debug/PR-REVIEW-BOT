
export function checkConsoleLog(filename, line) {
    if (!line.code.includes("console.log(")) {
        return null;
    }

    return {
        ruleId: "no-console-log",
        filename: filename,
        lineNumber: line.lineNumber,
        severity: "LOW",
        message: "Potential debug logging detected.",
        suggestion: "Remove unnecessary logging or use a proper logger.",
        code: line.code
    };
}
