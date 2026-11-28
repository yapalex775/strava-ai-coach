# Decision log

Why this project is built the way it is. Each decision records **who made it**, the reasoning, and what it commits us to, so later changes can be weighed against the original intent.

**Decided by:**

- **Owner**: the project owner's call.
- **Claude → accepted**: suggested by Claude Code and accepted by the owner.
- **Baseline**: already part of the original plan before this log started (2026-11-28).

**Adding a decision:** add a row to the index and an entry below it with the next free ID. If a decision is reversed, don't delete it: set its status to *Superseded by D-0xx* and add the new decision.

## Index

| ID | Date | Decision | Decided by | Status | Reasoning | Consequences |
| --- | --- | --- | --- | --- | --- | --- |
| [D-001](#d-001-typescript-over-python) | 2026-11-28 | TypeScript (Node 24) over Python | Owner | Accepted | More familiar | Stack rewritten before any code; Zod, Kysely and Hono replace Pydantic, SQLAlchemy and FastAPI |
| [D-002](#d-002-aws-lambda-for-compute) | 2026-11-28 | AWS Lambda over a long-running server or containers | Owner | Accepted | *Owner to add* | Thin handlers; VPC egress question for RDS (O-1); cold starts; no always-on cost |
| [D-003](#d-003-hexagonal-architecture) | 2026-11-28 | Hexagonal (ports and adapters) architecture | Owner | Accepted | *Owner to add* | Same use cases run behind Hono, Lambda and tests; lint rules enforce the dependency direction; more files |
| [D-004](#d-004-amazon-ses-email-over-telegram) | 2026-11-28 | Amazon SES email over Telegram | Owner | Accepted | More people check email than Telegram | Own domain needed; SES sandbox; feedback links must POST to confirm |
| [D-005](#d-005-buy-a-domain-for-email-and-the-api) | 2026-11-28 | Buy a domain for email sending and `api.<domain>` | Owner | Accepted | Required for SES email authentication; cleaner API URL | Yearly domain cost; DNS in Terraform; name still open (O-2) |
| [D-006](#d-006-learning-goals) | 2026-11-28 | Learning goals: DB optimization and AI in CI/CD | Owner | Accepted | Already knows webhooks, async, MySQL basics and CI/CD | Phase 2 becomes an optimization lab; Phase 5 gains AI-in-pipeline work |
| [D-007](#d-007-defer-terraform) | 2026-11-28 | Defer Phase 4 (Terraform) | Owner | Accepted | Build locally first | Networking decision stays open (O-1); no AWS spend yet |
| [D-008](#d-008-no-google-sign-in-strava-oauth-is-the-sign-in) | 2026-11-28 | Skip Google sign-in; Strava OAuth is the sign-in | Owner | Accepted | Strava OAuth is required anyway | One login flow; we verify email addresses ourselves (D-009) |
| [D-009](#d-009-per-user-notification-settings) | 2026-11-28 | Per-user notification settings; email now, SMS/push later | Owner | Accepted | Users choose how to be notified | `notification_channels` table; one `Notifier` per channel; verification before first send |
| [D-010](#d-010-ngrok-for-local-webhooks) | 2026-11-28 | ngrok static domain over cloudflared quick tunnels | Claude → accepted | Accepted | Strava allows one subscription per app; a fixed URL avoids recreating it | Needs an ngrok account; free-tier limits |
| [D-011](#d-011-hono-for-http) | 2026-11-28 | Hono for HTTP | Claude → accepted | Accepted | Same app on Node locally and on Lambda | API Gateway specifics only tested in AWS |
| [D-012](#d-012-kysely-for-database-access) | 2026-11-28 | Kysely over Drizzle or Prisma | Claude → accepted | Accepted | Real `down` migrations; close to SQL | SQL-like queries by hand; no ORM conveniences |
| [D-013](#d-013-pnpm-with-supply-chain-guards) | 2026-11-28 | pnpm with supply-chain guards and per-project Node | Claude → accepted | Accepted | Safer installs; no global Node changes | New package versions wait 7 days; install scripts need approval |
| [D-014](#d-014-biome-and-tsc) | 2026-11-28 | Biome + `tsc`; Biome limited to code and JSON | Claude → accepted | Accepted | One fast lint/format tool | Markdown isn't auto-formatted |
| [D-015](#d-015-api-gateway-http-api) | 2026-11-28 | API Gateway HTTP API (not REST API or Function URL) | Claude → accepted | Accepted | Cheaper, faster; REST-only features unneeded | No WAF or API keys unless we switch |
| [D-016](#d-016-capped-worker-concurrency-instead-of-rds-proxy) | 2026-11-28 | Capped worker concurrency instead of RDS Proxy | Claude → accepted | Accepted | Protects MySQL without about $20/month | Throughput capped; bursts wait in SQS |
| [D-017](#d-017-compose-runs-dependencies-only) | 2026-11-28 | Compose runs dependencies only; API and worker on host | Claude → accepted | Accepted | They're Lambdas in AWS; faster reloads | Developers need Node and pnpm locally |
| [D-018](#d-018-pre-commit-hooks-installed-by-pnpm) | 2026-11-28 | pre-commit installed by `pnpm install`, enforced in CI | Claude → accepted | Accepted | Git can't auto-install hooks | Developers need uv and pre-commit; CI is the real gate |

**Baseline (in the original plan):** MySQL 8.4 LTS; SQS with a dead-letter queue; Terraform with an S3 backend; GitHub Actions with OIDC to AWS; the Strava compliance rules in `CLAUDE.md`.

## Open decisions

| ID | Question | Notes |
| --- | --- | --- |
| O-1 | How VPC-attached Lambdas reach the internet without a NAT Gateway | NAT instance (front-runner, about $3–4/month), split worker, or Aurora Serverless + Data API. Decide at the start of Phase 4. |
| O-2 | Domain name | Available on 2026-11-28 (check again before buying): restdaycoach, easydaycoach, loadratio, recoverycue, workoutnudge (.com/.dev/.app); zone2coach, trainnext, paceprompt (.dev/.app). Avoid "Strava" in the name (brand guidelines). |
| O-3 | Domain registrar | Route 53 suggested, so Terraform manages SES, ACM and `api.` DNS records in one place. Check that domain registration is available on the AWS plan. |
| O-4 | More notification channels | SMS (AWS End User Messaging; per-message cost, Australian sender rules) and/or web push (service worker + VAPID keys). SES production access once there is more than one user. |
| O-5 | Strava written guidance on AI use | Requested 2026-11-28. Until it arrives, Strava API data never reaches the LLM. |

---

## Owner decisions

### D-001: TypeScript over Python

- **Context:** the original plan used Python (FastAPI, SQLAlchemy, Alembic). No code existed yet.
- **Options:** keep Python; switch to TypeScript.
- **Decision:** TypeScript (strict) on Node.js 24 LTS.
- **Reasoning:** the owner is more familiar with TypeScript. Claude agreed: the official MCP SDK's TypeScript version is the reference implementation, and one language covers handlers, MCP server and tests.
- **Consequences:** CLAUDE.md and PLAN.md rewritten for Hono, Zod, Kysely, Biome and Vitest. Python's Pydantic/SQLAlchemy polish is given up; the TypeScript equivalents cover our needs.

### D-002: AWS Lambda for compute

- **Context:** the original plan left "Lambda or ECS" open.
- **Options:** Lambda functions; containers on ECS Fargate; a long-running server.
- **Decision:** Lambda: an API function behind API Gateway and a worker triggered by SQS.
- **Reasoning:** *Owner to add.*
- **Consequences:** handlers stay thin and clients are created outside them for reuse across warm invocations. A Lambda that reaches private RDS has no internet access without NAT (O-1). Cold starts are possible; nothing costs money while idle.

### D-003: Hexagonal architecture

- **Context:** the code needs to run behind a local server, Lambda, and tests.
- **Options:** layered folders by technical role; hexagonal (ports and adapters).
- **Decision:** hexagonal. `domain` and `application` define ports; adapters implement them; entrypoints wire them.
- **Reasoning:** *Owner to add.*
- **Consequences:** the same use cases run behind Hono, Lambda, an MCP server and test fakes. Biome's `noRestrictedImports` rules fail the lint if the core imports an adapter. More files and indirection than a flat layout.

### D-004: Amazon SES email over Telegram

- **Context:** Claude suggested a Telegram bot first (free, simple API, buttons for feedback).
- **Options:** Telegram; email via SES; SMS; WhatsApp.
- **Decision:** email via Amazon SES.
- **Reasoning:** more people check email than use Telegram.
- **Consequences:** sending requires our own domain with DKIM and a custom MAIL FROM (D-005); sending "From" a Gmail address through SES fails Gmail's DMARC policy. The SES sandbox only allows verified recipients until production access is granted. Email security scanners follow GET links automatically, so 👍/👎 links open a page whose button POSTs the vote.

### D-005: Buy a domain for email and the API

- **Context:** SES needs a verified domain; the API needs a stable public URL in AWS.
- **Options:** buy a domain; use only the default `execute-api` URL and no real email.
- **Decision:** buy one domain for sending email (`coach@<domain>`, MAIL FROM `bounce.<domain>`) and the API (`api.<domain>`).
- **Reasoning:** required for authenticated email; a custom domain is cleaner than the generated API Gateway URL.
- **Consequences:** about $12–20/year plus DNS hosting. The API custom domain uses a free ACM certificate in ap-southeast-2 (DNS-validated, auto-renewed), TLS 1.2 minimum, and the default `execute-api` endpoint disabled. Name and registrar are open (O-2, O-3).

### D-006: Learning goals

- **Context:** the original goals included webhooks, async processing, MySQL and CI/CD.
- **Decision:** primary goals are **database optimization** (indexing, query plans, slow-query fixing, locking) and **AI in CI/CD** (eval gates, AI review). MCP and Terraform remain secondary goals.
- **Reasoning:** the owner already knows webhooks, async processing, MySQL basics and CI/CD.
- **Consequences:** Phase 2 is an 11-exercise optimization lab on a million-row synthetic dataset; Phase 5 adds evals, an eval gate on prompt changes, and a query-plan report on migration PRs. Less explanation of the basics.

### D-007: Defer Terraform

- **Decision:** Phase 4 waits until the app works locally.
- **Reasoning:** build and learn locally before spending on AWS.
- **Consequences:** O-1 stays open; no AWS resources or costs yet.

### D-008: No Google sign-in; Strava OAuth is the sign-in

- **Context:** the owner proposed Google sign-in, to get a verified email address. Strava's API doesn't return the athlete's email, and Strava OAuth is required either way, because webhooks only arrive for athletes who authorized the app.
- **Options:** Google sign-in (direct OIDC or Amazon Cognito) before connecting Strava; Strava OAuth only.
- **Decision:** Strava OAuth only. The callback identifies the athlete and sets a signed, HTTP-only session cookie.
- **Reasoning:** Strava OAuth is unavoidable, so it doubles as sign-in and avoids a second login system.
- **Consequences:** no identity provider vouches for the email address, so we verify it ourselves (D-009). Google sign-in can be added later without changing the core.

### D-009: Per-user notification settings

- **Context:** after D-008, users need a way to say where notifications go.
- **Decision:** per-user notification channels, configurable by the user. Email is the only channel for now; SMS or push may follow (O-4).
- **Reasoning:** users choose how they're notified, and the model should not need redesigning when channels are added.
- **Consequences (Claude's design):**
  - Table `notification_channels`: `athlete_id`, `channel`, `destination`, `enabled`, `verified_at`, timestamps; `UNIQUE (athlete_id, channel, destination)`. `channel` is `VARCHAR(20)` with a `CHECK` constraint, not `ENUM`, so adding a channel is a constraint change instead of a table rebuild (a Phase 2 exercise compares the two).
  - `Notifier` is a port with one adapter per channel (`SesEmailNotifier` now). The `notifyAthlete` use case sends through every enabled, verified channel via a channel → notifier registry.
  - Adding an email sends a verification link (signed, expiring token; confirm by POST). Only verified addresses receive messages, which protects SES sender reputation.

## Accepted suggestions

### D-010: ngrok for local webhooks

- **Options:** cloudflared quick tunnel (no account, random URL each run); ngrok (account, one free static domain).
- **Decision:** ngrok with its static domain.
- **Reasoning:** Strava allows one webhook subscription per app, tied to the callback URL; a fixed URL means subscribing once. The domain belongs to the ngrok account, so it survives moving computers.
- **Consequences:** an ngrok account and authtoken per developer; free-tier bandwidth limits.

### D-011: Hono for HTTP

- **Decision:** Hono, served by `@hono/node-server` locally and wrapped by `hono/aws-lambda` in AWS.
- **Reasoning:** one app, two runtimes, no rewrite; tests call `app.request()` directly.
- **Consequences:** local runs cover routing and handlers; API Gateway behavior (IAM, timeouts, payload format) is only tested in AWS.

### D-012: Kysely for database access

- **Options:** Kysely; Drizzle; Prisma.
- **Decision:** Kysely with `mysql2`.
- **Reasoning:** Kysely migrations have `up` and `down`, which the reversible-migrations rule needs; Drizzle and Prisma don't generate down migrations. Queries stay close to SQL, which helps the optimization work.
- **Consequences:** queries and migrations are written by hand; no ORM features like relation loading.

### D-013: pnpm with supply-chain guards

- **Decision:** pnpm, with `minimumReleaseAge` of 7 days, an install-script allowlist (`allowBuilds`, currently only esbuild), and Node 24 downloaded per project via `devEngines.runtime`.
- **Reasoning:** most malicious package releases are caught within days; blocking install scripts by default removes a common attack path; per-project Node avoids changing the machine's global Node.
- **Consequences:** brand-new package versions are refused for a week; a new dependency with an install script needs explicit approval.

### D-014: Biome and tsc

- **Decision:** Biome for lint and format, `tsc --noEmit` for type checking. Biome ignores Markdown.
- **Reasoning:** one fast tool instead of ESLint + Prettier; `tsc` is the only full type checker. Biome padded Markdown tables to equal width, which made doc diffs unreadable.
- **Consequences:** Markdown isn't auto-formatted; the editor's Markdown linter is the guide.

### D-015: API Gateway HTTP API

- **Options:** REST API; HTTP API; Lambda Function URL.
- **Decision:** HTTP API in front of the API Lambda.
- **Reasoning:** up to about 70% cheaper per request than REST API, with lower latency; REST-only features (API keys, usage plans, request transformation, WAF) aren't needed because Strava can't send API keys anyway. Over a Function URL, it adds throttling and access logs.
- **Consequences:** switching to REST API later if WAF becomes necessary. Custom domain uses a regional ACM certificate.

### D-016: Capped worker concurrency instead of RDS Proxy

- **Decision:** SQS event source mapping with maximum concurrency about 2, partial batch failure reporting, and a small connection pool per Lambda.
- **Reasoning:** limits MySQL connections without RDS Proxy's minimum of about $20/month.
- **Consequences:** throughput is capped; bursts wait in the queue. Revisit if traffic grows.

### D-017: Compose runs dependencies only

- **Decision:** Docker Compose runs MySQL and LocalStack; the API and worker run on the host with pnpm.
- **Reasoning:** in AWS they're Lambda functions, not containers; running on the host gives fast reloads.
- **Consequences:** developers need Node and pnpm installed, not just Docker.

### D-018: pre-commit hooks installed by pnpm

- **Options:** pre-commit; husky; lefthook.
- **Decision:** pre-commit, installed automatically by the `prepare` script during `pnpm install`, and run in CI from Phase 5.
- **Reasoning:** Git deliberately can't install hooks on clone; `prepare` is the closest thing to automatic. Hooks can be skipped locally (`--no-verify`), so CI is the real enforcement. detect-secrets is a Python tool, so pre-commit fits.
- **Consequences:** developers need uv and pre-commit installed; without them, `pnpm install` prints a warning and hooks stay off.
