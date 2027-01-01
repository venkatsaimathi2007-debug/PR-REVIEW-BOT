import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import app from "../src/app.js";
import mysql from "mysql2/promise";
import { closePool } from "../src/database/pool.js";
import { drainEnqueues } from "../src/controllers/webhook.controller.js";
import { setImmediate as flush } from "node:timers/promises";

const sha = "a".repeat(40);
const baseSha = "c".repeat(40);

test("GitHub webhook and health endpoint", async (t) => {
    Object.assign(process.env, {
        DB_HOST: "mock", DB_PORT: "3306", DB_USER: "test", DB_PASSWORD: "test",
        DB_NAME: "test", DB_CONNECTION_LIMIT: "2"
    });
    const jobs = new Map();
    const connection = {
        beginTransaction: async () => {},
        execute: async (sql, values) => {
            const [delivery, repositoryId, fullName, number, headSha, baseSha] = values;
            if (sql.startsWith("INSERT INTO review_jobs")) {
                if (jobs.has(delivery)) throw Object.assign(new Error(), { code: "ER_DUP_ENTRY" });
                jobs.set(delivery, { delivery, repositoryId, fullName, number, headSha, baseSha });
                return [{}];
            }
            assert.match(sql, /FROM review_jobs WHERE delivery_id = \?/);
            return [[{ id: "1", status: "pending", ...jobs.get(delivery) }]];
        },
        commit: async () => {},
        rollback: async () => {},
        release() {}
    };
    const acquire = t.mock.fn(async () => connection);
    t.mock.method(mysql, "createPool", () => ({ getConnection: acquire, end: async () => {} }));
    t.after(closePool);
    const secret = randomBytes(32).toString("hex");
    const server = app.listen(0, "127.0.0.1");
    const previous = process.env.GITHUB_WEBHOOK_SECRET;
    t.after(() => {
        if (previous === undefined) delete process.env.GITHUB_WEBHOOK_SECRET;
        else process.env.GITHUB_WEBHOOK_SECRET = previous;
        server.close();
    });
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    const realFetch = globalThis.fetch;
    const external = t.mock.method(globalThis, "fetch", async () => {
        throw new Error("Unexpected upstream request");
    });
    const sign = body => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

    async function post(body, event = "ping", signature = sign(body), delivery = "test-1") {
        const headers = { "Content-Type": "application/json" };
        if (event) headers["X-GitHub-Event"] = event;
        if (delivery) headers["X-GitHub-Delivery"] = delivery;
        if (signature) headers["X-Hub-Signature-256"] = signature;
        const response = await realFetch(base + "/webhooks/github", { method: "POST", headers, body });
        await response.text();
        return response.status;
    }

    delete process.env.GITHUB_WEBHOOK_SECRET;
    await t.test("unconfigured secret", async () => assert.equal(await post("{}"), 503));
    process.env.GITHUB_WEBHOOK_SECRET = secret;

    const pr = { pull_request: { head: { sha }, base: { sha: baseSha } }, action: "opened", number: 42, repository: { id: 123, full_name: "example/demo" } };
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
        ["missing base SHA", 400, JSON.stringify({ ...pr, pull_request: { head: { sha } } }), "pull_request"],
        ["invalid base SHA", 400, JSON.stringify({ ...pr, pull_request: { head: { sha }, base: { sha: "bad" } } }), "pull_request"],
        ["invalid delivery", 400, body, "pull_request", undefined, "bad/id"],
        ["closed", 204, JSON.stringify({ ...pr, action: "closed" }), "pull_request"],
        ["edited", 204, JSON.stringify({ ...pr, action: "edited" }), "pull_request"],
        ["missing action", 400, JSON.stringify({ ...pr, action: undefined }), "pull_request"],
        ["invalid number", 400, JSON.stringify({ ...pr, number: 0 }), "pull_request"],
        ["missing repository", 400, JSON.stringify({ ...pr, repository: null }), "pull_request"],
        ["unsafe repository ID", 400, JSON.stringify({ ...pr, repository: { ...pr.repository, id: 2 ** 53 } }), "pull_request"],
        ["over 1 MiB", 413, " ".repeat(1024 * 1024) + "{}"]
    ]) {
        await t.test(name, async () => assert.equal(await post(...args), status));
    }

    await t.test("health", async () => {
        const response = await realFetch(base + "/health");
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            status: "success",
            message: "PR Review Bot is running"
        });
    });
    assert.equal(acquire.mock.callCount(), 0);

    for (const action of ["opened", "reopened", "synchronize"]) {
        await t.test(action + " commits validated metadata", async () => {
            const payload = JSON.stringify({ ...pr, action }, null, 2);
            assert.equal(await post(payload, "pull_request", undefined, action), 202);
            assert.deepEqual(jobs.get(action), {
                delivery: action, repositoryId: "123", fullName: "example/demo", number: 42, headSha: sha, baseSha
            });
        });
    }

    await t.test("matching redelivery returns 202 without another job", async () => {
        assert.equal(await post(body, "pull_request", undefined, "opened"), 202);
        assert.equal(jobs.size, 3);
    });

    await t.test("conflicting delivery returns 409", async () => {
        const changed = JSON.stringify({ ...pr, number: 43 });
        assert.equal(await post(changed, "pull_request", undefined, "opened"), 409);
        assert.equal(jobs.get("opened").number, 42);
    });

    await t.test("disconnect during commit still blocks enqueue drain", async t => {
        const started = Promise.withResolvers();
        const commit = Promise.withResolvers();
        t.mock.method(connection, "commit", () => {
            started.resolve();
            return commit.promise;
        });
        const controller = new AbortController();
        const request = realFetch(base + "/webhooks/github", {
            method: "POST", body, signal: controller.signal,
            headers: {
                "Content-Type": "application/json", "X-GitHub-Event": "pull_request",
                "X-GitHub-Delivery": "disconnect", "X-Hub-Signature-256": sign(body)
            }
        });
        await started.promise;
        controller.abort();
        await assert.rejects(request, { name: "AbortError" });
        let drained = false;
        const done = drainEnqueues().then(() => { drained = true; });
        await flush();
        assert.equal(drained, false);
        commit.resolve();
        await done;
        assert.equal(drained, true);
    });

    await t.test("late commit rejection returns 503 without leaking driver details", async t => {
        const log = t.mock.method(console, "error", () => {});
        t.mock.method(connection, "commit", async () => {
            await new Promise(resolve => setTimeout(resolve, 20));
            throw new Error("private SQL parameters");
        });
        assert.equal(await post(body, "pull_request"), 503);
        assert.deepEqual(log.mock.calls[0].arguments, [
            "Review enqueue failed", { delivery: "test-1", number: 42 }
        ]);
    });
    assert.equal(external.mock.callCount(), 0);
});
