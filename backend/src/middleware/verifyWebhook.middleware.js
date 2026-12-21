import { createHmac, timingSafeEqual } from "node:crypto";

const verifyWebhook = (req, res, next) => {
    const secret = process.env.GITHUB_WEBHOOK_SECRET;
    if (!secret?.trim()) {
        return res.sendStatus(503);
    }

    const signature = req.get("X-Hub-Signature-256");
    if (!signature || !/^sha256=[a-fA-F0-9]{64}$/.test(signature)) {
        return res.sendStatus(401);
    }

    if (!Buffer.isBuffer(req.body)) {
        return res.sendStatus(415);
    }

    const expected = createHmac("sha256", secret).update(req.body).digest();
    const received = Buffer.from(signature.slice(7), "hex");
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
        return res.sendStatus(401);
    }

    try {
        req.body = JSON.parse(req.body.toString("utf8"));
    } catch {
        return res.sendStatus(400);
    }

    next();
};

export default verifyWebhook;
