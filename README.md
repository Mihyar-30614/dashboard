# Dashboard

Self-hosted operations dashboard that aggregates metrics from monitored applications. A **React / Vite** frontend (`web`) talks to an **Express** API (`server`) that reads app Postgres databases (read-heavy metrics), optional **nginx** access logs, and **PM2** process snapshots. Auth is invite-based with cookie sessions; administrators can compose layouts and SQL-backed widgets toward configured data sources.

## Stack

| Area        | Choice |
|------------|--------|
| Runtime    | Node.js (ECMAScript modules) |
| API        | Express, PostgreSQL (`pg`), morgan logging |
| Web        | React 18, TypeScript, Vite, TanStack Query, Gridstack, Recharts |

## Repo layout

- **`server/`** — HTTP API, poller background job, collectors (Postgres KPIs/users/activity, health checks, nginx, PM2).
- **`web/`** — SPA source; **`web/dist`** is the default Vite output (gitignored built assets).
- **`web-prod/`** — Assets the production server serves; populate from your build output (typically copy or rsync **`web/dist`** → **`web-prod/`**). Directory is gitignored.
- **`config/apps.json`** — Per-app labels, DB connection info, metric SQL snippets, HTTP health URLs, PM2 names, nginx log paths.
- **`config/widgets.json`** — Shared widget catalog (kinds, sizes, scopes); used by server validation and the web registry.
- **`config/data_sources.json`** — Read-only Postgres roles used by SQL widgets (passwords separate — see Configuration).
- **`tests/`** — All tests: `tests/server/` (API Vitest), `tests/web/` (component Vitest), `tests/e2e/` (Playwright), `tests/setup/` (shared fixtures), `tests/fixtures/` (sample data).

## Prerequisites

- Node.js compatible with dependencies (current setup targets recent LTS, e.g. 20.x).
- A **dashboard** Postgres database (credentials in `.env`) for sessions, layouts, metric history, invites, SQL widget definitions, etc. Create it from the committed snapshot: `createdb dashboard && psql dashboard < schema.sql` (regenerate `schema.sql` after schema changes — see its header).
- Access to monitored app databases plus, if enabled, **`pm2`** and nginx log directories on the host (paths configurable).

## Getting started

1. **Clone and install**

   ```bash
   npm install
   ```

2. **Environment** — Copy the example env and fill values:

   ```bash
   cp .env.example .env
   ```

   See `.env.example` for dashboard DB, sessions, first-admin bootstrap (`ADMIN_EMAIL`, `ADMIN_PASSWORD`, then run `npm run seed:admin`), `DASHBOARD_READER_PASSWORD` (shared `dashboard_reader` password for app DBs), and optional poller-related paths (`PM2_BIN`, `NGINX_LOG_DIR`).

   For local dev the browser talks to **Vite** on **`http://localhost:4210`**, which proxies `/api` to the API. Set **`APP_ORIGIN`** to include that origin so non-GET API requests from Vite succeed (comma-separated origins if you need multiple).

3. **Run**

   ```bash
   # API only (defaults to dev port derived from `.env`; often 4110)
   npm run backend:dev

   # SPA only — http://localhost:4210 — proxies `/api` to localhost:4110
   npm run dev

   # Both in one terminal
   npm run dev:all
   ```

   To disable metric polling locally: `POLLER=off npm run backend:dev`.

### Production-ish local run

```bash
npm run build                         # emits web/dist
# Copy static assets into web-prod on the server (paths/policies are host-specific).
rsync -a --delete web/dist/ web-prod/
NODE_ENV=production npm start         # serves web-prod + API on PORT (default 4010)
```

PM2 is optional; if you use it, keep an `ecosystem.config.cjs` locally (this file is gitignored so machine-specific paths do not land in the repo).

## Configuration notes

- **`DASHBOARD_READER_PASSWORD`** — Password for the shared `dashboard_reader` role on app databases (`config/apps.json` monitoring + `config/data_sources.json` SQL widgets). Set this to the same value used in `scripts/grant-readers.sh`.
- **`POLLER=off`** — Skips starting the background poller (useful for tests or API-only runs).

- **`scripts/`** — `seed-admin.js`, shell helpers (`backup.sh`, `grant-readers.sh`).

## Tests

Server tests use a separate test database. Copy the example env before running:

```bash
cp .env.test.example .env.test
# create dashboard_test if needed: createdb dashboard_test && psql dashboard_test < schema.sql
npm test              # server + web unit tests
npm run test:watch    # both in watch mode
npm run test:e2e      # Playwright (starts API + Vite automatically)
```

Tests live under **`tests/`** — `tests/server/`, `tests/web/`, `tests/e2e/`, plus `tests/setup/` and `tests/fixtures/`.

## Server board

`/server` (admins only) reports on the host: firewall, fail2ban, SSH logins, web
probing, open ports and upkeep. Settings are in `config/server.json`; add a port to
`expected_ports` to approve it.

- **Logs** — the `security-watch` job reads the fail2ban, auth and nginx access logs
  every minute into the `security_*` tables (kept one year). The app's user must be in
  the `adm` group.
- **Root snapshot** — UFW rules, port owners, certificates and updates need root.
  `sudo bash scripts/setup-server-watch.sh` installs a systemd timer that writes them to
  `/var/lib/server-watch/status.json` every 5 minutes. Re-run it after changing
  `scripts/server-watch.py`; `--remove` uninstalls it.
- **Emails** — sent for an SSH login from a new public address, a newly open port that
  isn't approved, UFW or fail2ban stopping, and the snapshot going stale.
- **Web bans** — sites arrive through cloudflared, so bans are enforced in nginx.
  `sudo bash scripts/setup-web-bans.sh` installs that; `--remove` undoes it.

## Useful scripts (root `package.json`)

| Script | Purpose |
|--------|---------|
| `npm run dev` | Vite dev server |
| `npm run backend:dev` | API with `node --watch` |
| `npm run dev:all` | API + Vite via `concurrently` |
| `npm run build` | Production web build |
| `npm start` | Production API + static `web-prod` |
| `npm run seed:admin` | Bootstrap admin user (see script / env) |
| `npm test` | Server + web Vitest |
| `npm run test:watch` | Vitest watch (server + web) |
| `npm run test:e2e` | Playwright E2E |

Automate syncing **`web/dist`** into **`web-prod/`** with whatever fits your hosts (cron, systemd, etc.).

## License

Private project (`"private": true` in `package.json`); add a license file if you publish or share the repo.

## Scheduled work

`operations/schedule.json` defines host maintenance and job-health deadlines.
Polling retains its 30-second interval and sample retention its daily interval
with a five-minute startup delay. The common runtime prevents overlapping runs,
records execution health and cancels both timers during graceful shutdown.
`POLLER=off` also excludes those jobs from status checks.

The prepared user-cron block adds a **local-only** database backup at **03:40
America/Halifax**. `scripts/backup.sh` loads the app's DB settings through the new
backup runner, writes private compressed SQL under `backups/database/`, and keeps
14 successful dumps. `BACKUP_DIR` still overrides the shell helper's destination;
cron uses the default. Backups are published only after dumping and compression
succeed. Restore with `gzip -dc archive.sql.gz | psql ...` into a separate database.
No offsite job, upload backup or configuration backup is added.

Use `npm run jobs:cron`, `jobs:install`, `jobs:check`, and `jobs:test` to preview,
install, inspect and test scheduled work. Five-minute checks report job failures
or stale execution; daily rotation bounds managed runner logs. Run the host rollout
`/mnt/storage/apps/standardize-jobs.sh` to activate; the parent `APPS_AND_PORTS.md`
describes the shared policy. Installation and PM2 restart remain unverified in the
restricted implementation session.
