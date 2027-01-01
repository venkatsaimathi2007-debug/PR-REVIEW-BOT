import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { createReviewWorker, processReviewJob } from "../src/services/review.worker.js";
import { QueueDatabaseError, StaleClaimError } from "../src/services/review.jobs.js";
import { retrySeconds } from "../src/services/review.retry.js";

const job = {
    fullName: "org/demo", number: 8, headSha: "a".repeat(40), baseSha: "b".repeat(40),
    attemptCount: 1, maxAttempts: 3
};
const result = { baseSha: job.baseSha, summary: { failed: 0 }, findings: [] };

test("worker passes exact revisions to review before finishing", async t => {
    const review = t.mock.fn(async () => result);
    const finish = t.mock.fn();
    await processReviewJob(job, { review, finish });
    assert.deepEqual(review.mock.calls[0].arguments, ["org/demo", 8, job.headSha, job.baseSha]);
    assert.deepEqual(finish.mock.calls[0].arguments, [job, result, undefined]);
});

test("changed base is terminal before patches are requested", async t => {
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({
        head: { sha: job.headSha }, base: { sha: "c".repeat(40) }, changed_files: 1
    }));
    const finish = t.mock.fn();
    await processReviewJob(job, { finish });
    assert.equal(fetch.mock.callCount(), 1);
    assert.deepEqual(finish.mock.calls[0].arguments[2], { code: "OBSOLETE_REVISION" });
});

test("GitHub rate guidance survives wrapped pagination errors", async t => {
    const responses = [
        Response.json({ head: { sha: job.headSha }, base: { sha: job.baseSha }, changed_files: 1 }),
        new Response(null, { status: 403, headers: {
            "retry-after": "120", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900000000"
        } })
    ];
    t.mock.method(globalThis, "fetch", async () => responses.shift());
    const finish = t.mock.fn();
    await processReviewJob(job, { finish });
    assert.deepEqual(finish.mock.calls[0].arguments[2], {
        code: "RATE_LIMIT", retry: true, retryAfter: 120, retryAt: 1900000000
    });
});

test("transient errors retry, validation failures terminate without private details", async t => {
    for (const [error, code, retry] of [
        [Object.assign(new Error("private"), { code: "ECONNRESET" }), "NETWORK", true],
        [Object.assign(new Error("private"), { status: 503 }), "GITHUB_TRANSIENT", true],
        [new TypeError("private"), "REVIEW_FAILED", false]
    ]) {
        const finish = t.mock.fn();
        await processReviewJob(job, { review: async () => { throw error; }, finish });
        const failure = finish.mock.calls[0].arguments[2];
        assert.equal(failure.code, code);
        assert.equal(Boolean(failure.retry), retry);
        assert.doesNotMatch(JSON.stringify(failure), /private/);
    }
});

test("backoff doubles from five seconds and caps jitter", () => {
    assert.deepEqual([1, 2, 3, 30].map(n => retrySeconds(n, () => 0)), [5, 10, 20, 300]);
    assert.equal(retrySeconds(2, () => 0.999), 12);
});

test("uncertain commit reuses the token and stops on stale ownership", async () => {
    let calls = 0;
    const finish = async (claim, review, failure) => {
        assert.equal(claim, job);
        if (++calls === 1) throw new QueueDatabaseError();
        assert.equal(failure.code, "DATABASE");
        throw new StaleClaimError();
    };
    await assert.rejects(processReviewJob(job, { review: async () => result, finish }), StaleClaimError);
    assert.equal(calls, 2);
});

test("explicit polling waits after empty claims and stops cleanly", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const claim = t.mock.fn(async () => null);
    const processJob = t.mock.fn();
    const worker = createReviewWorker({ recover: async () => false, claim, processJob });
    assert.equal(claim.mock.callCount(), 0);
    worker.start();
    worker.start();
    await flush();
    t.mock.timers.tick(999);
    assert.equal(claim.mock.callCount(), 1);
    t.mock.timers.tick(1);
    await flush();
    await worker.stop();
    t.mock.timers.tick(5000);
    assert.equal(claim.mock.callCount(), 2);
    assert.equal(processJob.mock.callCount(), 0);
});

test("polls never overlap and shutdown waits for in-flight work", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const gate = Promise.withResolvers();
    const claim = t.mock.fn(async () => job);
    const worker = createReviewWorker({ recover: async () => false, claim, processJob: () => gate.promise });
    worker.start();
    await flush();
    t.mock.timers.tick(5000);
    let stopped = false;
    const stop = worker.stop().then(() => { stopped = true; });
    await flush();
    assert.equal(stopped, false);
    gate.resolve();
    await stop;
    assert.equal(claim.mock.callCount(), 1);
});

test("shutdown deadline prevents a late analysis from writing", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const gate = Promise.withResolvers();
    const finish = t.mock.fn();
    const worker = createReviewWorker({
        shutdownMs: 25, recover: async () => false, claim: async () => job,
        processJob: (claim, { signal }) => processReviewJob(claim, { signal, review: () => gate.promise, finish })
    });
    worker.start();
    await flush();
    const stop = worker.stop();
    t.mock.timers.tick(25);
    await stop;
    gate.resolve(result);
    await flush();
    assert.equal(finish.mock.callCount(), 0);
});
