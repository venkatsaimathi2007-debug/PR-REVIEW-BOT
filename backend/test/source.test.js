import { test } from "node:test";
import assert from "node:assert/strict";
import { getFileSource } from "../src/services/github.service.js";

const sha = "a".repeat(40);
const blob = "b".repeat(40);
const source = "export default 'ok';";
const file = { type: "file", size: source.length, sha: blob, encoding: "base64",
    content: Buffer.from(source).toString("base64") + "\n" };
const read = (ref = sha, path = "src/a #?.js") => getFileSource("example/demo", path, ref, blob);

test("pinned contents URL, strict redirect policy, timeout and decoding", async t => {
    const mock = t.mock.method(globalThis, "fetch", async () => Response.json(file));
    assert.equal(await read(), source);
    const [url, options] = mock.mock.calls[0].arguments;
    assert.equal(url, "https://api.github.com/repos/example/demo/contents/src/a%20%23%3F.js?ref=" + sha);
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
});

test("timeouts propagate to the caller", async t => {
    t.mock.method(AbortSignal, "timeout", ms => {
        assert.equal(ms, 3000);
        return AbortSignal.abort(new DOMException("Timed out", "TimeoutError"));
    });
    t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
    await assert.rejects(read(), { name: "TimeoutError" });
});

test("rejects invalid refs and paths before fetching", async t => {
    const mock = t.mock.method(globalThis, "fetch", () => {});
    await assert.rejects(read("main"), /SHA/);
    await assert.rejects(read(sha, "../a.js"), /path/);
    assert.equal(mock.mock.calls.length, 0);
});

test("missing, unsupported, oversized, corrupted or mismatched files fail explicitly", async t => {
    const replies = [new Response(null, { status: 404 }), ...[
        { type: "dir" }, { size: 200000 }, { encoding: "none" }, { content: "!" }, { sha }
    ].map(change => Response.json({ ...file, ...change }))];
    t.mock.method(globalThis, "fetch", async () => replies.shift());
    for (const pattern of [/404/, /Unsupported/, /large/, /encoding/, /Invalid/, /mismatch/]) {
        await assert.rejects(read(), pattern);
    }
});
