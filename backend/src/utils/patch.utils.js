
export function extractAddedLines(patch) {
    if (typeof patch !== "string") {
        return [];
    }

    const addedLines = [];
    const lines = patch.split("\n");

    let lineNumber = 0;
    let insideHunk = false;

    for (const line of lines) {

        if (line.startsWith("@@")) {
            const match = line.match(
                /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/
            );

            insideHunk = Boolean(match);

            if (match) {
                lineNumber = Number(match[1]);
            }

            continue;
        }

        if (!insideHunk) {
            continue;
        }

        if (line.startsWith("+")) {
            addedLines.push({
                lineNumber: lineNumber,
                code: line.slice(1)
            });

            lineNumber++;
        } else if (line.startsWith(" ")) {
            lineNumber++;
        }
    }

    return addedLines;
}
