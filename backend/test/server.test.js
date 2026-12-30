import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import app from "../src/app.js";
import { getPool } from "../src/database/pool.js";

test("shutdown waits for HTTP drain and closes the pool once", async t => {
    Object.assign(process.env, {
        DB_HOST: "mock", DB_PORT: "3306", DB_USER: "test", DB_PASSWORD: "test",
        DB_NAME: "test", DB_CONNECTION_LIMIT: "2"
    });
    const end = t.mock.fn(async () => {});
    t.mock.method(mysql, "createPool", () => ({ end }));
    getPool();

    const close = t.mock.fn();
    t.mock.method(app, "listen", () => ({ close }));
    const previous = new Set(process.listeners("SIGTERM"));
    await import("../src/server.js");
    const shutdown = process.listeners("SIGTERM").find(fn => !previous.has(fn));
    assert.ok(shutdown);
    t.after(() => {
        process.off("SIGTERM", shutdown);
        process.off("SIGINT", shutdown);
    });
    assert.ok(process.listeners("SIGINT").includes(shutdown));
    shutdown();
    shutdown();
    assert.equal(close.mock.callCount(), 1);
    assert.equal(end.mock.callCount(), 0);
    const [drained] = close.mock.calls[0].arguments;
    await drained();
    assert.equal(end.mock.callCount(), 1);
});
