import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { getPullRequest, getPullRequestFiles, getFileSource, isSha } from "../services/github.service.js";
import { filterJavaScriptFiles } from "../utils/file.utils.js";
import { classifyFailure } from "../services/review.retry.js";

function verifyRevision(pr, sha, base, count) {
    if (pr.head?.sha !== sha || !isSha(base) || pr.base?.sha !== base ||
        pr.changed_files !== count || !Number.isSafeInteger(count) || count < 0 || count > 300) {
        throw new Error("Stale or incomplete PR");
    }
}

let activeReviews = 0;

export async function reviewPullRequest(repository, number, sha, expectedBase) {
    if (!isSha(sha)) throw new Error("Invalid PR head");
    if (activeReviews >= 2) throw new Error("Review capacity reached");
    activeReviews++;
    try {
        return await processRevision(repository, number, sha, expectedBase);
    } finally {
        activeReviews--;
    }
}

async function processRevision(repository, number, sha, expectedBase) {
    const signal = AbortSignal.timeout(8000);
    const pr = await getPullRequest(repository, number, signal);
    const base = expectedBase ?? pr.base?.sha;
    verifyRevision(pr, sha, base, pr.changed_files);
    try {
        return await analyzeRevision(repository, number, sha, base, pr, signal, expectedBase !== undefined);
    } catch (cause) {
        // Keep only the initially verified revision when analysis cannot be trusted.
        const error = new Error("Stale or incomplete PR", { cause });
        error.revision = { baseSha: base, changed: pr.changed_files };
        throw error;
    }
}

async function analyzeRevision(repository, number, sha, base, pr, signal, queued) {
    const files = await getPullRequestFiles(...repository.split("/"), number, signal);
    if (new Set(files.map(file => file.filename)).size !== files.length) throw new Error("Duplicate files");
    verifyRevision(pr, sha, base, files.length);

    const candidates = filterJavaScriptFiles(files);
    const missing = files.filter(file => file.filename.endsWith(".js") && file.status !== "removed"
        && !candidates.includes(file) && file.additions !== 0).length;
    const failures = { missing, source: 0, analysis: 0, mapping: 0, limit: 0 };
    const findings = [];
    let reviewed = 0;
    let attempted = 0;
    let worker;
    let sourceError;
    try {
        for (const file of candidates) {
            if (file.additions === 0 && !/^\+/m.test(file.patch)) continue;
            if (++attempted > 10) {
                failures.limit++;
                continue;
            }
            let source;
            try {
                // Resolve fork commits through the base repository only.
                source = await getFileSource(repository, file.filename, sha, file.sha, signal);
            } catch (error) {
                signal.throwIfAborted();
                if (queued && classifyFailure(error).retry) {
                    sourceError = error;
                    if (error.rateLimited) throw error;
                }
                failures.source++;
                continue;
            }
            worker ??= new Worker(new URL("./eslint.worker.js", import.meta.url), {
                env: {}, execArgv: [],
                resourceLimits: { maxOldGenerationSizeMb: 128 }
            });
            const result = once(worker, "message", { signal });
            worker.postMessage([file.filename, source, file.patch, file.additions]);
            const [response] = await result;
            if (response.failure) failures[response.failure]++;
            else {
                reviewed++;
                findings.push(...response.findings);
            }
        }
    } finally {
        await worker?.terminate();
    }

    verifyRevision(await getPullRequest(repository, number, signal), sha, base, files.length);
    const failed = Object.values(failures).reduce((sum, n) => sum + n, 0);
    const summary = {
        changed: files.length, reviewable: candidates.length, reviewed,
        skipped: files.length - reviewed - failed, failed, failures, findings: findings.length
    };
    return { baseSha: base, summary, findings, ...(sourceError && { sourceError }) };
}
