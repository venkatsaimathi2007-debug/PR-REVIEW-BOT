
import { getPullRequestFiles } from "../services/github.service.js";
import { filterJavaScriptFiles } from "../utils/file.utils.js";
import { extractAddedLines } from "../utils/patch.utils.js";

export const handleGithubWebhook = async (req, res) => {
    const event = req.get("X-GitHub-Event");
    const delivery = req.get("X-GitHub-Delivery");

    if (!event || !delivery || !/^[a-zA-Z0-9-]{1,128}$/.test(delivery)) {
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
        typeof action !== "string" || !/^[a-z_]{1,64}$/.test(action) ||
        !Number.isSafeInteger(number) || number < 1 ||
        typeof fullName !== "string" || !/^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/.test(fullName)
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

    const allowedActions = ["opened", "reopened", "synchronize"];

    if (!allowedActions.includes(action)) {
        return res.sendStatus(204);
    }

    try {
        const [owner, repo] = fullName.split("/");

        const files = await getPullRequestFiles(owner, repo, number);

        const jsFiles = filterJavaScriptFiles(files);

        console.log("Total changed files:", files.length);
        console.log("Reviewable JavaScript files:", jsFiles.length);

        for (const file of jsFiles) {

            const addedLines = extractAddedLines(file.patch);

            if (addedLines.length === 0) {
                continue;
            }

            console.log({
                filename: file.filename,
                status: file.status,
                additions: file.additions,
                deletions: file.deletions,
                addedLines
            });
        }

        return res.sendStatus(200);

    } catch (error) {
        console.error("Failed to process PR files:", error.message);
        return res.sendStatus(502);
    }
};
