import { getPool } from "../database/pool.js";

export async function writeReview(execute, review, jobId = null) {
    const { repositoryId, fullName, number, headSha, baseSha, delivery, status, findings } = review;
    const summary = review.summary ?? {};
    const failures = summary.failures ?? {};

    // LAST_INSERT_ID is connection-local. Cast before mysql2 decodes unsigned BIGINTs.
    async function insert(sql, params) {
        await execute(sql, params);
        const [[row]] = await execute("SELECT CAST(LAST_INSERT_ID() AS CHAR) AS id", []);
        return row.id;
    }

    const repoId = await insert(
        `INSERT INTO repositories (github_repository_id, full_name) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), full_name = ?`,
        [repositoryId, fullName, fullName]
    );
    const prId = await insert(
        `INSERT INTO pull_requests (repository_id, pr_number) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
        [repoId, number]
    );
    const reviewId = await insert(
        `INSERT INTO reviews (pull_request_id, head_sha, base_sha, delivery_id, status,
            files_changed, files_reviewable, files_reviewed, files_skipped, files_failed,
            failures_missing, failures_source, failures_analysis, failures_mapping,
            failures_limit, finding_count${jobId === null ? "" : ", review_job_id"})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${jobId === null ? "" : ", ?"})`,
        [prId, headSha, baseSha, delivery, status,
            summary.changed ?? 0, summary.reviewable ?? 0, summary.reviewed ?? 0,
            summary.skipped ?? 0, summary.failed ?? 0, failures.missing ?? 0,
            failures.source ?? 0, failures.analysis ?? 0, failures.mapping ?? 0,
            failures.limit ?? 0, findings.length, ...(jobId === null ? [] : [jobId])]
    );

    for (let i = 0; i < findings.length; i += 100) {
        const batch = findings.slice(i, i + 100);
        const placeholders = batch.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
        await execute(
            `INSERT INTO findings (review_id, rule_id, severity, filename, line_number,
                column_number, message, suggestion) VALUES ${placeholders}`,
            batch.flatMap(f => [reviewId, f.ruleId, f.severity, f.filename,
                f.lineNumber, f.column ?? null, f.message, f.suggestion])
        );
    }
}

export async function persistReview(review) {
    let connection;
    let expired = false;
    let timer;
    // One budget includes acquisition, all batches, commit and error cleanup.
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            expired = true;
            reject(new Error("Database deadline exceeded"));
        }, 5000);
    });
    const bounded = operation => Promise.race([operation, deadline]);

    try {
        await bounded(getPool().getConnection().then(acquired => {
            if (expired) acquired.release();
            else connection = acquired;
        }));
        await bounded(connection.beginTransaction());
        await writeReview((sql, params) => bounded(connection.execute(sql, params)), review);
        await bounded(connection.commit());
    } catch {
        if (connection) {
            try {
                // A timed-out command may still be running. Disconnect to abort the session.
                if (expired) connection.destroy();
                else await bounded(connection.rollback());
            } catch {
                connection.destroy();
            }
        }
        throw new Error("Review persistence failed");
    } finally {
        clearTimeout(timer);
        connection?.release();
    }
}
