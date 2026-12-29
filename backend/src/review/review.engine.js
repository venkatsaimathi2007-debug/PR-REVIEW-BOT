
import { checkConsoleLog } from "./rules/console.rule.js";
import { checkDebugger } from "./rules/debugger.rule.js";

const rules = [
    checkConsoleLog,
    checkDebugger
];

export function reviewFile(filename, addedLines) {
    const findings = [];

    for (const line of addedLines) {
        for (const rule of rules) {
            const finding = rule(filename, line);

            if (finding !== null) {
                findings.push(finding);
            }
        }
    }

    return findings;
}
