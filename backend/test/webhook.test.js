import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import app from "../src/app.js";

test("GitHub webhook and health endpoint", async (t) => {
    const secret = randomBytes(32).toString("hex");
    const server = app.listen(0, "127.0.0.1");
    t.after(() => {
        delete process.env.GITHUB_WEBHOOK_SECRET;
        server.close();
    });
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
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
        ["formatted pull request", 200, body, "pull_request"],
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
});
