# CLAUDE.md

Context for Claude Code. Read this first, then `docs/PLAN.md` for the phased build plan.

## Project

**strava-ai-coach**: a learning project. When a user posts a new Strava activity, a Strava webhook triggers the app. The app pulls the user's recent training, asks an LLM (Claude) for a next-workout suggestion, and sends the user a notification.

**Learning goals.** The owner already knows webhooks, async processing, MySQL fundamentals and CI/CD, so skip the basics there. What they want to learn:

1. **Database optimization (primary):** indexing strategy, reading query plans, finding and fixing slow queries, locking and concurrency. See the Phase 2 lab in PLAN.md.
2. **AI in CI/CD (primary):** eval gates for prompt changes, AI review, AI-assisted query-plan review. See Phase 5 in PLAN.md.
3. Also new: MCP (Model Context Protocol) and Terraform.

**Teach as you go** on these: explain *why*, and prefer measurements (`EXPLAIN ANALYZE` before/after, timings, rows examined) over assertions.

## Hard constraints: Strava API compliance

Strava's API policy (as of late 2026) prohibits using Strava API data in AI applications, including prompts, embeddings and RAG. This covers derived and anonymized data too. The owner is asking Strava for written guidance. Until that guidance arrives:

- **Never send Strava API data to an LLM by default.** The AI layer reads only from the `TrainingDataProvider` port. Adapters:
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
| Language | TypeScript (strict), Node.js 24 LTS, managed with `pnpm` |
| HTTP | Hono: the same app runs locally (`@hono/node-server`) and on Lambda (`hono/aws-lambda`) |
| Validation | Zod (env config, webhook payloads, AI output) |
| DB | MySQL 8.4 LTS, Kysely + `mysql2`, Kysely migrations (`up` + `down`) |
| Queue | SQS (+DLQ) in AWS; LocalStack locally |
| AI | Anthropic API (`@anthropic-ai/sdk`): Sonnet for suggestions, Haiku for cheap steps, behind the `LLMClient` port |
| MCP | `@modelcontextprotocol/sdk`; our own server in `src/adapters/inbound/mcp/` |
| Notifications | Per-user channels (`notification_channels`). Email via Amazon SES (SESv2 API, `@aws-sdk/client-sesv2`) now; SMS/push later. One `Notifier` adapter per channel; LocalStack SES locally |
| Cloud | AWS: API Gateway HTTP API → Lambda (API), SQS → Lambda (worker), RDS MySQL, Secrets Manager, CloudWatch |
| IaC | Terraform, S3 backend with `use_lockfile = true` |
| CI/CD | GitHub Actions, OIDC to AWS (no long-lived keys) |
| Quality | Biome (lint + format), `tsc --noEmit`, Vitest, pre-commit (detect-secrets) |

## Architecture: hexagonal (ports and adapters)

The core (domain + application) knows nothing about HTTP, Lambda, SQS, MySQL, Anthropic or SES. It defines **ports** (TypeScript interfaces). **Adapters** implement them. **Entrypoints** wire adapters into use cases. This is what lets the same use case run behind a local Hono server, a Lambda function, or a test with fakes.

**Dependency rule:** `domain` imports nothing from the project. `application` imports only `domain`. `adapters` import `application` and `domain`. Only `entrypoints` import adapters. Never import an adapter from the core.

```
src/
  domain/                 # pure logic, no I/O: training load (acute/chronic/ratio), safety rules, entities
  application/
    ports/                # interfaces: TrainingDataProvider, LLMClient, Notifier (one per channel), JobQueue, repositories, Clock
    use-cases/            # e.g. recordWebhookEvent, generateSuggestion, notifyAthlete, handleDeauthorization
  adapters/
    inbound/              # drive the core
      http/               # Hono app: OAuth routes, webhook GET (handshake) + POST (enqueue only)
      queue/              # worker: SQS batch → use case, partial batch failures
      mcp/                # MCP tools: get_recent_activities, get_training_load, get_past_suggestions, get_feedback, save_suggestion
    outbound/             # implement ports
      providers/          # Synthetic / Export / Strava TrainingDataProvider
      llm/                # Anthropic LLMClient, versioned prompts, Zod output schemas
      notify/             # SES email Notifier
      persistence/        # Kysely + MySQL repositories
      queue/              # SQS JobQueue
  entrypoints/            # composition roots: lambda-api, lambda-worker, local-api, local-worker, mcp-stdio
  config/                 # env parsing with Zod
migrations/               # Kysely migrations
tests/                    # unit/ integration/ evals/
docker/                   # local config for mysql and localstack
infra/                    # modules/{network,db,queue,compute,secrets,email,monitoring}  envs/{dev,prod}
docs/PLAN.md              # phased build plan
docs/decisions.md         # decision log: who decided what, and why
```

## Commands

New machine? Follow `README.md` first.

```bash
docker compose up -d                 # mysql 8.4 + localstack (SQS)
pnpm install                         # also installs git hooks (prepare script)
pnpm dev                             # local API on :8000 (Hono, reloads on change)
pnpm test                            # unit tests, no network
pnpm test:integration                # needs docker compose mysql
pnpm check                           # biome + tsc
pre-commit run --all-files           # all commit hooks
ngrok http --url=<your-static-domain> 8000   # expose webhook locally
```

## Conventions

- **Webhook handler:** GET echoes `{"hub.challenge": ...}` only after a timing-safe check of `hub.verify_token`. POST does an idempotent insert into `webhook_events`, enqueues, and returns 200 quickly (under 2 seconds). No AI or Strava calls inside the request.
- **Idempotency:** unique key on `webhook_events (subscription_id, object_id, aspect_type, event_time)` with `INSERT ... ON DUPLICATE KEY UPDATE`.
- **Lambda:** handlers in `src/entrypoints/` stay thin (parse event → call use case → map result). Create DB pools and SDK clients outside the handler so warm invocations reuse them. Worker uses SQS partial batch responses (`batchItemFailures`) and a capped maximum concurrency to protect MySQL.
- **Email (SES):** send from an address at a verified **domain** identity with DKIM, never from a Gmail/Outlook address (their DMARC policy makes SES-sent mail fail or land in spam). While the SES account is in the sandbox, recipients must be verified too.
- **Notifications:** send only to `notification_channels` rows that are enabled **and** verified (`verified_at` set). Adding an email triggers a verification link first. New channels (SMS, push) are a new `Notifier` adapter plus a registry entry; the core doesn't change. Feedback links (👍/👎) carry a signed, expiring token and open a page whose button POSTs the vote, because email security scanners automatically follow GET links. Never log message bodies or recipient addresses.
- **AI output** must validate against a Zod schema. Log model, prompt version, tokens, latency and cost to `ai_calls`. Safety: no medical advice; suggest reducing intensity when the acute:chronic load ratio is above about 1.5.
- **Secrets** come only from env vars or Secrets Manager. Never commit `.env` or `*.tfvars` with real values; keep `.env.example` current. OAuth tokens are encrypted at rest.
- **DB:** `utf8mb4`, `DECIMAL` for money. Run `EXPLAIN ANALYZE` on new queries, and show the plan in the PR when adding an index. Migrations must be reversible (every `up` has a working `down`).
- **Tests:** unit tests use in-memory fakes for ports (Strava, LLM, notifier, queue). CI never calls the real LLM, except the nightly eval workflow.
- **Dependencies:** pnpm refuses package versions newer than 7 days (`minimumReleaseAge`) to reduce supply-chain risk. Don't bypass it without a reason.
- **Cost guards:** per-user daily AI call cap; Anthropic Console spend limit; AWS Budget alarm; no NAT Gateway in dev.
- **Decisions:** record notable design decisions in `docs/decisions.md` (index row + entry). Mark them **Owner** or **Claude → accepted**; when the owner decides, ask for their reasoning rather than inventing it.
- Keep PRs small and phase-scoped. Follow `docs/PLAN.md` order unless the owner says otherwise.

## Current status

- [ ] Phase 1: Local setup (OAuth, webhook handshake, Compose)
- [ ] Phase 2: MySQL schema and tuning
- [ ] Phase 3: AI + MCP
- [ ] Phase 4: Terraform (deferred by owner; networking decision still open, see PLAN.md)
- [ ] Phase 5: CI/CD
- [ ] Phase 6: Hardening
- [ ] Strava written guidance on AI use: requested 2026-11-28, awaiting reply
