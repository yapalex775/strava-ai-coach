# strava-ai-coach

When you post a new Strava activity, a Strava webhook triggers this app. It looks at your recent training, asks Claude for a next-workout suggestion, and emails it to you.

It's a learning project. The build plan is in [docs/PLAN.md](docs/PLAN.md), the conventions are in [CLAUDE.md](CLAUDE.md), and the reasoning behind design choices is in the [decision log](docs/decisions.md).

> **Strava data and AI:** until Strava gives written guidance, real Strava API data is never sent to the AI. Development uses generated (synthetic) training data. See "Hard constraints" in CLAUDE.md.

---

## Setting up a new computer

Follow these steps in order. The examples use macOS commands; on Linux, use your package manager instead of Homebrew.

### 1. Prerequisites

| Tool | Why | Install |
| --- | --- | --- |
| Git | Source control | Usually preinstalled. Otherwise `xcode-select --install` |
| Docker Desktop | Runs MySQL and LocalStack (a local copy of AWS SQS) | [docker.com](https://www.docker.com/products/docker-desktop/), then start it |
| Node.js (any recent version) | Needed only to install pnpm. pnpm then downloads Node 24 for this project. | [nodejs.org](https://nodejs.org) or `brew install node` |
| pnpm 10.14 or newer | Installs dependencies and runs scripts | `npm install -g pnpm` |
| uv | Installs pre-commit and detect-secrets (Python tools) | `curl -LsSf https://astral.sh/uv/install.sh \| sh` |
| pre-commit | Runs checks on every commit | `uv tool install pre-commit` |
| ngrok | Gives Strava a public URL for your local webhook | `brew install ngrok`, then see step 5 |
| MySQL 8.4 client (optional) | Inspect the database from a terminal | `brew install mysql-client@8.4`, then add `/opt/homebrew/opt/mysql-client@8.4/bin` to your `PATH` |
| AWS CLI (later) | Phase 4 onwards | `brew install awscli` |

Install **pre-commit before running `pnpm install`**, because `pnpm install` sets up the git hooks automatically.

> **Homebrew on older macOS:** on macOS versions Homebrew no longer fully supports (for example macOS 14), `brew install` may compile tools from source, which can take hours. If a brew install starts building Rust or LLVM, stop it and use the alternative in the table.

### 2. Clone and install

```bash
git clone git@github.com:yapalex775/strava-ai-coach.git
cd strava-ai-coach
pnpm install
```

`pnpm install` does three things:

- Downloads Node 24 for this project only (set by `devEngines` in `package.json`). Your global Node is unchanged.
- Installs dependencies. pnpm refuses package versions published less than 7 days ago, as a supply-chain safety measure.
- Runs `pre-commit install`, which turns on the git hooks. If you see `WARNING: pre-commit not found`, install it (step 1) and run `pre-commit install`.

### 3. Configure environment variables

```bash
cp .env.example .env
```

Fill in `.env`. Never commit it; `.gitignore` already excludes it.

- `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET`: from [strava.com/settings/api](https://www.strava.com/settings/api). Set **Authorization Callback Domain** to `localhost`.
- Other values are explained by comments in `.env.example`.

**Moving from another computer?** Copy your existing `.env` through a password manager or another secure channel, not through git, chat or email.

### 4. Start local services

```bash
docker compose up -d
docker compose ps        # both should show "healthy" after about 30 seconds
```

This starts:

- **MySQL 8.4** on `localhost:3306` (database `coach`, user `coach`, password `coach`; local only). Queries slower than 0.5s go to the slow log: `docker exec coach-mysql tail -f /var/lib/mysql/slow.log` <!-- pragma: allowlist secret -->
- **LocalStack** on `localhost:4566`, with the SQS queues `webhook-events` and `webhook-events-dlq` created automatically.

### 5. Set up ngrok (needed from the webhook step onwards)

1. Create a free account at [ngrok.com](https://ngrok.com) and run `ngrok config add-authtoken <your-token>`.
2. In the ngrok dashboard, open **Domains** and note your free static domain.
3. Expose the local API with `ngrok http --url=<your-static-domain> 8000`

Your static domain belongs to your ngrok account, not your computer, so it stays the same on a new machine. The Strava webhook subscription keeps working without being recreated.

### 6. Check that everything works

```bash
pnpm check               # lint, format check, type check
pnpm test                # unit tests
pre-commit run --all-files
pnpm dev                 # starts the API on http://localhost:8000
curl localhost:8000/health   # in another terminal → {"status":"ok"}
```

---

## Everyday commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Run the API locally, restarting on file changes |
| `pnpm test` / `pnpm test:watch` | Unit tests (no network) |
| `pnpm test:integration` | Integration tests (needs `docker compose up -d`) |
| `pnpm check` | Biome (lint + format check) and TypeScript type check |
| `pnpm format` | Auto-fix formatting and safe lint issues |
| `docker compose down` | Stop MySQL and LocalStack (data is kept) |
| `docker compose down -v` | Stop them and **delete** local data |

## Troubleshooting

- **Port 3306 or 4566 already in use:** another MySQL or LocalStack is running. Stop it, or change the left-hand port in `docker-compose.yml`.
- **`docker compose` can't connect:** Docker Desktop isn't running.
- **Commits aren't checked:** the hooks aren't installed. Run `pre-commit install`.
- **LocalStack asks for an auth token:** newer LocalStack versions may require a free account. Put `LOCALSTACK_AUTH_TOKEN=...` in `.env` and restart with `docker compose up -d`.
- **`pnpm install` refuses a package as too new:** that's the 7-day supply-chain rule (`minimumReleaseAge` in `pnpm-workspace.yaml`). Use an older version or wait a few days.
