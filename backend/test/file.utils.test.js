import { test } from "node:test";
import assert from "node:assert/strict";
import { filterJavaScriptFiles } from "../src/utils/file.utils.js";

const added = {
    filename: "src/new.js", status: "added",
    patch: "@@ -0,0 +1 @@\n+export const active = true;"
};
const modified = {
    filename: "src/config.js", status: "modified",
    patch: "@@ -1 +1 @@\n-const limit = 1;\n+const limit = 2;"
};
const renamed = { ...modified, filename: "src/settings.js", status: "renamed", previous_filename: "src/config.js" };
const removed = { filename: "old.js", status: "removed", patch: "@@ -1 +0,0 @@\n-const old = true;" };
const other = { ...added, filename: "src/new.ts" };

test("keeps added, modified and renamed JavaScript files with patches", () => {
    const files = [added, modified, renamed];
    assert.deepEqual(filterJavaScriptFiles(files), files);
});

test("excludes removed JavaScript files even with a patch", () => {
    assert.deepEqual(filterJavaScriptFiles([removed]), []);
});

test("excludes non-JavaScript files including misleading extensions", () => {
    const files = ["main.js.map", "main.jsx", "main.ts", "README.md"].map(filename => ({ ...added, filename }));
    assert.deepEqual(filterJavaScriptFiles(files), []);
});

test("rejects missing, null, empty, whitespace-only and non-string patches", () => {
    const files = [
        { filename: "missing.js", status: "modified" },
        ...[null, "", " \t\n ", 42, true, {}, [added.patch]].map(patch => ({ ...added, patch }))
    ];
    assert.deepEqual(filterJavaScriptFiles(files), []);
});

test("accepts an empty file list", () => {
    assert.deepEqual(filterJavaScriptFiles([]), []);
});

test("filters mixed files in order without changing the array or copying file objects", () => {
    const files = Object.freeze([other, renamed, removed, added, modified].map(file => Object.freeze({ ...file })));
    const result = filterJavaScriptFiles(files);
    assert.deepEqual(result, [renamed, added, modified]);
    assert.strictEqual(result[0], files[1]);
    assert.strictEqual(result[1], files[3]);
    assert.strictEqual(result[2], files[4]);
});
