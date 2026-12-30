import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { closePool } from "../src/database/pool.js";
import { persistReview } from "../src/services/review.persistence.js";

const finding = {
    ruleId: "no-console", filename: "a'file.js", severity: "LOW", lineNumber: 3,
    message: "don't log", suggestion: "remove", code: "private source"
};
const review = {
    repositoryId: "18446744073709551615", fullName: "org/demo", number: 9,
    headSha: "a".repeat(40), baseSha: "b".repeat(40), delivery: "delivery-1",
    status: "partial", findings: [finding],
    summary: {
        changed: 7, reviewable: 5, reviewed: 1, skipped: 1, failed: 5,
        failures: { missing: 1, source: 1, analysis: 1, mapping: 1, limit: 1 }
    }
};

function setup(t) {
    Object.assign(process.env, {
        DB_HOST: "mock", DB_PORT: "3306", DB_USER: "test", DB_PASSWORD: "test",
        DB_NAME: "test", DB_CONNECTION_LIMIT: "2"
    });
    const calls = [];
    const ids = ["9007199254740993", "9007199254740995", "18446744073709551614"];
    const connection = {
        beginTransaction: async () => calls.push("begin"),
        execute: async (sql, params) => {
            if (sql.startsWith("SELECT CAST(LAST_INSERT_ID() AS CHAR)")) return [[{ id: ids.shift() }]];
            calls.push({ sql, params });
        },
        commit: async () => calls.push("commit"),
        rollback: async () => calls.push("rollback"),
        release: () => calls.push("release"),
        destroy: () => calls.push("destroy")
    };
    const pool = { getConnection: async () => connection, end: async () => {} };
    t.mock.method(mysql, "createPool", () => pool);
    t.after(closePool);
    return { calls, connection, pool };
}

test("binds all fields, preserves large IDs and commits before release", async t => {
    const { calls } = setup(t);
    await persistReview(review);
    const [begin, repo, pr, run, row] = calls;
    assert.equal(begin, "begin");
    assert.deepEqual(calls.slice(5), ["commit", "release"]);
    for (const { sql, params } of [repo, pr, run, row]) {
        assert.equal(sql.match(/\?/g).length, params.length);
        assert.doesNotMatch(sql, /org\/demo|delivery-1|a'file|don't log|private source/);
    }
    for (const { sql } of [repo, pr]) assert.match(sql, /ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID\(id\)/);
    assert.deepEqual(repo.params, [review.repositoryId, "org/demo", "org/demo"]);
    assert.deepEqual(pr.params, ["9007199254740993", 9]);
    assert.deepEqual(run.params, ["9007199254740995", review.headSha, review.baseSha,
        review.delivery, "partial", 7, 5, 1, 1, 5, 1, 1, 1, 1, 1, 1]);
    assert.deepEqual(row.params, ["18446744073709551614", "no-console", "LOW",
        "a'file.js", 3, null, "don't log", "remove"]);
});

test("zero findings still commits the execution", async t => {
    const { calls } = setup(t);
    await persistReview({ ...review, status: "completed", summary: { failed: 0 }, findings: [] });
    assert.equal(calls[3].params.at(-1), 0);
    assert.deepEqual(calls.slice(4), ["commit", "release"]);
});

test("later finding batch failure rolls back the whole transaction", async t => {
    const { calls, connection } = setup(t);
    const execute = connection.execute;
    connection.execute = async (sql, params) => {
        if (sql.includes("INTO findings") && params.length === 8) throw new Error("private");
        return execute(sql, params);
    };
    await assert.rejects(persistReview({ ...review, findings: Array(101).fill(finding) }),
        { message: "Review persistence failed" });
    assert.equal(calls[4].params.length, 800);
    assert.deepEqual(calls.slice(5), ["rollback", "release"]);
});

test("rollback failure discards the connection", async t => {
    const { calls, connection } = setup(t);
    connection.commit = connection.rollback = async () => { throw new Error("private"); };
    await assert.rejects(persistReview(review), /Review persistence failed/);
    assert.deepEqual(calls.slice(-2), ["destroy", "release"]);
});

test("deadline discards a stalled transaction", async t => {
    const { calls, connection } = setup(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const started = Promise.withResolvers();
    connection.execute = () => {
        started.resolve();
        return new Promise(() => {});
    };
    const result = assert.rejects(persistReview(review), /Review persistence failed/);
    await started.promise;
    t.mock.timers.tick(5000);
    await result;
    assert.deepEqual(calls, ["begin", "destroy", "release"]);
});

test("late pool acquisition releases without starting a transaction", async t => {
    const { calls, connection, pool } = setup(t);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const pending = Promise.withResolvers();
    pool.getConnection = () => pending.promise;
    const result = assert.rejects(persistReview(review), /Review persistence failed/);
    t.mock.timers.tick(5000);
    await result;
    pending.resolve(connection);
    await pending.promise;
    assert.deepEqual(calls, ["release"]);
});
