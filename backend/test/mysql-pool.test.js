import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { integrationPool } from "../integration/mysql-pool.js";
import { databaseConfig, getPool } from "../src/database/pool.js";

const env = {
    RUN_MYSQL_TESTS: "1", TEST_DB_HOST: "127.0.0.1", TEST_DB_PORT: "3306",
    TEST_DB_USER: "mock", TEST_DB_PASSWORD: "mock", TEST_DB_NAME: "pr_review_bot_test_mock",
    TEST_DB_ALLOW_PUBLIC_KEY_RETRIEVAL: "1"
};

for (const host of ["127.0.0.1", "::1"]) {
    test("integration and application share one opted-in pool on " + host, async t => {
        const factory = t.mock.method(mysql, "createPool", config => ({ config, end: async () => {} }));
        const pool = await integrationPool(t, { ...env, TEST_DB_HOST: host });
        assert.equal(pool, getPool());
        assert.equal(pool.config.host, host);
        assert.equal(pool.config.allowPublicKeyRetrieval, true);
        assert.equal(factory.mock.callCount(), 1);
        assert.throws(() => getPool(pool.config), /already initialized/);
    });
}

test("rejects unsafe retrieval targets and non-test schemas before pool creation", async t => {
    const factory = t.mock.method(mysql, "createPool", () => ({}));
    for (const host of ["localhost", "127.0.0.1.example", "127.1", "127.0.0.1 ", "10.0.0.1", "::"]) {
        await assert.rejects(integrationPool(t, { ...env, TEST_DB_HOST: host }), /loopback/);
    }
    await assert.rejects(integrationPool(t, { ...env, TEST_DB_NAME: "pr_review_bot" }), /isolated/);
    await assert.rejects(integrationPool(t, { ...env, RUN_MYSQL_TESTS: "0" }), /opt-in/);
    assert.equal(factory.mock.callCount(), 0);
});

test("retrieval stays disabled by default and production ignores test flags", async t => {
    t.mock.method(mysql, "createPool", config => ({ config, end: async () => {} }));
    const pool = await integrationPool(t, { ...env, TEST_DB_ALLOW_PUBLIC_KEY_RETRIEVAL: undefined });
    assert.equal(pool.config.allowPublicKeyRetrieval, undefined);
    const config = databaseConfig({
        ...env, DB_HOST: "example", DB_PORT: "3306", DB_USER: "mock", DB_PASSWORD: "mock",
        DB_NAME: "production", DB_CONNECTION_LIMIT: "2"
    });
    assert.equal(config.allowPublicKeyRetrieval, undefined);
    assert.equal(config.serverPublicKey, undefined);
});
