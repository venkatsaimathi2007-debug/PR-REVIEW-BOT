// Run explicitly with node --test integration/mysql.js. No dotenv or production defaults.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { integrationPool } from "./mysql-pool.js";
import {
    enqueueReviewJob, claimReviewJob, finishReviewJob, recoverExpiredJob, StaleClaimError
} from "../src/services/review.jobs.js";

test("isolated MySQL queue concurrency and atomic persistence", {
    skip: process.env.RUN_MYSQL_TESTS !== "1"
}, async t => {
    const pool = await integrationPool(t, process.env);
    const [[schema]] = await pool.query("SELECT DATABASE() AS db");
    assert.equal(schema.db, process.env.TEST_DB_NAME);
    const [tables] = await pool.query("SHOW TABLES");
    assert.equal(tables.length, 0, "Use a fresh empty test schema");
    for (const file of ["001_initial_schema", "002_review_jobs", "003_queued_reviews"]) {
        const sql = await readFile(new URL("../migrations/" + file + ".sql", import.meta.url), "utf8");
        for (const statement of sql.split(";")) {
            if (statement.trim()) await pool.query(statement);
        }
    }

    const input = {
        delivery: "delivery-1", repositoryId: "18446744073709551615", fullName: "org/demo",
        number: 1, headSha: "a".repeat(40), baseSha: "b".repeat(40)
    };
    const deliveries = await Promise.all([enqueueReviewJob(input), enqueueReviewJob(input)]);
    assert.equal(deliveries[0].id, deliveries[1].id);
    assert.equal(deliveries.filter(row => row.duplicate).length, 1);
    const claims = await Promise.all([claimReviewJob(), claimReviewJob()]);
    assert.equal(claims.filter(Boolean).length, 1);
    const old = claims.find(Boolean);
    assert.equal(old.repositoryId, input.repositoryId);
    const result = {
        baseSha: input.baseSha, summary: { reviewed: 1, failed: 0 },
        findings: [{ ruleId: "demo", severity: "LOW", filename: "file.js", lineNumber: 1,
            message: "demo", suggestion: "demo" }]
    };
    await pool.query("UPDATE review_jobs SET lease_expires_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [old.id]);
    await assert.rejects(finishReviewJob(old, result), StaleClaimError);
    assert.equal(await recoverExpiredJob(), true);
    await pool.query("UPDATE review_jobs SET available_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [old.id]);
    const current = await claimReviewJob();
    assert.notEqual(current.claimToken, old.claimToken);
    await assert.rejects(finishReviewJob(old, result), StaleClaimError);

    async function snapshot() {
        const [[row]] = await pool.query(
            `SELECT status, (SELECT COUNT(*) FROM reviews) AS reviews,
                (SELECT COUNT(*) FROM findings) AS findings FROM review_jobs`
        );
        return [row.status, Number(row.reviews), Number(row.findings)];
    }
    // Force a CHECK failure after the review insert.
    await assert.rejects(finishReviewJob(current, {
        ...result, findings: [{ ...result.findings[0], lineNumber: 0 }]
    }), /database operation failed/);
    assert.deepEqual(await snapshot(), ["processing", 0, 0]);
    const outcomes = await Promise.allSettled([
        finishReviewJob(current, result), finishReviewJob(current, result)
    ]);
    assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 1);
    assert.ok(outcomes.some(item => item.reason instanceof StaleClaimError));
    assert.deepEqual(await snapshot(), ["completed", 1, 1]);
    const [[review]] = await pool.query("SELECT review_job_id AS jobId FROM reviews");
    assert.equal(review.jobId, current.id);
});
