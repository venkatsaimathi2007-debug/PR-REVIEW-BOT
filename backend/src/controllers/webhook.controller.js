import { DeliveryConflictError, enqueueReviewJob } from "../services/review.jobs.js";

// An HTTP client can disconnect while its transaction is still committing.
const pending = new Set();

export async function drainEnqueues() {
    await Promise.allSettled(pending);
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

    const job = enqueueReviewJob({
        delivery, repositoryId: repository.id, fullName, number,
        headSha: req.body.pull_request?.head?.sha,
        baseSha: req.body.pull_request?.base?.sha
    });
    pending.add(job);
    try {
        await job;
    } catch (error) {
        if (error instanceof TypeError) return res.sendStatus(400);
        if (error instanceof DeliveryConflictError) return res.sendStatus(409);
        console.error("Review enqueue failed", { delivery, number });
        return res.sendStatus(503);
    } finally {
        pending.delete(job);
    }
    return res.sendStatus(202);
};
