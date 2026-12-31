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
- **`dashboards/<slug>/`** — Application configuration and optional metrics, widgets and layout.
- **`config/widgets.json`** — Shared widget catalog.
- **`servers/`** — Local and remote monitoring configuration.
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

- **`DASHBOARD_READER_PASSWORD`** — Password for the shared `dashboard_reader` role on app databases for monitoring and SQL widgets. Set this to the same value used in `scripts/grant-readers.sh`. The role cannot read credential columns (passwords, tokens, passkeys, push keys), so `SELECT *` fails on tables that have them: name the columns instead. Tables and columns added later are unreadable until you run the script again.
- **`POLLER=off`** — Skips starting the background poller (useful for tests or API-only runs).

- **`scripts/`** — `seed-admin.js`, shell helpers (`backup.sh`, `grant-readers.sh`).

## Offline use

The installed app opens without a connection and never signs anybody out for lack of one. It shows live data only:
offline it says so instead of showing old numbers, and loads by itself when the connection returns. A page already
open stays on screen. `web/src/lib/connection.ts` decides whether the server can be reached.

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

## Add an application

For a basic dashboard create one file, for example `dashboards/inventory/config.json`.

```json
{
  "label": "Inventory",
  "health_url": "https://inventory.example.com/health"
}
```

You can also copy [the starter config](templates/app.json). Its monitoring is
disabled until you set `enabled` to true. Run `npm run config:check` to validate
the backend configuration, layout geometry and metric handlers without polling.

The API checks app config files and existing server labels every 15 seconds.
Invalid edits leave the last working settings active and produce a log message.
The sidebar refreshes apps every 30 seconds and server names every minute.
Set `"enabled": false` to suspend app monitoring and hide its SQL source while
retaining history and saved layouts. Re-enable it using the same slug.

The directory name becomes the stable
slug for navigation, history, SQL sources and saved layouts. Use lowercase letters,
digits, hyphens and underscores, starting with a letter. Reserve `overview`,
`dashboard` and `server`. The default board shows status and uptime. The default
overview adds a pulse card and wraps after every third card. Existing saved
layouts take precedence, so add a pulse manually on a customized overview.

Optional settings in the same file include `order`, `icon` (Trophy, Hammer, Wallet,
Box, Sparkles or LayoutDashboard), `pm2_name`, `nginx_log`, `nginx_site`, `error_log`
and `db`. See [Sportly](dashboards/sportly/config.json). PM2 and log paths refer to
the dashboard machine. A reachable health URL can be remote. The Nginx helper
expects a site filename and `/var/log/nginx/<slug>.access.log`. The reader helper
targets local PostgreSQL on port 5432 and the `dashboard_reader` role. Provisioning
permissions and site logging is separate from discovery. Preview targets with
`python3 scripts/dashboard-targets.py postgres` or `python3 scripts/dashboard-targets.py nginx`.

A configured database becomes an app SQL source by default. Set `"sql_source": false`
to opt out. Use a read-only role, with credentials in the environment. Additional
standalone SQL sources can be defined in `config/extra_sources.json`.

### Custom widgets and defaults

Keep optional files beside the app's config. Only install modules from trusted
authors. The API imports executable code on startup.

- `layout.json` can provide a `layout` array of grid items with unique `id`, `kind`,
  `x`, `y`, `w`, `h` and optional `params` on a 12-column grid. The loader assigns
  the app automatically. See [the traffic board template](templates/layout.json)
  for an example that uses an app access log. The optional `widgets` array describes custom kinds.
  Give each a globally unique kind, label, description, defaultSize, scope
  (`app` or `both`), paramsSchema, handler and component. Use `group` to name the
  palette category and `refreshSeconds` (30–86400) to override the 120-second
  custom widget default. The browser reads this
  file, so keep credentials and SQL out of it.
- `metrics.js` exports named handlers receiving `(pool, appCfg, params)`. The pool
  is null for an app without a database. Optional hooks include `jobs(pool)`,
  `pulse(pool, appCfg)`, `attention({ pool, cfg, settle, item })` and
  `week({ pool, cfg, settle })`. Return arrays from attention and week.
- `widgets.tsx` exports the named React components. For a custom pulse, export
  `PulseBody` accepting `{ p }` and return the slug in the matching pulse result.
  Prefer putting this export in `pulse.tsx` to load just the summary on the
  overview. An export in `widgets.tsx` also works.

The browser refreshes live app status and traffic every 30 seconds, server
widgets and uptime every minute, and weekly summaries every two minutes.
Concurrent requests share collectors. The scheduler takes fresh 30-second
health samples independently of widget refresh periods.

Restart the API for changes to layouts, executable modules, standalone SQL
sources, host connections or server membership. Rebuild the web bundle when
adding or removing custom React components or widget definitions. A config-only
addition needs no web rebuild after the initial upgrade.

## Add a monitored server

The local board keeps its `/server` URL, saved layout and public-schema history.
For a remote board, create `servers/staging.json` on the dashboard machine.

```json
{
  "label": "Staging",
  "ssh": "dashboard-staging",
  "interval_seconds": 60,
  "expected_ports": [22, 80, 443]
}
```

Use a stable lowercase filename starting with a letter, followed by letters,
digits or underscores, up to 40 characters. The admin board appears at
`/server/staging`. The API creates a separate `monitor_staging` PostgreSQL schema
on first use. The dashboard DB role needs schema creation rights. Removing the
file leaves the server's history intact. Do not reuse an ID for another machine.

1. On the monitored Linux host, install Node 22.12+ and the existing snapshot
   timer described below. Copy only `scripts/host-agent.mjs`, `server/security/logReader.js`,
   `server/security/parse.js`, `server/security/resources.js`, `servers/local.json`,
   `scripts/setup-server-watch.sh`
   and `scripts/server-watch.py` under a root-owned directory such as
   `/opt/dashboard-agent`, preserving paths. Put `{"type":"module"}` in that
   directory's `package.json`. Adjust the remote local.json log paths and disks.
   No dashboard credentials, PostgreSQL service or npm install are needed there.
2. Give a dedicated unprivileged SSH account read access to the configured logs
   and snapshot. Restrict its dedicated public key in authorized_keys with
   `restrict,command="/usr/bin/node /opt/dashboard-agent/scripts/host-agent.mjs"`
   before the key. Match the Node path to the installation.
3. Configure the SSH alias for the dashboard service account with that identity
   and a verified host key. Check the connection as that account with
   `printf '%s' '{"source":"snapshot"}' | ssh -T -oBatchMode=yes -oStrictHostKeyChecking=yes dashboard-staging dashboard-agent`.
4. Restart the dashboard API. Each host has an independent polling job.
   Set `interval_seconds` to an integer from 15 through 300 (default 60) in
   its dashboard config. Restart the API after changing the interval.
   The job reuses a private SSH control socket across requests and polls.
   Remote reads start at the current log file. Each source can process up to
   eight 1 MiB pages per check, starting another page only within five seconds.
   Each page commits its records and cursor together. If fail2ban is catching
   up, web processing waits for the ban history.
   Check the board for stale or missing data.
   The backup indicator applies only to the dashboard host.

## Server board

`/server` (admins only) reports on the host: firewall, fail2ban, SSH logins, web
probing, open ports and upkeep. Settings are in `servers/local.json`. Add a port to
`expected_ports` to approve it.

- **Resources** — the admin board shows CPU, memory, the fullest configured
  disk and network rates. CPU and network need two consecutive samples. The
  latest readings live in the API process and reset on restart. No migration
  is required. Set `"interfaces": ["eth0"]` in the monitored machine's
  `servers/local.json` to select links. By default the collector excludes
  loopback and common container interfaces. Update existing remote agents
  with the files in step 1 to enable resource collection and paged reads.
- **Availability** — the board retains the last readings during connection
  failures. Three consecutive failed SSH connection checks trigger one email.
  A successful agent response triggers one recovery email. A missing or stale
  security snapshot is reported separately. Checks more than two intervals
  plus ten seconds overdue appear as stale.
- **Logs** — the `security-watch` job reads the fail2ban, auth and nginx access logs
  at the configured interval into the `security_*` tables (kept one year). The app's user must be in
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

### Deploy to the existing dashboard host

Run `npm run deploy -- --previous <live-commit>` from a clean, committed
checkout the first time. Supply the revision currently serving production.
Subsequent runs use `npm run deploy` and the saved live revision. Supply
`--previous` again after an out-of-band release.

This command targets the existing single PM2 process named `dashboard` running
`server/index.js` in production with polling enabled. It uses localhost on
`PORT` (default 4010), Git, flock, tar and rsync. It validates configuration,
builds the UI and checks the running release before changing files. It saves
the previous application code and live frontend, syncs the build, restarts PM2
and checks API health, HTML, entry assets and successful polling by the new PID.

On failure the command exits unsuccessfully after attempting to restore,
restart and check the previous frontend and API. A symlink under
`operations/.state/rollback` keeps PM2 on that revision until the next deploy.
The working tree stays on the candidate. A rollback uses the previous committed
dashboard and server configuration. Host cron scripts, environment, dependencies
and database contents remain shared. The deploy command creates the hourly
history table if needed.
Handle other migrations and dependency changes separately. The script rejects
lockfile changes.

## License

Private project (`"private": true` in `package.json`); add a license file if you publish or share the repo.

## Metric history

The Uptime widget supports 24h, 7d, 30d, 90d and 365d. In dashboard edit
mode, use the widget settings to pin 365d. The page picker remains unchanged.
Empty segments mean no observations. Uptime weights each recorded check
equally, so a sparse hour has less influence than a fully sampled hour.

The daily `sample-retention` job starts five minutes after startup. It keeps
at least seven days of raw samples and moves older complete UTC hours into
`metric_hourly` in transactions of up to 50,000 readings. Each app, metric
and hour retains a count, decimal sum, minimum and maximum. Summaries older
than 365 days expire. The 24h and 7d views read exact rolling windows. Longer
views include the full starting hour and combine both tables in one query.
History begins with the available samples. Expired readings cannot be recovered
from this migration.

For an existing database, `npm run history:migrate` creates the table without
changing samples. The deployment script runs this automatically. For the test
database use `node --env-file=.env.test scripts/history.mjs migrate` with
the test connection settings. Fresh databases include the table in `schema.sql`.

Before first compaction, keep a verified backup. Once the updated API is
healthy, either wait for the scheduled job or run `npm run history:compact`.
Interrupted runs resume from remaining raw rows. Per-check timestamps and
values for compacted hours require the pre-compaction backup to restore.
Older API releases and custom queries that read only `metric_samples` will
see only recent data. PostgreSQL can reuse freed space after vacuuming, so
the on-disk file size may stay unchanged.

## Scheduled work

`operations/schedule.json` defines host maintenance and job-health deadlines.
Polling retains its 30-second interval and sample retention its daily interval
with a five-minute startup delay. The common runtime prevents overlapping runs,
records execution health and cancels timers during graceful shutdown.
Each remote host adds a `security-watch-<id>` job with underscores converted
to hyphens. The local job keeps the name `security-watch`.
`POLLER=off` also excludes those jobs from status checks.

The prepared user-cron block adds a **local-only** database backup at **03:40
America/Halifax**. `scripts/backup.sh` loads the app's DB settings through the new
backup runner, writes private compressed SQL under `backups/database/`, and keeps
14 successful dumps. `BACKUP_DIR` still overrides the shell helper's destination;
cron uses the default. Before publication the job restores the compressed dump
in a private temporary PostgreSQL cluster with TCP disabled. It checks the
dump footer, SQL execution and the users, layouts, metric samples and security
events tables. A failed check fails the job and leaves earlier archives intact.

Run `npm run backup:verify` to retest the newest archive, or
`npm run backup:verify -- /path/to/trusted.sql.gz` for a specific trusted
dashboard dump. The verifier executes SQL as the temporary cluster administrator.
Use an unprivileged Linux account with PostgreSQL 18, pgvector and room for the
restored database in `/tmp`. The default binary directory is
`/usr/lib/postgresql/18/bin` and can be set with `VERIFY_PG_BIN`. The temporary
roles `seer_app` and `seer_query` match the dashboard's grants.
No offsite job, upload backup or configuration backup is added.

Use `npm run jobs:cron`, `jobs:install`, `jobs:check`, and `jobs:test` to preview,
install, inspect and test scheduled work. Five-minute checks report job failures
or stale execution. The cron run emails `ALERT_EMAIL` (or `ADMIN_EMAIL`) when a job fails two checks in a row
and again when it recovers. It works while the API or database is down, but not if cron or the host is. Running
`jobs:check` yourself never sends email. Daily rotation bounds managed runner logs. The existing database cron job picks up the verifier automatically.
