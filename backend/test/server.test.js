import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import mysql from "mysql2/promise";
import app from "../src/app.js";
import { startServer } from "../src/server.js";

function setup(t, failure) {
    Object.assign(process.env, {
        DB_HOST: "mock", DB_PORT: "3306", DB_USER: "test", DB_PASSWORD: "test",
        DB_NAME: "test", DB_CONNECTION_LIMIT: "2"
    });
    const events = [];
    const connection = {
        async query({ sql }) {
            events.push(sql);
            if (failure === "probe") throw new Error("probe");
        },
        release() { events.push("release"); }
    };
    t.mock.method(mysql, "createPool", () => ({
        getConnection: async () => connection,
        end: async () => events.push("pool closed")
    }));
    const server = new EventEmitter();
    server.close = t.mock.fn(callback => {
        events.push("stop HTTP");
        if (failure) callback();
    });
    t.mock.method(app, "listen", port => {
        events.push("listen " + port);
        queueMicrotask(() => {
            if (failure === "bind") server.emit("error", new Error("bind"));
            else {
                server.listening = true;
                server.emit("listening");
            }
        });
        return server;
    });
    const worker = Promise.withResolvers();
    const enqueue = Promise.withResolvers();
    const options = {
        port: 3210,
        createWorker() {
            events.push("create");
            return {
                start() {
                    events.push("start");
                    if (failure === "worker") throw new Error("worker");
                },
                stop() {
                    events.push("stop worker");
                    if (!failure) return worker.promise;
                }
            };
        },
        async drain() {
            events.push("drain enqueues");
            if (!failure) await enqueue.promise;
        }
    };
    return { options, events, server, worker, enqueue };
}

test("probe precedes traffic and exactly one worker starts", async t => {
    const { options, events, server, worker, enqueue } = setup(t);
    const previous = new Set(process.listeners("SIGTERM"));
    const shutdown = await startServer(options);
    assert.deepEqual(events, ["SELECT 1", "release", "listen 3210", "create", "start"]);
    const signal = process.listeners("SIGTERM").find(fn => !previous.has(fn));
    assert.ok(process.listeners("SIGINT").includes(signal));
    signal();
    signal();
    assert.equal(shutdown(), shutdown());
    assert.deepEqual(events.slice(-2), ["stop HTTP", "stop worker"]);
    assert.equal(server.close.mock.callCount(), 1);
    worker.resolve();
    await flush();
    assert.ok(!events.includes("pool closed"));
    server.close.mock.calls[0].arguments[0]();
    await flush();
    assert.equal(events.at(-1), "drain enqueues");
    enqueue.resolve();
    await shutdown();
    assert.equal(events.at(-1), "pool closed");
    assert.equal(events.filter(e => e === "pool closed").length, 1);
    assert.ok(!process.listeners("SIGTERM").includes(signal));
    assert.ok(!process.listeners("SIGINT").includes(signal));
});

test("worker drain blocks pool shutdown after HTTP closes", async t => {
    const { options, events, server, worker, enqueue } = setup(t);
    const shutdown = await startServer(options);
    const done = shutdown();
    server.close.mock.calls[0].arguments[0]();
    enqueue.resolve();
    await flush();
    assert.ok(!events.includes("pool closed"));
    worker.resolve();
    await done;
    assert.equal(events.at(-1), "pool closed");
});

for (const failure of ["probe", "bind", "worker"]) {
    test(failure + " startup failure releases resources", async t => {
        const { options, events } = setup(t, failure);
        const listeners = process.listenerCount("SIGINT");
        await assert.rejects(startServer(options), new RegExp(failure));
        assert.equal(events.at(-1), "pool closed");
        assert.equal(events.includes("listen 3210"), failure !== "probe");
        assert.equal(events.includes("start"), failure === "worker");
        assert.equal(events.includes("stop HTTP"), failure === "worker");
        assert.equal(events.includes("stop worker"), failure === "worker");
        assert.equal(process.listenerCount("SIGINT"), listeners);
    });
}
