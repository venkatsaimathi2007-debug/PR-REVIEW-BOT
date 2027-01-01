# Asynchronous JavaScript PR reviews

## Webhook delivery

POST /webhooks/github accepts JSON up to 1 MiB. The HMAC middleware checks
X-Hub-Signature-256 against the raw bytes before parsing JSON. For opened,
reopened and synchronize pull_request events, send X-GitHub-Delivery, repository
ID and full name, PR number, and both 40-character head and base SHAs.
The request waits for a MySQL transaction. GitHub calls and ESLint run separately.

| HTTP | Meaning |
| --- | --- |
| 200 | Signed ping |
| 202 | Job committed or matching delivery already stored, including terminal jobs |
| 204 | Unsupported event or action |
| 400 | Invalid JSON, headers or required metadata |
| 401 | Missing or invalid signature |
| 409 | Delivery ID already used with different review metadata |
| 413 / 415 | Payload too large or unsupported body format |
| 503 | Webhook secret unavailable or enqueue could not be confirmed |

A 202 confirms acceptance only. Redeliver an uncertain 503 with the same
delivery ID and metadata. A unique index prevents a second job. A different
delivery ID for the same revision can create another review. The queue stores
validated identifiers and revision metadata, excluding raw payloads and source.

## Worker and recovery

The Node.js 24 entry point probes MySQL before listening on PORT (default 3000).
Each process starts one worker sharing the HTTP pool. It checks one expired lease,
then claims at most one due pending or retry_wait job using FOR UPDATE SKIP LOCKED.
The next poll starts one second after the cycle finishes. A claim sets processing,
increments attempts and assigns a new token and a 60-second lease.

Analysis runs outside transactions. At finalization, MySQL checks the active token
and unexpired lease under a row lock and again at the terminal update. Review,
findings and job state commit together. A unique reviews.review_job_id permits
one committed review per job. Earlier synchronous records have a null job ID.
A completed job can have a completed or partial review. Inspect review status and
failure counts before interpreting findings. Terminal failures produce failed jobs.

Transient network errors, GitHub rate limits, service failures and temporary
database failures can retry. MySQL schedules retries with exponential backoff
and jitter (5–6 seconds, then 10–12 seconds for the default three attempts).
GitHub Retry-After or rate reset guidance can extend the delay. Validation errors
and obsolete revisions end processing. Expired claims enter retry_wait or fail at
the attempt limit. A crash can repeat analysis. Stale results cannot commit.
The queue uses five-second transaction deadlines and sanitized failure codes.

SIGINT or SIGTERM stops HTTP acceptance and new polling. Active HTTP work,
disconnected clients' pending enqueues and worker database operations drain
before pool closure. The worker allows 20 seconds for active work, plus any
remaining bounded database operation. Interrupted claims recover after expiry.
There is no lease renewal. Size the pool for simultaneous webhook and worker
traffic. Pool exhaustion can produce 503. GET /health reports process liveness
only. The startup probe checks connectivity, not migration state.

## Analysis limits

The worker checks both queued revisions before fetching patches, and rechecks
the head, base and file count after analysis. GitHub's PR files endpoint is not
an atomic snapshot, so changes between checks can escape detection.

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
file even outside the patch.
Findings are stored without source excerpts.

Limits per process are two active reviews, one worker per review, 128 MiB
worker old generation, eight seconds per review and three seconds per API call.
A review supports up to 300 changed files and ten JavaScript source requests.
Each source is limited to 128 KiB, each Contents response to 256 KiB and
each metadata or files response to 4 MiB. A file exceeding 500 mapped findings
or 512 Ki characters of combined messages and source excerpts fails review.

## Live verification

1. Confirm migrations 001 through 003 are already applied and use a dedicated
   application account with the required read and write access. Configure DB_HOST,
   DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, DB_CONNECTION_LIMIT, GITHUB_WEBHOOK_SECRET
   and, where needed, GITHUB_TOKEN. Keep secrets out of logs.
2. From backend run `npm test`. For real concurrency checks use a fresh empty
   pr_review_bot_test_<suffix> schema and dedicated TEST_DB_HOST, TEST_DB_PORT,
   TEST_DB_USER, TEST_DB_PASSWORD and TEST_DB_NAME. Set RUN_MYSQL_TESTS=1 and run
   `node --test integration/mysql.js`. This suite applies migrations to the isolated
   schema. Prefer TEST_DB_SERVER_PUBLIC_KEY_FILE for a trusted PEM. Only on trusted
   127.0.0.1 or ::1 may you opt into TEST_DB_ALLOW_PUBLIC_KEY_RETRIEVAL=1.
3. Run `npm start` from backend. Check `curl http://localhost:3000/health` and
   configure a test repository webhook to send signed JSON pull request events
   to the reachable /webhooks/github URL. Open a PR adding a JavaScript line.
   Expect 202 in GitHub delivery history. Record its delivery ID.
4. Replace the placeholder in the read-only query below. Poll until terminal.
   Redeliver the same event with the same delivery ID and confirm 202, the same
   job ID and at most one review. A quick job can complete before the first query.

```sql
SELECT j.id, j.status, j.attempt_count, j.last_error_code, j.available_at,
       j.lease_expires_at, r.id AS review_id, r.status AS review_status,
       r.files_failed, r.finding_count
FROM review_jobs AS j
LEFT JOIN reviews AS r ON r.review_job_id = j.id
WHERE j.delivery_id = '<delivery-id>';
```

5. Stop with Ctrl+C and restart. Check that queued work resumes. Use only a
   disposable environment for crash testing. An interrupted processing job
   becomes recoverable after its lease expires and retry delay elapses.
