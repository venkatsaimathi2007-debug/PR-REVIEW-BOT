import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import app from "../src/app.js";

const filesUrl = "https://api.github.com/repos/example/demo/pulls/42/files?per_page=100&page=1";
const files = [{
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

test("GitHub webhook and health endpoint", async (t) => {
    const secret = randomBytes(32).toString("hex");
    const server = app.listen(0, "127.0.0.1");
    const { GITHUB_WEBHOOK_SECRET, GITHUB_TOKEN } = process.env;
    t.after(() => {
        if (GITHUB_WEBHOOK_SECRET === undefined) delete process.env.GITHUB_WEBHOOK_SECRET;
        else process.env.GITHUB_WEBHOOK_SECRET = GITHUB_WEBHOOK_SECRET;
        if (GITHUB_TOKEN !== undefined) process.env.GITHUB_TOKEN = GITHUB_TOKEN;
        server.close();
    });
    delete process.env.GITHUB_TOKEN;
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    const realFetch = globalThis.fetch;
    const requests = [];
    let githubStatus = 200;
    let githubFiles = files;
    t.mock.method(globalThis, "fetch", async (input, options) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin === base) {
            return realFetch(input, { ...options, redirect: "error" });
        }

        requests.push(url.href);
        if (url.href !== filesUrl) throw new Error("Unexpected external request");
        if (githubStatus === "offline") throw new TypeError("fetch failed");
        if (githubStatus !== 200) {
            const message = githubStatus === 404 ? "Not Found" : "Internal Server Error";
            return Response.json({ message }, { status: githubStatus });
        }
        return Response.json(githubFiles);
    });
    const sign = body => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

    async function post(body, event = "ping", signature = sign(body), delivery = "test-1") {
        const headers = { "Content-Type": "application/json" };
        if (event) headers["X-GitHub-Event"] = event;
        if (delivery) headers["X-GitHub-Delivery"] = delivery;
        if (signature) headers["X-Hub-Signature-256"] = signature;
        const response = await fetch(base + "/webhooks/github", { method: "POST", headers, body });
        await response.text();
        return response.status;
    }

    delete process.env.GITHUB_WEBHOOK_SECRET;
    await t.test("unconfigured secret", async () => assert.equal(await post("{}"), 503));
    process.env.GITHUB_WEBHOOK_SECRET = secret;

    const pr = { action: "opened", number: 42, repository: { full_name: "example/demo" } };
    const body = JSON.stringify(pr, null, 2);
    for (const [name, status, ...args] of [
        ["ping", 200, "{}"],
        ["unsupported event", 204, "{}", "push"],
        ["missing signature", 401, "{}", "ping", null],
        ["short signature", 401, "{}", "ping", "sha256=ab"],
        ["non-hex signature", 401, "{}", "ping", "sha256=" + "z".repeat(64)],
        ["extra byte", 401, body + " ", "pull_request", sign(body)],
        ["invalid signature before parsing", 401, "{", "ping", sign("{}")],
        ["signed malformed JSON", 400, "{"],
        ["missing event", 400, "{}", null],
        ["missing delivery", 400, "{}", "ping", undefined, null],
        ["missing action", 400, JSON.stringify({ ...pr, action: undefined }), "pull_request"],
        ["invalid number", 400, JSON.stringify({ ...pr, number: 0 }), "pull_request"],
        ["missing repository", 400, JSON.stringify({ ...pr, repository: null }), "pull_request"],
        ["over 1 MiB", 413, " ".repeat(1024 * 1024) + "{}"]
    ]) {
        await t.test(name, async () => assert.equal(await post(...args), status));
    }

    await t.test("health", async () => {
        const response = await fetch(base + "/health");
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            status: "success",
            message: "PR Review Bot is running"
        });
    });
    assert.deepEqual(requests, []);

    for (const [name, action, upstream, expected] of [
        ["formatted pull request (opened)", "opened", 200, 200],
        ["reopened", "reopened", 200, 200],
        ["synchronize", "synchronize", 200, 200],
        ["closed skips GitHub", "closed", null, 204],
        ["edited skips GitHub", "edited", null, 204],
        ["GitHub 404", "opened", 404, 502],
        ["GitHub 500", "opened", 500, 502],
        ["network failure", "opened", "offline", 502]
    ]) {
        await t.test(name, async () => {
            requests.length = 0;
            githubStatus = upstream;
            const payload = JSON.stringify({ ...pr, action }, null, 2);
            const status = await post(payload, "pull_request");
            assert.deepEqual(requests, upstream === null ? [] : [filesUrl]);
            assert.equal(status, expected);
        });
    }

    await t.test("processes only JavaScript files with added lines and logs new-file positions", async t => {
        requests.length = 0;
        githubStatus = 200;
        const added = {
            filename: "src/start.js", status: "added", additions: 1, deletions: 0,
            patch: "@@ -0,0 +1 @@\n+start();"
        };
        githubFiles = [
            { ...added, filename: "src/start.ts" },
            added,
            { filename: "missing.js", status: "modified" },
            { filename: "old.js", status: "removed", patch: "@@ -1 +0,0 @@\n-old();" },
            { filename: "cleanup.js", status: "modified", patch: "@@ -5 +4,0 @@\n-debug();" },
            {
                filename: "src/run.js", status: "modified", additions: 2, deletions: 1,
                patch: "@@ -12,3 +12,4 @@\n function run() {\n-    old();\n+    prepare();\n+    start();\n }"
            }
        ];
        const log = t.mock.method(console, "log", () => {});
        assert.equal(await post(body, "pull_request"), 200);
        assert.deepEqual(requests, [filesUrl]);

        // The request logger emits a single string. Keep the controller counts and records.
        const output = log.mock.calls.map(call => call.arguments)
            .filter(args => args.length > 1 || typeof args[0] === "object");
        assert.deepEqual(output, [
            ["Total changed files:", 6],
            ["Reviewable JavaScript files:", 3],
            [{
                filename: "src/start.js", status: "added", additions: 1, deletions: 0,
                addedLines: [{ lineNumber: 1, code: "start();" }]
            }],
            [{
                filename: "src/run.js", status: "modified", additions: 2, deletions: 1,
                addedLines: [
                    { lineNumber: 13, code: "    prepare();" },
                    { lineNumber: 14, code: "    start();" }
                ]
            }]
        ]);
    });
});
