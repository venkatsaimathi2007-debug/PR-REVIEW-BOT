import { reviewPullRequest } from "../review/pull-request.review.js";
import {
    claimReviewJob, recoverExpiredJob, finishReviewJob, QueueDatabaseError, StaleClaimError
} from "./review.jobs.js";
import { classifyFailure } from "./review.retry.js";

export async function processReviewJob(job, {
    review = reviewPullRequest, finish = finishReviewJob, signal
} = {}) {
    let result;
    let failure;
    try {
        result = await review(job.fullName, job.number, job.headSha, job.baseSha);
        if (result.baseSha !== job.baseSha) {
            result = null;
            failure = { code: "OBSOLETE_REVISION" };
        } else if (result.sourceError) {
            failure = classifyFailure(result.sourceError);
        } else if (result.summary.failed) {
            failure = { code: "REVIEW_FAILED" };
        }
    } catch (error) {
        failure = classifyFailure(error);
    }

    if (signal?.aborted) return;
    try {
        await finish(job, result, failure);
    } catch (error) {
        if (!(error instanceof QueueDatabaseError)) throw error;
        if (signal?.aborted) return;
        // An uncertain commit is fenced by the same token. Preserve a final result
        // on the last attempt. A second outage leaves recovery to the lease.
        if (job.attemptCount >= job.maxAttempts || (failure && !failure.retry)) {
            await finish(job, result, failure);
        } else {
            await finish(job, null, failure ?? { code: "DATABASE", retry: true });
        }
    }
}

export function createReviewWorker({
    intervalMs = 1000, shutdownMs = 20000,
    recover = recoverExpiredJob, claim = claimReviewJob, processJob = processReviewJob
} = {}) {
    for (const value of [intervalMs, shutdownMs]) {
        if (!Number.isInteger(value) || value < 1 || value > 2147483647) {
            throw new RangeError("Invalid worker timer");
        }
    }
    let running = false;
    let timer;
    let active;
    let stopping;
    let controller;
    let databaseWork;

    function track(operation) {
        databaseWork = operation;
        return operation;
    }

    async function poll(signal) {
        try {
            await track(recover());
            if (!running || signal.aborted) return;
            const job = await track(claim());
            if (job && !signal.aborted) {
                await processJob(job, { signal, finish: (...args) => track(finishReviewJob(...args)) });
            }
        } catch (error) {
            if (!(error instanceof StaleClaimError)) console.error("Review worker cycle failed");
        } finally {
            if (running && !signal.aborted) timer = setTimeout(run, intervalMs);
        }
    }

    function run() {
        active = poll(controller.signal);
    }

    function start() {
        if (running || stopping) return;
        controller = new AbortController();
        running = true;
        run();
    }

    function stop() {
        if (stopping) return stopping;
        if (!running) return Promise.resolve();
        running = false;
        clearTimeout(timer);
        const deadline = new Promise(resolve => {
            timer = setTimeout(() => {
                controller.abort();
                resolve();
            }, shutdownMs);
        });
        // Drain any already-issued database operation (it has its own 5s budget)
        // before the caller closes the shared pool.
        stopping = Promise.race([active, deadline]).then(async () => {
            await Promise.allSettled([databaseWork]);
        }).finally(() => {
            clearTimeout(timer);
            stopping = undefined;
        });
        return stopping;
    }

    return { start, stop };
}
