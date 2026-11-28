# Build Plan: strava-ai-coach

AI workout suggestions triggered by Strava webhooks. Learning goals: webhooks and async processing, MySQL, MCP, Terraform, CI/CD.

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
Strava ──POST event──▶ API (webhook) ──enqueue──▶ SQS ──▶ Worker
                         │ 200 in <2s                     │
                         ▼                                ├─ refresh OAuth token (row lock)
                     MySQL (event log,                    ├─ provider.get_recent(28d)
                     idempotency)                         ├─ AI agent ⇄ MCP server (tools)
                                                          ├─ save suggestion + ai_calls row
                                                          └─ notify (Telegram)
```

- Webhook POSTs have **no signature**. Verify `subscription_id`, then use the event only as a hint to fetch fresh data.
- **Analysis window:** time-based, not count-based. Acute load = last 7 days; chronic load = last 28 days; plus the activity that triggered the event. Fetch on demand (one list call with `after=` and `per_page=100`) instead of storing long-term.

---

## Phase 1: Local setup (week 1)

1. **Install:** Docker Desktop, `uv`, Terraform, AWS CLI, `gh`, `cloudflared` (or ngrok), a MySQL client (Workbench or DBeaver), pre-commit, VS Code + Claude Code extension.
2. **Strava app:** strava.com/settings/api. Set the Authorization Callback Domain to `localhost`.
3. **Repo skeleton:** see the layout in `CLAUDE.md`. Add `.env.example`, `.gitignore` (`.env`, `*.tfvars`, `.terraform/`), `.pre-commit-config.yaml` (ruff, mypy, terraform fmt, detect-secrets).
4. **Docker Compose:** `api`, `worker`, `mysql:8.4` (slow log on), `localstack` (SQS, Secrets Manager).
5. **OAuth:** `/auth/strava` → consent (`activity:read_all`) → `/auth/callback` → store encrypted tokens. Implement refresh (access tokens last about 6 hours).
6. **Webhook:**
   - `GET /webhooks/strava`: timing-safe check of `hub.verify_token`, return `{"hub.challenge": "<value>"}` with status 200.
   - `POST /webhooks/strava`: idempotent insert, enqueue, return 200.
   - Expose with `cloudflared tunnel --url http://localhost:8000`, then create the subscription (form data): `POST https://www.strava.com/api/v3/push_subscriptions` with `client_id`, `client_secret`, `callback_url`, `verify_token`. Only one subscription is allowed per app.
7. **Verify:** create a manual activity on Strava and check that the event lands in `webhook_events` and the worker picks it up.

**Done when:** a new Strava activity produces a queued job and a log line from the worker.

---

## Phase 2: MySQL design and tuning (ongoing)

**Tables:** `athletes`, `oauth_tokens`, `webhook_events`, `activities_cache`, `suggestions`, `suggestion_feedback`, `ai_calls`.

| Practice | Where |
|---|---|
| Idempotency via constraint | `UNIQUE (subscription_id, object_id, aspect_type, event_time)` + `INSERT … ON DUPLICATE KEY UPDATE` |
| Composite / covering index | `activities_cache INDEX (athlete_id, start_date DESC)`; verify with `EXPLAIN ANALYZE`; watch for `type: ALL` and `Using filesort` |
| Partitioning for retention | `activities_cache PARTITION BY RANGE (TO_DAYS(fetched_at))`; daily job runs `DROP PARTITION` for anything older than 7 days (instant, unlike `DELETE`). Lesson: every unique key must include the partition column. |
| Concurrency | Token refresh uses `SELECT … FOR UPDATE` or a `version` column (optimistic locking) |
| Types | `utf8mb4`; `DECIMAL(10,6)` for AI cost; `JSON` for raw AI output plus a generated column with an index on queried fields |
| Observability | `slow_query_log=ON`, `long_query_time=0.5`; `performance_schema`; `sys.statements_with_full_table_scans` |
| App side | SQLAlchemy connection pool; avoid N+1 queries; reversible Alembic migrations tested in CI |

**Exercise:** seed 1M synthetic rows, then benchmark key queries before and after adding indexes. Record the results in `docs/db-notes.md`.

---

## Phase 3: AI + MCP (weeks 2–3)

**Order:** get it working with a plain API call first, then move data access into MCP, so you can see what MCP adds.

1. `LLMClient` interface plus an Anthropic implementation. Use Sonnet for the suggestion and Haiku for cheap steps.
2. Versioned prompt templates in `app/ai/prompts/`. Cache the static system prompt (prompt caching).
3. Pydantic output schema, e.g. `{type, duration_min, intensity_zone, rationale, caution}`. Reject and retry on invalid output.
4. Safety rules: no medical advice; suggest easier sessions when acute:chronic load is above about 1.5 or after 3 or more consecutive hard days.
5. **MCP server** (`app/mcp_server/`, Python `mcp` SDK). Tools:
   - `get_recent_activities(days)`
   - `get_training_load()`, which returns acute, chronic and the ratio
   - `get_past_suggestions(limit)`
   - `get_feedback(limit)`
   - `save_suggestion(...)`
6. The worker's agent acts as an **MCP client**: it connects to the server, lets Claude choose tools, then returns the validated suggestion.
7. Connect the same server to **Claude Desktop / Claude Code** to ask questions about your own training.
8. **Existing MCP servers for operations:** GitHub, HashiCorp Terraform, AWS Labs (CloudWatch, cost), MySQL with a **read-only** DB user.
9. **Notifications:** Telegram bot. Include 👍/👎 links that write to `suggestion_feedback`; this becomes eval data.
10. **Cost guards:** log tokens, cost and latency to `ai_calls`; per-user daily cap; Anthropic Console spend limit.

**Done when:** a new activity produces a Telegram message with a sensible suggestion, and the reasoning can be inspected via MCP from Claude Desktop.

---

## Phase 4: Terraform (week 3)

1. **Bootstrap** (separate small config): S3 state bucket with versioning and encryption. Backend uses `use_lockfile = true`; no DynamoDB needed.
2. **Modules:**
   - `network`: VPC, private subnets, VPC endpoints. **No NAT Gateway in dev** (it costs about $30+/month).
   - `db`: RDS MySQL 8.4, parameter group (slow log), backups, private access only
   - `queue`: SQS + DLQ (`maxReceiveCount` about 5)
   - `compute`: Lambda (API + worker) or ECS Fargate
   - `secrets`: Strava, Anthropic, Telegram, token-encryption key
   - `monitoring`: alarms for DLQ depth, 5xx rate, worker errors, AI spend; AWS Budget alarm
3. **Environments:** `infra/envs/dev` and `infra/envs/prod` (separate state).
4. **Learn:** `plan` diffs, `import`, `moved` blocks, `for_each`, variables and outputs, `tflint`, `checkov` or `trivy`.

**Set the AWS Budget alarm before the first `apply`.**

---

## Phase 5: CI/CD with GitHub Actions (week 4)

**On pull request:**
- `ruff`, `mypy`, unit tests (all external calls mocked)
- Integration tests against a `mysql:8.4` service container; run migrations up, down and up again
- `terraform fmt -check`, `validate`, `tflint`, `checkov`; post `plan` output as a PR comment
- Claude Code GitHub Action for AI PR review

**On merge to `main`:**
1. Build the image and push it to ECR
2. `terraform apply` on dev
3. Run migrations
4. Smoke test: send a fake webhook and expect a 200 and a queued job
5. Prod: same steps behind a GitHub Environment with required manual approval

**Auth:** GitHub OIDC → AWS IAM role. No stored AWS keys.

**Nightly:** an LLM eval workflow runs about 20 fixed training scenarios against the real model and checks the output against rules (e.g. no hard session after 3 hard days, schema valid).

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

Webhook + OAuth locally → MySQL schema → mocked AI → real AI → MCP → notifications → Terraform (dev) → CI/CD → prod → hardening. Contact Strava now.