# JavaScript PR reviews

For opened, reopened and synchronize events, the signed payload must include
a full 40-character pull_request.head.sha. The bot compares it with GitHub PR
metadata, fetches paginated file patches, and checks the head, base and file
count again before returning results. This detects ordinary concurrent updates
but GitHub's PR files endpoint is not an atomic snapshot.

The bot requests Contents from api.github.com under the base repository at
the exact head SHA. For forks this works only when GitHub makes the commit
accessible there. Missing or inaccessible content fails review. There is no
branch fallback, fork URL fetch or redirect. Each blob SHA and added line must
match the patch metadata and text.

The worker passes UTF-8 .js text directly to ESLint Linter.verify with a fixed
virtual filename, built-in rules and inline configuration disabled. It never
imports PR files. The parser uses ECMAScript module semantics and both browser
and Node globals, including common require and module.exports patterns. This
can hide environment-specific undefined names. Script-only syntax such as a
top-level CommonJS return can fail parsing. Other extensions, JSX, TypeScript,
non-UTF-8 content, standalone CR and Unicode line separators are unsupported.

Only issues starting on added lines become findings. Syntax errors fail the
file even outside the patch. Findings stay in memory. Logs contain counts
only for analysis results. HTTP 200 means completed, including reviews with
findings. HTTP 502 means incomplete or aborted. Check the failed count and
failure categories before interpreting any partial totals.

Limits per process are two active reviews, one worker per review, 128 MiB
worker old generation, eight seconds per review and three seconds per API call.
A review supports up to 300 changed files and ten JavaScript source requests.
Each source is limited to 128 KiB, each Contents response to 256 KiB and
each metadata or files response to 4 MiB. A file exceeding 500 mapped findings
or 512 Ki characters of combined messages and source excerpts fails review.
There is no background retry queue.
