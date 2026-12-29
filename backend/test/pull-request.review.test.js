import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewPullRequest } from "../src/review/pull-request.review.js";

const sha = "a".repeat(40);
const blob = "b".repeat(40);
const pr = {
    head: { sha, repo: { full_name: "fork/demo" } },
    base: { sha: "c".repeat(40) }, changed_files: 1
};
const review = () => reviewPullRequest("example/demo", 42, sha);

function mockReview(t, source, last = pr) {
    // Allow slow CI machines to load ESLint while other test files run.
    const timeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", ms => timeout(ms === 8000 ? 60000 : ms));
    const lines = source.split("\n");
    const file = {
        filename: "src/demo.js", sha: blob, status: "modified", additions: 2,
        patch: ["@@ -1,2 +1,3 @@", " " + lines[0], "-debugger;", "+" + lines[1], "+" + lines[2]].join("\n"),
        contents_url: "https://example.invalid/untrusted"
    };
    const responses = [pr, [file], {
        type: "file", encoding: "base64", size: Buffer.byteLength(source),
        content: Buffer.from(source).toString("base64"), sha: blob
    }, last];
    return t.mock.method(globalThis, "fetch", async () => Response.json(responses.shift()));
}

test("fork review pins to the base API and returns only added findings once", async t => {
    const mock = mockReview(t, "console.log(0);\n  console.log(1);\n  debugger;");
    const { findings, summary } = await review();
    assert.equal(summary.reviewed, 1);
    assert.equal(mock.mock.calls[2].arguments[0],
        "https://api.github.com/repos/example/demo/contents/src/demo.js?ref=" + sha);
    assert.deepEqual(findings, [
        { ruleId: "no-console", filename: "src/demo.js", lineNumber: 2, column: 3, severity: "LOW",
            code: "  console.log(1);", message: "Unexpected console statement.",
            suggestion: "Remove debug output or use a logger." },
        { ruleId: "no-debugger", filename: "src/demo.js", lineNumber: 3, column: 3, severity: "MEDIUM",
            code: "  debugger;", message: "Unexpected 'debugger' statement.",
            suggestion: "Remove the debugger statement." }
    ]);
});

test("parse failure counts as failed instead of reviewed", async t => {
    mockReview(t, "const = ;\nconsole.log(1);\ndebugger;");
    const { summary, findings } = await review();
    assert.equal(summary.reviewed, 0);
    assert.equal(summary.failures.analysis, 1);
    assert.deepEqual(findings, []);
});

test("stale deliveries stop before fetching patches", async t => {
    const mock = t.mock.method(globalThis, "fetch", async () => Response.json(pr));
    await assert.rejects(reviewPullRequest("example/demo", 42, blob), /Stale/);
    assert.equal(mock.mock.calls.length, 1);
});

test("base changes invalidate results even if the head is unchanged", async t => {
    mockReview(t, "alert();\nconsole.log(1);\ndebugger;", { ...pr, base: { sha: blob } });
    await assert.rejects(review(), /Stale/);
});

test("expired review deadline prevents network activity", async t => {
    const mock = t.mock.method(globalThis, "fetch", () => {});
    const timeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", ms => ms === 8000
        ? AbortSignal.abort(new DOMException("Deadline exceeded", "TimeoutError"))
        : timeout(ms));
    await assert.rejects(review(), { name: "TimeoutError" });
    assert.equal(mock.mock.calls.length, 0);
});
