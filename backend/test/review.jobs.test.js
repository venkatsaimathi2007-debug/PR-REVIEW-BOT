import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { closePool } from "../src/database/pool.js";
import {
    enqueueReviewJob, getReviewJobStatus, claimReviewJob, DeliveryConflictError,
    finishReviewJob, recoverExpiredJob, StaleClaimError
} from "../src/services/review.jobs.js";

const input = {
    delivery: "delivery-9", repositoryId: "18446744073709551615", fullName: "org/demo",
    number: 42, headSha: "a".repeat(40), baseSha: "b".repeat(40)
};
const id = "9007199254740993";
const job = { ...input, id, status: "pending", attemptCount: 0, maxAttempts: 3 };
const duplicate = Object.assign(new Error("private"), { code: "ER_DUP_ENTRY" });

function setup(t, ...responses) {
    Object.assign(process.env, {
        DB_HOST: "mock", DB_PORT: "3306", DB_USER: "test", DB_PASSWORD: "test",
        DB_NAME: "test", DB_CONNECTION_LIMIT: "2"
    });
    const events = [];
    const queries = [];
    const connection = {
        beginTransaction: async () => events.push("begin"),
        execute: async (sql, params) => {
            events.push(sql.split(" ")[0]);
            queries.push({ sql, params });
            const response = responses.shift();
            if (response instanceof Error) throw response;
            return [response];
        },
        commit: async () => events.push("commit"),
        rollback: async () => events.push("rollback"),
        release: () => events.push("release"),
        destroy: () => events.push("destroy")
    };
    const pool = { getConnection: async () => connection, end: async () => {} };
    t.mock.method(mysql, "createPool", () => pool);
    t.after(closePool);
    return { events, queries, connection, pool };
}

test("enqueue binds only validated metadata and preserves unsigned IDs", async t => {
    const { events, queries } = setup(t, { insertId: 1 }, [job]);
    const result = await enqueueReviewJob({
        ...input, headSha: input.headSha.toUpperCase(), payload: "private", token: "secret"
    });
    assert.deepEqual(result, { id, status: "pending", duplicate: false });
    assert.deepEqual(events, ["begin", "INSERT", "SELECT", "commit", "release"]);
    assert.deepEqual(queries[0].params, Object.values(input));
    assert.deepEqual(queries[1].params, [input.delivery]);
    for (const { sql, params } of queries) {
        assert.equal(sql.match(/\?/g).length, params.length);
        assert.doesNotMatch(sql, /delivery-9|org\/demo|private|secret|18446744073709551615/);
    }
});

test("duplicate preserves existing identity and state without updates", async t => {
    const { events, queries } = setup(t, duplicate, [{ ...job, status: "completed" }]);
    assert.deepEqual(await enqueueReviewJob(input), { id, status: "completed", duplicate: true });
    assert.deepEqual(events, ["begin", "INSERT", "SELECT", "commit", "release"]);
    assert.doesNotMatch(queries[0].sql, /UPDATE|REPLACE/i);
});

test("conflicting delivery rolls back", async t => {
    const { events } = setup(t, duplicate, [job]);
    await assert.rejects(enqueueReviewJob({ ...input, baseSha: input.headSha }), DeliveryConflictError);
    assert.deepEqual(events.slice(-2), ["rollback", "release"]);
});

test("invalid metadata and imprecise IDs never reach SQL", async t => {
    const { events } = setup(t);
    for (const change of [
        { repositoryId: Number(id) }, { repositoryId: "18446744073709551616" },
        { fullName: "org/.." }, { delivery: "x'" }, { baseSha: null }, { number: 4294967296 }
    ]) await assert.rejects(enqueueReviewJob({ ...input, ...change }), TypeError);
    await assert.rejects(getReviewJobStatus(Number(id)), TypeError);
    assert.deepEqual(events, []);
});

test("status lookup binds a decimal string and returns null for missing jobs", async t => {
    const status = { id, status: "failed", lastErrorCode: "SOURCE_ERROR" };
    const { queries } = setup(t, [status], []);
    assert.deepEqual(await getReviewJobStatus(id), status);
    assert.deepEqual(queries[0].params, [id]);
    assert.doesNotMatch(queries[0].sql, /claim_token/);
    assert.equal(await getReviewJobStatus(7), null);
});

test("claim locks before updating and commits a fresh token and bounded lease", async t => {
    const leaseExpiresAt = new Date();
    const responses = [[job], { affectedRows: 1 }, [{ leaseExpiresAt }]];
    const { events, queries } = setup(t, ...responses, ...responses);
    const claim = await claimReviewJob();
    assert.deepEqual(events, ["begin", "SELECT", "UPDATE", "SELECT", "commit", "release"]);
    assert.match(queries[0].sql, /schedulable = 1 AND available_at <= CURRENT_TIMESTAMP/);
    assert.match(queries[0].sql, /attempt_count < max_attempts/);
    assert.match(queries[0].sql, /ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED/);
    assert.match(queries[1].sql, /status = 'processing', attempt_count = attempt_count \+ 1/);
    assert.match(queries[1].sql, /TIMESTAMPADD\(SECOND, \?, CURRENT_TIMESTAMP/);
    assert.deepEqual(queries[1].params, [claim.claimToken, 60, id]);
    assert.deepEqual(queries[2].params, [claim.claimToken]);
    assert.equal(claim.attemptCount, 1);
    assert.equal(claim.status, "processing");
    assert.equal(claim.leaseExpiresAt, leaseExpiresAt);
    assert.match(claim.claimToken, /^[a-f0-9-]{36}$/);
    assert.notEqual((await claimReviewJob()).claimToken, claim.claimToken);
});

test("empty claim commits without writing", async t => {
    const { events } = setup(t, []);
    assert.equal(await claimReviewJob(), null);
    assert.deepEqual(events, ["begin", "SELECT", "commit", "release"]);
});

test("claim update failure rolls back and hides driver details", async t => {
    const { events } = setup(t, [job], new Error("private"));
    await assert.rejects(claimReviewJob(), { message: "Review job database operation failed" });
    assert.deepEqual(events, ["begin", "SELECT", "UPDATE", "rollback", "release"]);
});

test("failed rollback discards connection", async t => {
    const { events, connection } = setup(t, new Error("private"));
    connection.rollback = async () => { throw new Error("private"); };
    await assert.rejects(enqueueReviewJob(input), /database operation failed/);
    assert.deepEqual(events, ["begin", "INSERT", "destroy"]);
});

test("deadline destroys a stalled transaction", async t => {
    const { events, connection } = setup(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const started = Promise.withResolvers();
    connection.execute = () => {
        started.resolve();
        return new Promise(() => {});
    };
    const result = assert.rejects(claimReviewJob(), /database operation failed/);
    await started.promise;
    t.mock.timers.tick(5000);
    await result;
    assert.deepEqual(events, ["begin", "destroy"]);
});

test("late acquisition releases without executing SQL", async t => {
    const { events, pool, connection } = setup(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const pending = Promise.withResolvers();
    pool.getConnection = () => pending.promise;
    const result = assert.rejects(claimReviewJob(), /database operation failed/);
    t.mock.timers.tick(5000);
    await result;
    pending.resolve(connection);
    await pending.promise;
    assert.deepEqual(events, ["release"]);
});

const active = { ...job, status: "processing", attemptCount: 1, claimToken: "owned" };
const outcome = {
    baseSha: input.baseSha, summary: { reviewed: 1, failed: 0 },
    findings: [{ ruleId: "rule", severity: "LOW", filename: "a.js", lineNumber: 2,
        message: "demo", suggestion: "demo" }]
};
const writes = [{}, [{ id: "1" }], {}, [{ id: "2" }], {}, [{ id: "3" }]];
const updated = { affectedRows: 1 };

test("review, findings and guarded completion share one transaction", async t => {
    const { queries, events } = setup(t, [active], ...writes, {}, updated);
    await finishReviewJob(active, outcome);
    assert.match(queries[0].sql, /claim_token = \? AND lease_expires_at > CURRENT_TIMESTAMP\(3\) FOR UPDATE/);
    assert.deepEqual(queries[0].params, [id, "owned"]);
    assert.match(queries[5].sql, /review_job_id/);
    assert.equal(queries[5].params.at(-1), id);
    assert.match(queries[7].sql, /INSERT INTO findings/);
    assert.match(queries[8].sql, /lease_expires_at > CURRENT_TIMESTAMP/);
    assert.deepEqual(queries[8].params, ["completed", null, id, "owned"]);
    assert.deepEqual(events.slice(-3), ["UPDATE", "commit", "release"]);
    assert.equal(events.filter(e => e === "begin").length, 1);
});

test("stale or already completed execution cannot insert", async t => {
    const { events } = setup(t, []);
    await assert.rejects(finishReviewJob(active, outcome), StaleClaimError);
    assert.deepEqual(events, ["begin", "SELECT", "rollback", "release"]);
});

test("lease expiring during findings rolls back the review", async t => {
    const { events } = setup(t, [active], ...writes, {}, { affectedRows: 0 });
    await assert.rejects(finishReviewJob(active, outcome), StaleClaimError);
    assert.deepEqual(events.slice(-3), ["UPDATE", "rollback", "release"]);
});

test("failed findings roll back without a terminal update", async t => {
    const { events } = setup(t, [active], ...writes, new Error("private"));
    await assert.rejects(finishReviewJob(active, outcome), /database operation failed/);
    assert.deepEqual(events.slice(-3), ["INSERT", "rollback", "release"]);
});

test("retry uses database time and inserts no review", async t => {
    const { events, queries } = setup(t, [active], updated);
    await finishReviewJob(active, null, { code: "RATE_LIMIT", retry: true, retryAfter: 90, retryAt: 1900000000 });
    assert.match(queries[1].sql, /UNIX_TIMESTAMP\(CURRENT_TIMESTAMP/);
    assert.deepEqual(queries[1].params, ["RATE_LIMIT", 90, 1900000000, id, "owned"]);
    assert.deepEqual(events, ["begin", "SELECT", "UPDATE", "commit", "release"]);
});

test("locked attempt count overrides caller and persists terminal partial", async t => {
    const { queries } = setup(t, [{ ...active, attemptCount: 3 }], ...writes, {}, updated);
    await finishReviewJob(active, outcome, { retry: true, code: "private!" });
    assert.equal(queries[5].params[4], "partial");
    assert.deepEqual(queries.at(-1).params, ["completed", "REVIEW_FAILED", id, "owned"]);
});

test("expired leases requeue or fail atomically at maximum attempts", async t => {
    const { queries } = setup(t, [active], updated, [{ ...active, attemptCount: 3 }], ...writes, updated);
    await recoverExpiredJob();
    assert.match(queries[0].sql, /lease_expires_at <= CURRENT_TIMESTAMP/);
    assert.match(queries[0].sql, /LIMIT 1 FOR UPDATE SKIP LOCKED/);
    assert.match(queries[1].sql, /retry_wait/);
    await recoverExpiredJob();
    assert.equal(queries[7].params[4], "failed");
    assert.deepEqual(queries.at(-1).params, ["failed", "LEASE_EXPIRED", id, "owned"]);
});
