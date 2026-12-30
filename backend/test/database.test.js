import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";

const env = {
    DB_HOST: "localhost", DB_PORT: "3306", DB_USER: "test",
    DB_PASSWORD: " mock only ", DB_NAME: "test", DB_CONNECTION_LIMIT: "4"
};

test("database configuration validates settings without exposing values", async () => {
    const { databaseConfig } = await import("../src/database/pool.js");
    const config = databaseConfig(env);
    assert.equal(config.port, 3306);
    assert.equal(config.connectionLimit, 4);
    assert.equal(config.password, env.DB_PASSWORD);
    assert.equal(config.host, env.DB_HOST);
    assert.equal(config.user, env.DB_USER);
    assert.equal(config.database, env.DB_NAME);
    for (const key of Object.keys(env)) {
        for (const value of [undefined, "   "]) {
            assert.throws(() => databaseConfig({ ...env, [key]: value }), {
                message: `Missing ${key}`
            });
        }
    }
    for (const key of ["DB_PORT", "DB_CONNECTION_LIMIT"]) {
        for (const value of ["0", "-1", "2.5", "1e2", "4x", "65536"]) {
            assert.throws(() => databaseConfig({ ...env, [key]: value }), {
                message: `Invalid ${key}`
            });
        }
    }
    assert.throws(() => databaseConfig({ ...env, DB_CONNECTION_LIMIT: "101" }));
});

test("pool initializes lazily, releases probes and shuts down once", async t => {
    // This test file runs in its own Node test process.
    Object.assign(process.env, env);
    const query = t.mock.fn(async () => []);
    const release = t.mock.fn();
    const end = t.mock.fn(async () => {});
    const getConnection = t.mock.fn(async () => ({ query, release }));
    const create = t.mock.method(mysql, "createPool", () => ({ getConnection, end }));
    const db = await import("../src/database/pool.js?lazy");
    await db.closePool();
    assert.equal(create.mock.callCount(), 0);
    assert.equal(db.getPool(), db.getPool());
    assert.equal(create.mock.callCount(), 1);
    assert.equal(getConnection.mock.callCount(), 0);
    const options = create.mock.calls[0].arguments[0];
    assert.equal(options.connectTimeout, 5000);
    assert.equal(options.waitForConnections, false);

    await db.verifyConnection();
    assert.deepEqual(query.mock.calls[0].arguments[0], { sql: "SELECT 1", timeout: 5000 });
    assert.equal(release.mock.callCount(), 1);
    query.mock.mockImplementation(async () => { throw new Error("probe failed"); });
    await assert.rejects(db.verifyConnection(), /probe failed/);
    assert.equal(release.mock.callCount(), 2);
    getConnection.mock.mockImplementation(async () => { throw new Error("offline"); });
    await assert.rejects(db.verifyConnection(), /offline/);
    assert.equal(release.mock.callCount(), 2);
    await db.closePool();
    await db.closePool();
    assert.equal(end.mock.callCount(), 1);
    db.getPool();
    assert.equal(create.mock.callCount(), 2);
    await db.closePool();
});
