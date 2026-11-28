# Build Plan: strava-ai-coach

AI workout suggestions triggered by Strava webhooks.

**Learning goals.** Primary: **database optimization** (Phase 2 lab) and **AI in CI/CD** (Phase 5). Also new: MCP and Terraform. Webhooks, async processing, MySQL basics and CI/CD are already familiar, so those parts are built, not studied.

---

## Step 0: Strava compliance (do first, runs in parallel with the rest)

- Strava's API policy prohibits using API data in AI applications (prompts, embeddings, RAG), including derived and anonymized data. Whether one-shot inference is allowed is not publicly settled. Treat it as a compliance risk until you have **written guidance from Strava**.
- **Action:** email Strava developer support describing the use case (single athlete, inference only, no training, no storage beyond 7 days) and ask for written guidance.
- Other limits that shape the design:
  - New apps: 1 athlete, upgradeable to 10 without review. Standard tier (up to 9,999) needs approval and a Strava subscription.
  - Rate limits: 200 requests / 15 min and 2,000 / day (non-upload), shared across all athletes.
  - Caching limited to 7 days.
  - 2027: new base URL `https://api-v3.strava.com` (2027-01-04), tokens in headers, `oauth/deauthorize` retired 2027-06-01 (use `POST /oauth/revoke`).
- **Design answer:** keep the data source separate from the AI. Strava webhooks are only the **trigger**. The AI reads from a `TrainingDataProvider` (Synthetic / own bulk export / Strava behind a flag that is off by default).

---

## Architecture

```
Strava ──POST event──▶ API Gateway (HTTP API) ──▶ API Lambda ──enqueue──▶ SQS ──▶ Worker Lambda
                                                    │ 200 in <2s            │       │
                                                    ▼                      DLQ      ├─ refresh OAuth token (row lock)
                                                MySQL (event log,                   ├─ provider.getRecent(28d)
                                                idempotency)                        ├─ AI agent ⇄ MCP server (tools)
                                                                                    ├─ save suggestion + ai_calls row
                                                                                    └─ notify (SES email)
```

- **Hexagonal (ports and adapters).** The API Lambda and the worker Lambda are *inbound adapters*. MySQL, SQS, Anthropic, SES and the training-data providers are *outbound adapters* behind ports. Locally, the same use cases run behind a Hono server and a small SQS polling loop instead of Lambda. See `CLAUDE.md` for the folder layout and dependency rule.
- Webhook POSTs have **no signature**. Verify `subscription_id`, then use the event only as a hint to fetch fresh data.
- **Analysis window:** time-based, not count-based. Acute load = last 7 days; chronic load = last 28 days; plus the activity that triggered the event. Fetch on demand (one list call with `after=` and `per_page=100`) instead of storing long-term.

---

## Phase 1: Local setup (week 1)

1. **Install:** Docker Desktop, Node.js 24 LTS, `pnpm`, AWS CLI, `ngrok` (free static domain, so the Strava subscription URL survives restarts), a MySQL 8.4 client (CLI, Workbench or DBeaver), pre-commit, VS Code + Claude Code extension. Terraform and `gh` can wait for Phases 4–5.
2. **Strava app:** strava.com/settings/api. Set the Authorization Callback Domain to `localhost`.
3. **Repo skeleton:** hexagonal layout from `CLAUDE.md`. `package.json`, `tsconfig.json`, `biome.json`, Vitest, `.env.example`, `.gitignore`, `.pre-commit-config.yaml` (Biome, tsc, detect-secrets; terraform fmt added in Phase 4). A `/health` route proves the Hono app runs both locally and as a Lambda handler.
4. **Docker Compose:** `mysql:8.4` (slow log on) and `localstack` (SQS queue + DLQ created on startup). The API and worker run on the host with `pnpm dev` / `pnpm dev:worker` for fast reloads; they are Lambda functions in AWS, not containers.
5. **OAuth:** `/auth/strava` → consent (`activity:read_all`) → `/auth/callback` → store encrypted tokens. Implement refresh (access tokens last about 6 hours). Strava OAuth is also the sign-in: the callback sets a signed, HTTP-only session cookie; there's no separate account system (decision D-008).
6. **Webhook:**
   - `GET /webhooks/strava`: timing-safe check of `hub.verify_token`, return `{"hub.challenge": "<value>"}` with status 200.
   - `POST /webhooks/strava`: idempotent insert, enqueue, return 200.
   - Expose with `ngrok http --url=<your-static-domain> 8000`, then create the subscription (form data): `POST https://www.strava.com/api/v3/push_subscriptions` with `client_id`, `client_secret`, `callback_url`, `verify_token`. Only one subscription is allowed per app; add a script to view, delete and recreate it.
7. **Local worker:** `src/entrypoints/local-worker.ts` long-polls the LocalStack queue, wraps messages in an SQS-shaped event, and calls the same handler the worker Lambda will use.
8. **Verify:** create a manual activity on Strava and check that the event lands in `webhook_events` and the worker picks it up.

**Done when:** a new Strava activity produces a queued job and a log line from the worker.

---

## Phase 2: MySQL schema and query optimization (primary learning goal)

**Tables:** `athletes`, `oauth_tokens`, `notification_channels`, `webhook_events`, `activities_cache`, `suggestions`, `suggestion_feedback`, `ai_calls`.

### 2a. Schema practices

| Practice | Where |
|---|---|
| Idempotency via constraint | `UNIQUE (subscription_id, object_id, aspect_type, event_time)` + `INSERT … ON DUPLICATE KEY UPDATE` |
| Composite / covering index | `activities_cache INDEX (athlete_id, start_date DESC)`; verify with `EXPLAIN ANALYZE`; watch for `type: ALL` and `Using filesort` |
| Partitioning for retention | `activities_cache PARTITION BY RANGE (TO_DAYS(fetched_at))`; daily job runs `DROP PARTITION` for anything older than 7 days (instant, unlike `DELETE`). Lesson: every unique key must include the partition column. |
| Concurrency | Token refresh uses `SELECT … FOR UPDATE` or a `version` column (optimistic locking) |
| Types | `utf8mb4`; `DECIMAL(10,6)` for AI cost; `JSON` for raw AI output plus a generated column with an index on queried fields |
| Extensible categories | `notification_channels.channel` is `VARCHAR(20)` + `CHECK`, not `ENUM`: adding `'sms'` later changes a constraint instead of rebuilding the table. Exercise: time both `ALTER`s on a 1M-row table (D-009) |
| Observability | `slow_query_log=ON`, `long_query_time=0.5`; `performance_schema`; `sys.statements_with_full_table_scans` |
| App side | `mysql2` pool created outside the Lambda handler (small `connectionLimit`, since each warm Lambda keeps its own pool); avoid N+1 queries; reversible Kysely migrations tested in CI |

### 2b. Optimization lab

**Setup:** a seed script (`pnpm db:seed --rows 1000000`) generates synthetic athletes, activities, webhook events and AI calls with **skewed** distributions (a few heavy athletes, many light ones). Skew matters because the optimizer chooses plans from cardinality statistics, and uniform fake data hides real problems.

**Method for every exercise:** write the query → measure (`EXPLAIN ANALYZE`, wall time, rows examined) → change one thing → measure again → record before/after in `docs/db-notes.md`. Measure warm and cold cache separately; the second run of a query is often fast only because pages are already in the buffer pool.

1. **Reading plans:** `EXPLAIN FORMAT=TREE` vs `EXPLAIN ANALYZE`. Access types (`ALL` → `index` → `range` → `ref` → `eq_ref` → `const`), estimated vs actual rows, `filtered`, and `Extra` (`Using filesort`, `Using temporary`, `Using index` = covering, `Using index condition` = index condition pushdown).
2. **Composite index column order:** leftmost-prefix rule; equality columns first, then the range column; a range ends the usable prefix; an index that matches `ORDER BY` removes the filesort.
3. **InnoDB clustering:** the primary key *is* the table; secondary indexes store the PK. Covering indexes. Auto-increment vs random UUIDv4 keys (page splits) vs UUIDv7 in `BINARY(16)`. Benchmark insert speed.
4. **Index killers and fixes:** functions on columns (`DATE(start_date) = ...`), implicit type conversion, leading-wildcard `LIKE`, `OR` across columns (index merge vs `UNION`). Fixes: rewrite as a range, functional indexes, generated columns.
5. **Selectivity and statistics:** cardinality, `ANALYZE TABLE`, histograms for unindexed columns, and why ignoring a low-selectivity index can be the right choice.
6. **Pagination:** `OFFSET` vs keyset (`WHERE (start_date, id) < (?, ?)`) at page 1 vs page 5,000.
7. **Finding slow queries in the wild:** slow log + `pt-query-digest` (Percona Toolkit via Docker); `performance_schema.events_statements_summary_by_digest`; `sys.statements_with_full_table_scans`, `sys.schema_unused_indexes`, `sys.schema_redundant_indexes`.
8. **Cost of indexes:** insert throughput with 0, 3 and 6 secondary indexes; invisible indexes (`ALTER TABLE ... ALTER INDEX ... INVISIBLE`) to test a drop safely.
9. **Joins and N+1:** nested-loop vs hash join in plans, indexes on join columns, spotting N+1 from query logs.
10. **Locking:** `SELECT ... FOR UPDATE` with and without a usable index (next-key/gap locks lock far more rows without one). Reproduce a deadlock with two sessions; read `SHOW ENGINE INNODB STATUS` and `performance_schema.data_locks`.
11. **Partitioning:** partition pruning in `EXPLAIN`; `DROP PARTITION` vs `DELETE` timing for the 7-day purge.

**Rule:** any PR that adds an index shows the before/after `EXPLAIN ANALYZE` in its description (and, after Phase 5, the CI query-plan report shows it automatically).

---

## Phase 3: AI + MCP (weeks 2–3)

**Order:** get it working with a plain API call first, then move data access into MCP, so you can see what MCP adds.

1. `LLMClient` port plus an Anthropic adapter. Use Sonnet for the suggestion and Haiku for cheap steps.
2. Versioned prompt templates in `src/adapters/outbound/llm/prompts/`. Cache the static system prompt (prompt caching).
3. Zod output schema, e.g. `{type, durationMin, intensityZone, rationale, caution}`. Reject and retry on invalid output.
4. Safety rules live in `src/domain/` (pure functions, easy to unit test): no medical advice; suggest easier sessions when acute:chronic load is above about 1.5 or after 3 or more consecutive hard days.
5. **MCP server** (`src/adapters/inbound/mcp/`, `@modelcontextprotocol/sdk`). It is an inbound adapter: each tool calls an application use case. Tools:
   - `get_recent_activities(days)`
   - `get_training_load()`, which returns acute, chronic and the ratio
   - `get_past_suggestions(limit)`
   - `get_feedback(limit)`
   - `save_suggestion(...)`
6. The worker's agent acts as an **MCP client**: it connects to the server, lets Claude choose tools, then returns the validated suggestion.
7. Connect the same server to **Claude Desktop / Claude Code** to ask questions about your own training.
8. **Existing MCP servers for operations:** GitHub, HashiCorp Terraform, AWS Labs (CloudWatch, cost), MySQL with a **read-only** DB user.
9. **Notifications:** per-user settings (decision D-009). `GET/POST /settings/notifications` (session required) lets an athlete add an email; we send a verification link (signed, expiring token, confirmed by POST) and set `verified_at`. The `notifyAthlete` use case sends through every enabled, verified channel via a channel → `Notifier` registry, so SMS or push later is one new adapter. Email goes via Amazon SES. Locally, add `ses` to LocalStack's services and read sent mail from its `/_aws/ses` endpoint, so no real email is sent. 👍/👎 links carry a signed, expiring token and open a confirm page whose button POSTs to `suggestion_feedback` (email scanners pre-fetch GET links, which would record fake votes). This feedback becomes eval data.
   - **Real sending needs a domain you own** (verified SES domain identity with DKIM and a custom MAIL FROM). Sending "From" a Gmail address through SES fails Gmail's DMARC policy.
   - The SES account starts in the **sandbox**: you can send only to verified addresses or domains (or the SES mailbox simulator). For a single-athlete app, verifying your own address is enough; production access can wait.
10. **Cost guards:** log tokens, cost and latency to `ai_calls`; per-user daily cap; Anthropic Console spend limit.

**Done when:** a new activity produces an email (LocalStack locally, real SES once the domain is verified) with a sensible suggestion, and the reasoning can be inspected via MCP from Claude Desktop.

---

## Phase 4: Terraform (week 3)

**Deferred by the owner.** Open decision to settle at the start of this phase: a Lambda that reaches private RDS must be VPC-attached, and then it has no internet access (Strava, Anthropic, and the SES API) without NAT. Interface VPC endpoints cost about $7/month each per AZ, so they don't solve it cheaply. Options:

- **NAT instance** (t4g.nano, about $3–4/month): simplest code, teaches VPC routing. Current front-runner for dev.
- **Split worker:** a non-VPC Lambda makes external calls and invokes a VPC Lambda for DB access. No NAT, more moving parts.
- **Aurora Serverless v2 + RDS Data API:** DB over HTTPS, no VPC Lambdas. But Aurora is MySQL 8.0-compatible (not 8.4), and some Phase 2 tuning differs.

1. **Bootstrap** (separate small config): S3 state bucket with versioning and encryption. Backend uses `use_lockfile = true`; no DynamoDB needed.
2. **Modules:**
   - `network`: VPC, private subnets, egress per the decision above. **No NAT Gateway in dev** (it costs about $35/month).
   - `db`: RDS MySQL 8.4, parameter group (slow log), backups, private access only
   - `queue`: SQS + DLQ (`maxReceiveCount` about 5; visibility timeout at least 6× the worker timeout)
   - `compute`: API Gateway HTTP API → API Lambda; SQS event source mapping → worker Lambda (Node.js 24, arm64, esbuild bundles, `ReportBatchItemFailures`, maximum concurrency about 2 so MySQL isn't flooded; no RDS Proxy needed at this scale)
   - `secrets`: Strava, Anthropic, token-encryption key, feedback-link signing key
   - `email`: SES domain identity (DKIM + custom MAIL FROM DNS records), configuration set, and a worker IAM policy scoped to that identity
   - `api domain`: ACM certificate for `api.<domain>` in ap-southeast-2 (HTTP APIs are regional), validated by a Route 53 DNS record and renewed automatically; API Gateway custom domain with TLS 1.2 minimum and an API mapping; Route 53 alias record; default `execute-api` endpoint disabled so the custom domain is the only way in
   - `monitoring`: alarms for DLQ depth, 5xx rate, worker errors, AI spend; AWS Budget alarm
3. **Environments:** `infra/envs/dev` and `infra/envs/prod` (separate state).
4. **Learn:** `plan` diffs, `import`, `moved` blocks, `for_each`, variables and outputs, `tflint`, `checkov` or `trivy`.

**Set the AWS Budget alarm before the first `apply`.**

---

## Phase 5: CI/CD with GitHub Actions (week 4)

**On pull request:**

- `pre-commit run --all-files` (enforces the hooks even for anyone who skipped `pre-commit install` or used `--no-verify`)
- `biome ci`, `tsc --noEmit`, unit tests (all external calls faked)
- Integration tests against a `mysql:8.4` service container; run migrations up, down and up again
- `terraform fmt -check`, `validate`, `tflint`, `checkov`; post `plan` output as a PR comment
- Claude Code GitHub Action for AI PR review

**On merge to `main`:**

1. Bundle each Lambda with esbuild and upload the zips (Terraform updates the functions)
2. `terraform apply` on dev
3. Run migrations
4. Smoke test: send a fake webhook and expect a 200 and a queued job
5. Prod: same steps behind a GitHub Environment with required manual approval

**Auth:** GitHub OIDC → AWS IAM role. No stored AWS keys.

### AI in the pipeline (primary learning goal)

There are two different things here: **testing the AI feature itself** (evals) and **using AI to help ship code** (review, plan analysis). Build the deterministic part of each first, then add the model on top.

1. **Eval suite** (`tests/evals/`): about 20 fixed synthetic training scenarios. Each run checks:
   - *Deterministic rules:* output matches the Zod schema; no hard session after 3 hard days; acute:chronic ratio above 1.5 → reduced intensity; no medical advice.
   - *LLM-as-judge:* Haiku scores quality against a written rubric. Learn its limits: judge drift, position bias, and why rubrics need examples.
   - Results compared with a committed baseline (`tests/evals/baseline.json`); a drop in pass rate fails the job.
2. **Eval gate on PRs:** runs only when prompts, output schemas or domain safety rules change (`paths:` filter), so ordinary PRs cost nothing. Hard cap on calls per run; cost and token totals written to the job summary.
3. **Nightly eval:** the full suite against the current model, to catch model or provider drift. Opens a GitHub issue on regression.
4. **Query-plan report on migration PRs** (ties to Phase 2): when `migrations/` changes, CI seeds MySQL, runs `EXPLAIN ANALYZE` on a list of key queries (`tests/perf/queries.sql`) before and after the migration, and posts the diff as a PR comment. Then Claude summarizes what changed and why it matters (e.g. "query X now avoids a filesort").
5. **Claude Code GitHub Action** for PR review, told to check the hexagonal dependency rule, Strava compliance and migration reversibility.

**Security for AI in CI:** PR titles, bodies and diffs are untrusted input to the model (prompt injection), so AI jobs get read-only `permissions:` and no deploy credentials. Never run AI jobs with secrets on `pull_request_target`. Use a separate Anthropic API key for CI with its own spend limit. Evals use synthetic data only, and logs passed to a model must not contain Strava data or secrets.

---

## Phase 6: Hardening

- Retries with exponential backoff; DLQ alarm; replay tool for DLQ messages
- Strava 429 handling with a rate-limit budget shared across workers
- Deauthorization: on `authorized: "false"`, revoke tokens and delete the athlete's data
- Structured JSON logs with a correlation ID from webhook to notification
- Data export and deletion on request
- Make the Strava base URL and auth-header style configurable ahead of the 2027 changes

---

## Costs to watch

- **Anthropic API:** pay-as-you-go on your Console account, separate from a Claude subscription. Send summaries, not raw streams; use prompt caching; use Haiku where possible; set caps.
- **AWS:** RDS and NAT Gateways are the usual surprises. Use the smallest instance class and the free tier where eligible, and stop dev RDS when you're not using it.

## Suggested order

Webhook + OAuth locally → MySQL schema → mocked AI → real AI → MCP → email notifications → Terraform (dev) → CI/CD → prod → hardening. Contact Strava now.
