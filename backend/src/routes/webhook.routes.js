import express from "express";
import verifyWebhook from "../middleware/verifyWebhook.middleware.js";
import { handleGithubWebhook } from "../controllers/webhook.controller.js";

const router = express.Router();

router.post(
    "/github",
    express.raw({ type: "application/json", limit: "1mb", inflate: false }),
    verifyWebhook,
    handleGithubWebhook
);

router.use((error, req, res, next) => {
    if ([400, 413, 415].includes(error.status)) {
        return res.sendStatus(error.status);
    }
    next(error);
});

export default router;
