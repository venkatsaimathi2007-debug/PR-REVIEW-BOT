import app from "./app.js";
import { closePool } from "./database/pool.js";

const PORT = Number(process.env.PORT || 3000);

const server = app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});

let stopping = false;
function shutdown() {
    if (stopping) return;
    stopping = true;
    server.close(async () => {
        try {
            await closePool();
        } catch {
            console.error("Database pool shutdown failed");
            process.exitCode = 1;
        }
    });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
