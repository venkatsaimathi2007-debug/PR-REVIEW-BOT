import { randomUUID } from "node:crypto";
import { getPool } from "../database/pool.js";
import { isSha } from "./github.service.js";
import { writeReview } from "./review.persistence.js";
import { retrySeconds } from "./review.retry.js";

export class StaleClaimError extends Error {}
export class QueueDatabaseError extends Error {}

const leaseSeconds = 60;

export class DeliveryConflictError extends Error {
    constructor() {
        super("Delivery metadata conflict");
    }
}

function positiveId(value) {
    if (typeof value === "number" && Number.isSafeInteger(value)) value = String(value);
    if (typeof value !== "string" || !/^[1-9]\d{0,19}$/.test(value) ||
        BigInt(value) > 18446744073709551615n) {
        throw new TypeError("Invalid ID");
    }
    return value;
}

function metadata({ delivery, repositoryId, fullName, number, headSha, baseSha }) {
    if (typeof delivery !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(delivery) ||
        typeof fullName !== "string" || !/^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/.test(fullName) ||
        /\/\.{1,2}$/.test(fullName) || !Number.isInteger(number) || number < 1 ||
        number > 4294967295 || !isSha(headSha) || !isSha(baseSha)) {
        throw new TypeError("Invalid review job metadata");
    }
    return {
        delivery, repositoryId: positiveId(repositoryId), fullName, number,
        headSha: headSha.toLowerCase(), baseSha: baseSha.toLowerCase()
    };
}

// A single budget covers acquisition, every statement and transaction cleanup.
async function transaction(work) {
    let connection;
    let expired = false;
    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            expired = true;
            reject(new Error("Queue deadline exceeded"));
        }, 5000);
    });
    const bounded = operation => Promise.race([operation, deadline]);
    try {
        await bounded(getPool().getConnection().then(acquired => {
            if (expired) acquired.release();
            else connection = acquired;
        }));
        await bounded(connection.beginTransaction());
        const result = await work((sql, params) => bounded(connection.execute(sql, params)));
        await bounded(connection.commit());
        return result;
    } catch (error) {
        if (connection && !expired) {
            try {
                await bounded(connection.rollback());
            } catch {
                connection.destroy();
                connection = undefined;
            }
        }
        if (error instanceof DeliveryConflictError || error instanceof StaleClaimError) throw error;
        throw new QueueDatabaseError("Review job database operation failed");
    } finally {
        clearTimeout(timer);
        if (expired) connection?.destroy();
        else connection?.release();
    }
}

const jobFields = `CAST(id AS CHAR) AS id, delivery_id AS delivery,
    CAST(github_repository_id AS CHAR) AS repositoryId, full_name AS fullName,
    pr_number AS number, head_sha AS headSha, base_sha AS baseSha, status,
    attempt_count AS attemptCount, max_attempts AS maxAttempts`;

export async function enqueueReviewJob(input) {
    const job = metadata(input);
    return transaction(async execute => {
        let duplicate = false;
        try {
            await execute(
                `INSERT INTO review_jobs
                 (delivery_id, github_repository_id, full_name, pr_number, head_sha, base_sha)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [job.delivery, job.repositoryId, job.fullName, job.number, job.headSha, job.baseSha]
            );
        } catch (error) {
            if (error.code !== "ER_DUP_ENTRY") throw error;
            duplicate = true;
        }
        // Read by unique key on both paths, avoiding mysql2's numeric insertId.
        const [[row]] = await execute(
            `SELECT ${jobFields} FROM review_jobs WHERE delivery_id = ? FOR SHARE`, [job.delivery]
        );
        if (!row) throw new Error("Missing delivery");
        if (Object.keys(job).some(key => row[key] !== job[key])) throw new DeliveryConflictError();
        return { id: row.id, status: row.status, duplicate };
    });
}

export async function getReviewJobStatus(jobId) {
    const id = positiveId(jobId);
    return transaction(async execute => {
        const [[row]] = await execute(
            `SELECT CAST(id AS CHAR) AS id, status, attempt_count AS attemptCount,
                    max_attempts AS maxAttempts, available_at AS availableAt,
                    lease_expires_at AS leaseExpiresAt, last_error_code AS lastErrorCode
             FROM review_jobs WHERE id = CAST(? AS UNSIGNED)`, [id]
        );
        return row ?? null;
    });
}

export async function claimReviewJob() {
    return transaction(async execute => {
        const [[job]] = await execute(
            `SELECT ${jobFields} FROM review_jobs
             WHERE schedulable = 1 AND available_at <= CURRENT_TIMESTAMP(3)
               AND attempt_count < max_attempts
             ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`, []
        );
        if (!job) return null;

        const claimToken = randomUUID();
        const [result] = await execute(
            `UPDATE review_jobs SET status = 'processing', attempt_count = attempt_count + 1,
                    claim_token = ?, lease_expires_at = TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3))
             WHERE id = CAST(? AS UNSIGNED)`, [claimToken, leaseSeconds, job.id]
        );
        if (result.affectedRows !== 1) throw new Error("Claim failed");
        const [[lease]] = await execute(
            `SELECT lease_expires_at AS leaseExpiresAt FROM review_jobs WHERE claim_token = ?`,
            [claimToken]
        );
        return {
            ...job, status: "processing", attemptCount: job.attemptCount + 1,
            claimToken, leaseExpiresAt: lease.leaseExpiresAt
        };
    });
}

const activeClaim = `id = CAST(? AS UNSIGNED) AND status = 'processing'
    AND claim_token = ? AND lease_expires_at > CURRENT_TIMESTAMP(3)`;
const expiredClaim = `status = 'processing' AND lease_expires_at <= CURRENT_TIMESTAMP(3)`;
const errorCodes = new Set(["NETWORK", "RATE_LIMIT", "GITHUB_TRANSIENT", "GITHUB_REJECTED",
    "CAPACITY", "OBSOLETE_REVISION", "REVIEW_FAILED", "DATABASE", "LEASE_EXPIRED"]);

async function settle(execute, job, result, failure, guard, params) {
    const code = failure ? (errorCodes.has(failure.code) ? failure.code : "REVIEW_FAILED") : null;
    let update;
    if (failure?.retry && job.attemptCount < job.maxAttempts) {
        const delay = Math.max(retrySeconds(job.attemptCount), failure.retryAfter || 0);
        const retryAt = Math.min(2147483646, Math.max(0, failure.retryAt || 0));
        [update] = await execute(
            `UPDATE review_jobs SET status = 'retry_wait', claim_token = NULL, lease_expires_at = NULL,
                last_error_code = ?, available_at = FROM_UNIXTIME(GREATEST(
                    LEAST(2147483646, UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) + ?), ?))
             WHERE ${guard} AND attempt_count < max_attempts`,
            [code, delay, retryAt, ...params]
        );
    } else {
        const status = failure ? (result?.summary.reviewed ? "partial" : "failed") : "completed";
        await writeReview(execute, {
            ...job, status, summary: result?.summary, findings: result?.findings ?? []
        }, job.id);
        // Recheck the clock after writing findings. Lost ownership rolls back all inserts.
        [update] = await execute(
            `UPDATE review_jobs SET status = ?, claim_token = NULL, lease_expires_at = NULL,
                last_error_code = ? WHERE ${guard}`,
            [status === "failed" ? "failed" : "completed", code, ...params]
        );
    }
    if (update.affectedRows !== 1) throw new StaleClaimError("Inactive review claim");
}

export async function finishReviewJob(claim, result, failure) {
    if (typeof claim.claimToken !== "string" || !claim.claimToken || claim.claimToken.trim() !== claim.claimToken) {
        throw new StaleClaimError("Invalid claim token");
    }
    const params = [positiveId(claim.id), claim.claimToken];
    return transaction(async execute => {
        const [[job]] = await execute(
            `SELECT ${jobFields} FROM review_jobs WHERE ${activeClaim} FOR UPDATE`, params
        );
        if (!job) throw new StaleClaimError("Inactive review claim");
        if (claim.headSha !== job.headSha || claim.baseSha !== job.baseSha ||
            (result && result.baseSha !== job.baseSha)) {
            throw new StaleClaimError("Revision mismatch");
        }
        if (!result && !failure) throw new Error("Missing review outcome");
        if (!failure && result.summary.failed) failure = { code: "REVIEW_FAILED" };
        await settle(execute, job, result, failure, activeClaim, params);
    });
}

// Recover at most one expired row per poll, including crashes on the last attempt.
export async function recoverExpiredJob() {
    return transaction(async execute => {
        const [[job]] = await execute(
            `SELECT ${jobFields}, claim_token AS claimToken FROM review_jobs
             WHERE ${expiredClaim} ORDER BY lease_expires_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`, []
        );
        if (!job) return false;
        await settle(execute, job, null, { code: "LEASE_EXPIRED", retry: true },
            `${expiredClaim} AND id = CAST(? AS UNSIGNED) AND claim_token = ?`, [job.id, job.claimToken]);
        return true;
    });
}
