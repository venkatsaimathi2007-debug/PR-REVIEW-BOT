import { reviewPullRequest } from "../review/pull-request.review.js";
import { isSha } from "../services/github.service.js";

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
    if (!isSha(sha)) return res.sendStatus(400);

    try {
        const { summary } = await reviewPullRequest(fullName, number, sha);
        console.info("PR review", summary);
        return res.sendStatus(summary.failed ? 502 : 200);
    } catch {
        console.error("PR review aborted", { delivery, number });
        return res.sendStatus(502);
    }
};
