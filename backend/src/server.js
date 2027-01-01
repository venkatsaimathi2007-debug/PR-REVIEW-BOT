import { once } from "node:events";
import app from "./app.js";
import { closePool, verifyConnection } from "./database/pool.js";
import { drainEnqueues } from "./controllers/webhook.controller.js";
import { createReviewWorker } from "./services/review.worker.js";

export async function startServer({
    port = Number(process.env.PORT || 3000),
    createWorker = createReviewWorker,
    drain = drainEnqueues
} = {}) {
    let server;
    let worker;
    let stopping;
    let startup;
    let ready = false;

    async function stop() {
        // A signal can arrive during the database probe or while binding the port.
        if (!ready) await startup.catch(() => {});
        const http = new Promise((resolve, reject) => {
            if (!server?.listening) return resolve();
            server.close(error => error ? reject(error) : resolve());
        });
        const drains = await Promise.allSettled([http.finally(drain), worker?.stop()]);
        await closePool();
        const failed = drains.find(result => result.status === "rejected");
        if (failed) throw failed.reason;
    }

    function shutdown() {
        stopping ??= stop().finally(() => {
            process.off("SIGINT", onSignal);
            process.off("SIGTERM", onSignal);
        });
        return stopping;
    }

    function onSignal() {
        if (stopping) return;
        shutdown().catch(() => {
            console.error("Backend shutdown failed");
            process.exitCode = 1;
        });
    }

    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    try {
        startup = verifyConnection();
        await startup;
        if (!stopping) {
            server = app.listen(port);
            startup = once(server, "listening");
            await startup;
            ready = true;
        }
        if (!stopping) {
            worker = createWorker();
            worker.start();
            console.log(`Server running on port ${port}`);
        }
        return shutdown;
    } catch (error) {
        await shutdown();
        throw error;
    }
}

if (import.meta.main) {
    startServer().catch(() => {
        console.error("Backend startup failed");
        process.exitCode = 1;
    });
}
