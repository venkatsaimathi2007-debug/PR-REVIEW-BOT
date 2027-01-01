import test from "node:test";
import assert from "node:assert/strict";
import { processReviewJob } from "../src/services/review.worker.js";

const filesUrl = "https://api.github.com/repos/example/demo/pulls/42/files?per_page=100&page=1";
const sha = "a".repeat(40);
const blob = "b".repeat(40);
const prUrl = filesUrl.split("/files?")[0];
const sourceUrl = path => "https://api.github.com/repos/example/demo/contents/" + path + "?ref=" + sha;
const files = [{
    sha: blob,
    filename: "backend/sample.js",
    status: "added",
    additions: 14,
    deletions: 0,
    changes: 14,
    patch: `@@ -0,0 +1,14 @@
+export function sum(numbers) {
+    let total = 0;
+    for (const number of numbers) {
+        total += number;
+    }
+    return total;
+}
+
+export function average(numbers) {
+    if (numbers.length === 0) {
+        return 0;
+    }
+    return sum(numbers) / numbers.length;
+}`
}];

test("queued reviews run the GitHub and ESLint pipeline", async t => {
    // Allow slow CI machines to load ESLint while other test files run.
    const timeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", ms => timeout(ms === 8000 ? 60000 : ms));
    const requests = [];
    let githubStatus = 200;
    let githubFiles = files;
    const sources = {
        "backend/sample.js": files[0].patch.split("\n").slice(1).map(line => line.slice(1)).join("\n"),
        "src/start.js": "console.log(1);",
        "src/run.js": "\n".repeat(10) + "function run() {\n    console.log(2);\n    run();\n    debugger;\n}"
    };
    let stale = false;
    t.mock.method(globalThis, "fetch", async (input, options) => {
        const url = new URL(input instanceof Request ? input.url : input);

        requests.push(url.href);

        if (githubStatus === "offline") throw new TypeError("fetch failed");
        if (githubStatus !== 200) {
            const message = githubStatus === 404 ? "Not Found" : "Internal Server Error";
            return Response.json({ message }, { status: githubStatus });
        }
        if (url.href === prUrl) {
            return Response.json({
                head: { sha: stale && requests.length > 1 ? blob : sha },
                base: { sha: "c".repeat(40) }, changed_files: githubFiles.length
            });
        }
        if (url.href === filesUrl) return Response.json(githubFiles);
        for (const [path, source] of Object.entries(sources)) {
            if (url.href === sourceUrl(path)) return Response.json({
                type: "file", sha: blob, encoding: "base64", size: Buffer.byteLength(source),
                content: Buffer.from(source).toString("base64")
            });
        }
        throw new Error("Unexpected external request");
    });
    const job = { fullName: "example/demo", number: 42, headSha: sha, baseSha: "c".repeat(40) };
    async function run() {
        requests.length = 0;
        let outcome;
        await processReviewJob(job, {
            finish: async (_, result, failure) => { outcome = { result, failure }; }
        });
        return outcome;
    }

    await t.test("clean review", async () => {
        const { result, failure } = await run();
        assert.equal(failure, undefined);
        assert.deepEqual(result.findings, []);
        assert.deepEqual(requests, [prUrl, filesUrl, sourceUrl("backend/sample.js"), prUrl]);
    });

    await t.test("reports findings only for added JavaScript lines at new-file positions", async t => {
        requests.length = 0;
        t.after(() => { githubFiles = files; });
        githubStatus = 200;
        const added = {
            sha: blob, filename: "src/start.js", status: "added", additions: 1, deletions: 0,
            patch: "@@ -0,0 +1 @@\n+console.log(1);"
        };
        githubFiles = [
            { ...added, filename: "src/start.ts" },
            added,
            { filename: "missing.js", status: "modified" },
            { filename: "old.js", status: "removed", patch: "@@ -1 +0,0 @@\n-debugger;" },
            { filename: "cleanup.js", additions: 0, status: "modified", patch: "@@ -5 +4,0 @@\n-console.log('cleanup');" },
            {
                sha: blob, filename: "src/run.js", status: "modified", additions: 2, deletions: 1,
                patch: [
                    "@@ -12,3 +12,4 @@",
                    "     console.log(2);",
                    "-    debugger;",
                    "+    run();",
                    "+    debugger;",
                    " }"
                ].join("\n")
            }
        ];
        const { result, failure } = await run();
        assert.equal(failure.code, "REVIEW_FAILED");
        assert.deepEqual(requests, [prUrl, filesUrl, sourceUrl("src/start.js"), sourceUrl("src/run.js"), prUrl]);
        assert.deepEqual(result.summary, {
            changed: 6, reviewable: 3, reviewed: 2, skipped: 3, failed: 1,
            failures: { missing: 1, source: 0, analysis: 0, mapping: 0, limit: 0 }, findings: 2
        });
        assert.deepEqual(result.findings.map(f => f.lineNumber), [1, 14]);
        githubFiles = githubFiles.filter(file => file.filename !== "missing.js");
        const complete = await run();
        assert.equal(complete.failure, undefined);
        assert.equal(complete.result.findings.length, 2);
    });

    await t.test("head changes discard findings", async () => {
        stale = true;
        const { result, failure } = await run();
        assert.equal(result, undefined);
        assert.equal(failure.code, "OBSOLETE_REVISION");
        assert.deepEqual(requests, [prUrl, filesUrl, sourceUrl("backend/sample.js"), prUrl]);
        stale = false;
    });

    await t.test("missing patches alone fail review", async () => {
        githubFiles = [{ filename: "missing.js", status: "modified" }];
        const { result, failure } = await run();
        assert.equal(failure.code, "REVIEW_FAILED");
        assert.equal(result.summary.failures.missing, 1);
        assert.equal(result.summary.reviewed, 0);
    });

    for (const [status, code] of [[404, "GITHUB_REJECTED"], [500, "GITHUB_TRANSIENT"], ["offline", "NETWORK"]]) {
        await t.test("GitHub " + status, async () => {
            githubStatus = status;
            const { result, failure } = await run();
            assert.equal(result, undefined);
            assert.equal(failure.code, code);
            assert.deepEqual(requests, [prUrl]);
        });
    }
});
