import { readFile } from "node:fs/promises";
import { closePool, databaseConfig, getPool } from "../src/database/pool.js";

export async function integrationPool(t, env) {
    if (env.RUN_MYSQL_TESTS !== "1" || !/^pr_review_bot_test_[a-z0-9_]+$/.test(env.TEST_DB_NAME)) {
        throw new Error("Explicit opt-in and an isolated test schema are required");
    }
    const config = databaseConfig({
        DB_HOST: env.TEST_DB_HOST, DB_PORT: env.TEST_DB_PORT, DB_USER: env.TEST_DB_USER,
        DB_PASSWORD: env.TEST_DB_PASSWORD, DB_NAME: env.TEST_DB_NAME, DB_CONNECTION_LIMIT: "6"
    });
    if (env.TEST_DB_SERVER_PUBLIC_KEY_FILE) {
        const pem = await readFile(env.TEST_DB_SERVER_PUBLIC_KEY_FILE, "utf8");
        if (!/^-----BEGIN (RSA )?PUBLIC KEY-----/.test(pem)) {
            throw new Error("Expected a trusted PEM server public key");
        }
        config.serverPublicKey = pem;
    } else if (env.TEST_DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "1") {
        if (!["127.0.0.1", "::1"].includes(env.TEST_DB_HOST)) {
            throw new Error("Public key retrieval requires a literal loopback address");
        }
        config.allowPublicKeyRetrieval = true;
    }

    // Initialize once before any queue call, without changing process.env.
    const pool = getPool(config);
    t.after(closePool);
    return pool;
}
