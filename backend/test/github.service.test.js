import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { getPullRequestFiles, getFileSource } from "../src/services/github.service.js";

const pageUrl = page => `https://api.github.com/repos/example/demo/pulls/42/files?per_page=100&page=${page}`;
const getFiles = () => getPullRequestFiles("example", "demo", 42);
const first = { filename: "first.js" };
const second = { filename: "second.js" };
const next = `<${pageUrl(2)}>; rel="next", <${pageUrl(2)}>; rel="last"`;

beforeEach(t => {
    const originalToken = process.env.GITHUB_TOKEN;
    t.after(() => {
        if (originalToken === undefined) delete process.env.GITHUB_TOKEN;
        else process.env.GITHUB_TOKEN = originalToken;
    });
    delete process.env.GITHUB_TOKEN;
});

function mockGitHub(t, ...responses) {
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, { headers }) => {
        requests.push({ url, headers });
        const response = responses.shift();
        assert.ok(response, `Unexpected request to ${url}`);
        if (response instanceof Error) throw response;
        return response;
    });
    return requests;
}

test("retrieves one page without authentication when no PAT is configured", async t => {
    const requests = mockGitHub(t, Response.json([first]));
    assert.deepEqual(await getFiles(), [first]);
    assert.deepEqual(requests, [{
        url: pageUrl(1),
        headers: { Accept: "application/vnd.github+json" }
    }]);
});

test("follows next links and combines files in page order", async t => {
    const requests = mockGitHub(t,
        Response.json([first], { headers: { Link: next } }),
        Response.json([second])
    );
    assert.deepEqual(await getFiles(), [first, second]);
    assert.deepEqual(requests.map(r => r.url), [pageUrl(1), pageUrl(2)]);
});

test("returns an empty array for a pull request without files", async t => {
    mockGitHub(t, Response.json([]));
    assert.deepEqual(await getFiles(), []);
});

test("stops when the Link header contains only first and prev", async t => {
    const last = `<${pageUrl(1)}>; rel="first", <${pageUrl(1)}>; rel="prev"`;
    const requests = mockGitHub(t,
        Response.json([first], { headers: { Link: next } }),
        Response.json([second], { headers: { Link: last } })
    );
    assert.deepEqual(await getFiles(), [first, second]);
    assert.equal(requests.length, 2);
});

test("rejects with the API status instead of returning partial results", async t => {
    mockGitHub(t,
        Response.json([first], { headers: { Link: next } }),
        Response.json({ message: "Internal Server Error" }, { status: 500 })
    );
    await assert.rejects(getFiles(), { message: "GitHub API error: 500" });
});

test("propagates network failures", async t => {
    const failure = new TypeError("fetch failed");
    mockGitHub(t, failure);
    await assert.rejects(getFiles(), error => error === failure);
});

test("sends the configured PAT on every page", async t => {
    process.env.GITHUB_TOKEN = "dummy-token";
    const requests = mockGitHub(t,
        Response.json([first], { headers: { Link: next } }),
        Response.json([second])
    );
    await getFiles();
    assert.equal(requests.length, 2);
    for (const { headers } of requests) {
        assert.equal(headers.Authorization, "Bearer dummy-token");
        assert.equal(headers.Accept, "application/vnd.github+json");
    }
});

test("contents requests use the same configured authentication", async t => {
    process.env.GITHUB_TOKEN = "dummy-token";
    const sha = "a".repeat(40);
    const requests = mockGitHub(t, Response.json({
        type: "file", sha, size: 0, content: "", encoding: "base64"
    }));
    assert.equal(await getFileSource("example/demo", "empty.js", sha, sha), "");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].headers.Authorization, "Bearer dummy-token");
});
