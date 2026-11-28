# CLAUDE.md

Context for Claude Code. Read this first, then `docs/PLAN.md` for the phased build plan.

## Project

**strava-ai-coach**: a learning project. When a user posts a new Strava activity, a Strava webhook triggers the app. The app pulls the user's recent training, asks an LLM (Claude) for a next-workout suggestion, and sends the user a notification.

The owner is building this to get hands-on experience with: webhooks and async processing, MySQL design and tuning, MCP (Model Context Protocol), Terraform, and CI/CD with GitHub Actions. **Teach as you go:** when you introduce a concept from that list, explain briefly why it's done that way.

## Hard constraints: Strava API compliance

Strava's API policy (as of late 2026) prohibits using Strava API data in AI applications, including prompts, embeddings and RAG. This covers derived and anonymized data too. The owner is asking Strava for written guidance. Until that guidance arrives:

- **Never send Strava API data to an LLM by default.** The AI layer reads only from a `TrainingDataProvider` interface. Implementations:
  - `SyntheticProvider`: generated data. **Default for dev, tests and CI.**
  - `ExportProvider`: the owner's own Strava bulk export (local files).
  - `StravaProvider`: real API data. Must be behind the feature flag `ALLOW_STRAVA_DATA_IN_AI=false`, off by default.
- **Strava webhooks are used only as a trigger.** Treat event payloads as untrusted hints. There is no signature, so check that `subscription_id` matches ours.
- **7-day cache limit** on Strava data: anything stored from the API must be purged after 7 days (partition drop job, see PLAN.md).
- Respect rate limits: 200 requests per 15 min and 2,000 per day (non-upload), shared across all athletes. Handle 429 with backoff.
- On `athlete` update events with `authorized: "false"`, delete that athlete's data.
- 2027 changes to plan for: new base URL `https://api-v3.strava.com` (from 2027-01-04); tokens must be sent in headers; use `POST https://www.strava.com/oauth/revoke` instead of `oauth/deauthorize` (retired 2027-06-01). Keep the base URL configurable.

## Stack

| Concern | Choice |
|---|---|
| Language | Python 3.12+, FastAPI, managed with `uv` |
| DB | MySQL 8.4 LTS, SQLAlchemy 2.x, Alembic migrations |
| Queue | SQS in AWS; LocalStack locally |
| AI | Anthropic API: Sonnet for suggestions, Haiku for cheap steps, behind an `LLMClient` interface |
| MCP | Python `mcp` SDK; our own server in `app/mcp_server/` |
| Notifications | Telegram bot first (behind a `Notifier` interface) |
| Cloud | AWS: API Gateway + Lambda/ECS, RDS MySQL, SQS (+DLQ), Secrets Manager, CloudWatch |
| IaC | Terraform, S3 backend with `use_lockfile = true` |
| CI/CD | GitHub Actions, OIDC to AWS (no long-lived keys) |

## Layout

```
app/
  api/          # FastAPI: OAuth routes, webhook GET (handshake) + POST (enqueue only)
  worker/       # consumes queue: refresh token → provider → AI agent → save → notify
  mcp_server/   # MCP tools: get_recent_activities, get_training_load, get_past_suggestions, get_feedback, save_suggestion
  providers/    # TrainingDataProvider + Synthetic/Export/Strava implementations
  ai/           # LLMClient, prompts (versioned), Pydantic output schemas, safety rules
  notify/       # Notifier interface + Telegram
  db/           # models, session, repositories
migrations/     # Alembic
tests/          # unit/ integration/ evals/
infra/          # modules/{network,db,queue,compute,secrets,monitoring}  envs/{dev,prod}
docs/PLAN.md
```

## Commands

```bash
docker compose up -d                 # mysql, localstack, api, worker
uv run alembic upgrade head          # apply migrations
uv run pytest tests/unit             # fast tests, no network
uv run pytest tests/integration      # needs docker compose mysql
uv run ruff check . && uv run ruff format --check . && uv run mypy app
cloudflared tunnel --url http://localhost:8000   # expose webhook locally
```

## Conventions

- **Webhook handler:** GET echoes `{"hub.challenge": ...}` only after a timing-safe check of `hub.verify_token`. POST does an idempotent insert into `webhook_events`, enqueues, and returns 200 quickly (under 2 seconds). No AI or Strava calls inside the request.
- **Idempotency:** unique key on `webhook_events (subscription_id, object_id, aspect_type, event_time)` with `INSERT ... ON DUPLICATE KEY UPDATE`.
- **AI output** must validate against a Pydantic schema. Log model, prompt version, tokens, latency and cost to `ai_calls`. Safety: no medical advice; suggest reducing intensity when the acute:chronic load ratio is above about 1.5.
- **Secrets** come only from env vars or Secrets Manager. Never commit `.env` or `*.tfvars` with real values; keep `.env.example` current. OAuth tokens are encrypted at rest.
- **DB:** `utf8mb4`, `DECIMAL` for money. Run `EXPLAIN ANALYZE` on new queries, and show the plan in the PR when adding an index. Migrations must be reversible.
- **Tests:** unit tests mock Strava, LLM and notifier. CI never calls the real LLM, except the nightly eval workflow.
- **Cost guards:** per-user daily AI call cap; Anthropic Console spend limit; AWS Budget alarm; no NAT Gateway in dev.
- Keep PRs small and phase-scoped. Follow `docs/PLAN.md` order unless the owner says otherwise.

## Current status

- [ ] Phase 1: Local setup (OAuth, webhook handshake, Compose)
- [ ] Phase 2: MySQL schema and tuning
- [ ] Phase 3: AI + MCP
- [ ] Phase 4: Terraform
- [ ] Phase 5: CI/CD
- [ ] Phase 6: Hardening
- [ ] Strava written guidance on AI use: **requested? (owner to update)**