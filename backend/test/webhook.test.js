import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import app from "../src/app.js";
import mysql from "mysql2/promise";
import { closePool } from "../src/database/pool.js";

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

test("GitHub webhook and health endpoint", async (t) => {
    Object.assign(process.env, {
        DB_HOST: "mock", DB_PORT: "3306", DB_USER: "test", DB_PASSWORD: "test",
        DB_NAME: "test", DB_CONNECTION_LIMIT: "2"
    });
    const reviews = [];
    const connection = {
        beginTransaction: async () => {},
        execute: async (sql, values) => {
            if (sql.startsWith("INSERT INTO reviews")) reviews.push(values);
            return [[{ id: "1" }]];
        },
        commit: async () => {},
        rollback: async () => {},
        release() {}
    };
    t.mock.method(mysql, "createPool", () => ({
        getConnection: async () => connection, end: async () => {}
    }));
    t.after(closePool);
    const secret = randomBytes(32).toString("hex");
    // Allow slow CI machines to load ESLint while other test files run.
    const timeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", ms => timeout(ms === 8000 ? 60000 : ms));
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
    const sources = {
        "backend/sample.js": files[0].patch.split("\n").slice(1).map(line => line.slice(1)).join("\n"),
        "src/start.js": "console.log(1);",
        "src/run.js": "\n".repeat(10) + "function run() {\n    console.log(2);\n    run();\n    debugger;\n}"
    };
    let stale = false;
    t.mock.method(globalThis, "fetch", async (input, options) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin === base) {
            return realFetch(input, { ...options, redirect: "error" });
        }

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

    const pr = { pull_request: { head: { sha } }, action: "opened", number: 42, repository: { id: 123, full_name: "example/demo" } };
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
        ["missing head SHA", 400, JSON.stringify({ ...pr, pull_request: {} }), "pull_request"],
        ["missing action", 400, JSON.stringify({ ...pr, action: undefined }), "pull_request"],
        ["invalid number", 400, JSON.stringify({ ...pr, number: 0 }), "pull_request"],
        ["missing repository", 400, JSON.stringify({ ...pr, repository: null }), "pull_request"],
        ["unsafe repository ID", 400, JSON.stringify({ ...pr, repository: { ...pr.repository, id: 2 ** 53 } }), "pull_request"],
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
            assert.deepEqual(requests, upstream === null ? [] :
                upstream === 200 ? [prUrl, filesUrl, sourceUrl("backend/sample.js"), prUrl] : [prUrl]);
            assert.equal(status, expected);
        });
    }

    assert.equal(reviews.length, 3);
    assert.deepEqual(reviews[0].slice(1, 5), [sha, "c".repeat(40), "test-1", "completed"]);
    assert.equal(reviews[0].at(-1), 0);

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
        const info = t.mock.method(console, "info", () => {});
        const dir = t.mock.method(console, "dir", () => {});
        const expected = [prUrl, filesUrl, sourceUrl("src/start.js"), sourceUrl("src/run.js"), prUrl];
        assert.equal(await post(body, "pull_request"), 502);
        assert.equal(reviews.at(-1)[4], "partial");
        assert.equal(reviews.at(-1).at(-1), 2);
        assert.deepEqual(requests, expected);
        assert.deepEqual(info.mock.calls.at(-1).arguments, ["PR review", {
            changed: 6, reviewable: 3, reviewed: 2, skipped: 3, failed: 1,
            failures: { missing: 1, source: 0, analysis: 0, mapping: 0, limit: 0 }, findings: 2
        }]);
        requests.length = 0;
        githubFiles = githubFiles.filter(file => file.filename !== "missing.js");
        assert.equal(await post(body, "pull_request"), 200);
        assert.deepEqual(requests, expected);
        assert.equal(info.mock.calls.at(-1).arguments[1].findings, 2);
        assert.equal(dir.mock.calls.length, 0);
    });

    await t.test("head changes discard results before logging", async t => {
        requests.length = 0;
        stale = true;
        t.after(() => { stale = false; });
        const info = t.mock.method(console, "info", () => {});
        assert.equal(await post(body, "pull_request"), 502);
        assert.deepEqual(requests, [prUrl, filesUrl, sourceUrl("backend/sample.js"), prUrl]);
        assert.ok(!info.mock.calls.some(call => call.arguments[0] === "PR review"));
        assert.equal(reviews.at(-1)[4], "failed");
        assert.equal(reviews.at(-1).at(-1), 0);
    });

    await t.test("missing patches alone produce a failed review", async () => {
        githubFiles = [{ filename: "missing.js", status: "modified" }];
        assert.equal(await post(body, "pull_request"), 502);
        assert.equal(reviews.at(-1)[4], "failed");
        assert.equal(reviews.at(-1)[10], 1);
    });

    await t.test("signed base identifies a failed upstream attempt", async () => {
        githubStatus = 500;
        const payload = { ...pr, pull_request: { head: { sha }, base: { sha: blob } } };
        assert.equal(await post(JSON.stringify(payload), "pull_request"), 502);
        assert.deepEqual(reviews.at(-1).slice(1, 5), [sha, blob, "test-1", "failed"]);
    });

    await t.test("late commit rejection returns 503 without leaking driver details", async t => {
        githubStatus = 200;
        githubFiles = [];
        const log = t.mock.method(console, "error", () => {});
        t.mock.method(connection, "commit", async () => {
            await new Promise(resolve => setTimeout(resolve, 20));
            throw new Error("private SQL parameters");
        });
        assert.equal(await post(body, "pull_request"), 503);
        assert.deepEqual(log.mock.calls[0].arguments, [
            "Review persistence failed", { delivery: "test-1", number: 42 }
        ]);
    });
});
