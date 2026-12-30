import { reviewPullRequest } from "../review/pull-request.review.js";
import { isSha } from "../services/github.service.js";
import { persistReview } from "../services/review.persistence.js";

function validRepositoryId(id) {
    if (typeof id === "number") return Number.isSafeInteger(id) && id > 0;
    return typeof id === "string" && /^[1-9]\d{0,19}$/.test(id) &&
        BigInt(id) <= 18446744073709551615n;
}

export const handleGithubWebhook = async (req, res) => {
    const event = req.get("X-GitHub-Event");
    const delivery = req.get("X-GitHub-Delivery");

    if (
        !event ||
        !delivery ||
        !/^[a-zA-Z0-9-]{1,128}$/.test(delivery)
    ) {
        return res.sendStatus(400);
    }

    if (event === "ping") {
        console.info("GitHub webhook", { event, delivery });
        return res.sendStatus(200);
    }

    if (event !== "pull_request") {
        return res.sendStatus(204);
    }

    const { action, number, repository } = req.body ?? {};
    const fullName = repository?.full_name;

    if (
        typeof action !== "string" ||
        !/^[a-z_]{1,64}$/.test(action) ||
        !Number.isSafeInteger(number) ||
        number < 1 ||
        typeof fullName !== "string" ||
        !/^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/.test(fullName)
    ) {
        return res.sendStatus(400);
    }

    console.info("GitHub webhook", {
        event,
        delivery,
        action,
        number,
        fullName
    });

    const allowedActions = [
        "opened",
        "reopened",
        "synchronize"
    ];

    if (!allowedActions.includes(action)) {
        return res.sendStatus(204);
    }

    const sha = req.body.pull_request?.head?.sha;
    if (!isSha(sha) || !validRepositoryId(repository.id) || number > 4294967295) {
        return res.sendStatus(400);
    }

    let result;
    let status;
    try {
        result = await reviewPullRequest(fullName, number, sha);
        status = "completed";
        if (result.summary.failed) status = result.summary.reviewed ? "partial" : "failed";
    } catch (error) {
        console.error("PR review aborted", { delivery, number });
        const baseSha = error.revision?.baseSha ?? req.body.pull_request?.base?.sha;
        if (!isSha(baseSha)) return res.sendStatus(502);
        result = { baseSha, findings: [], summary: { changed: error.revision?.changed ?? 0 } };
        status = "failed";
    }

    try {
        await persistReview({
            repositoryId: String(repository.id), fullName, number, headSha: sha,
            delivery, status, ...result
        });
    } catch {
        console.error("Review persistence failed", { delivery, number });
        return res.sendStatus(503);
    }
    if (result.summary.failures) console.info("PR review", result.summary);
    return res.sendStatus(status === "completed" ? 200 : 502);
};
