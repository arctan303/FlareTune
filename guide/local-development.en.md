# Local Development

[简体中文](local-development.md) · [English](local-development.en.md)

Welcome to FlareTune development! Everything runs locally on Wrangler's simulated bindings (D1, R2, and KV)—you do **not** need to connect to a live Cloudflare account or touch production data.

> On Windows PowerShell, substitute `npm.cmd` for `npm` if script execution policies block the `npm` shim.

---

## Setup & Running Locally

### Prerequisites
- **Node.js 22.18+** (22.x) or **24.11+** with `npm`.

### 1. Install dependencies & configure local secret

From the repository root:

```bash
npm ci
cp .dev.vars.example server/.dev.vars
```

Edit `server/.dev.vars` and set `SETUP_SECRET` to a random string of at least 32 characters. This file is git-ignored—never commit it.

> Leave local D1 empty—do **not** run manual Wrangler migration commands before first launch.

### 2. Start the local Worker and frontend

Run these in two separate terminals:

```bash
# Terminal 1: local simulated Worker (default http://127.0.0.1:8789)
npm run dev:worker
```

```bash
# Terminal 2: Vite frontend dev server (default http://127.0.0.1:3000)
npm run dev
```

Open `http://127.0.0.1:3000` in your browser to run the first-time setup wizard:
1. Enter your local `SETUP_SECRET`;
2. Create a local admin username and password;
3. Submit to initialize the simulated D1 schema and sign in.

### 3. Useful dev environment variables

By default, the frontend proxies `/api`, `/auth`, `/media`, and `/rest` to `http://127.0.0.1:8789`:
- `FLARETUNE_DEV_CLIENT_PORT`: Override the frontend port (default `3000`; fails fast if occupied).
- `FLARETUNE_DEV_WORKER_ORIGIN`: Proxy frontend requests to your own isolated dev Worker instance.

---

## Codebase Map

If you're new to the repo, skim [Architecture & Design](architecture.en.md) first, then use this map to navigate:

| Path | Responsibility |
| --- | --- |
| `client/src/instance/`, `client/src/app.jsx` | Setup/login gate and application shell |
| `client/src/components/`, `hooks/`, `store/`, `services/` | UI components, player state, and Worker API client |
| `client/src/i18n/`, `client/src/styles/` | 5-language UI catalogs and light/dark themes |
| `server/src/flaretune.js` | Worker entrypoint: `/rest` (Subsonic), `/media` (media), `/api` & `/auth` (app), and static assets |
| `server/src/instance/`, `auth/`, `routes/` | Instance lifecycle, session auth, and HTTP routes |
| `server/src/sources/` | Unified `SourceProvider` implementations (local R2, built-in YouTube Music, etc.) |
| `server/src/services/`, `subsonic/` | Lyric workbench, AI gateway, media auth, and Subsonic layer |
| `server/db/migrations-flaretune/` | Numbered database migration SQL; fresh-instance schemas are generated from it (see [Database Notes](../server/db/README.md)) |
| `tooling/` | Preview, asset/HTTP verification, i18n checks, and release scripts |

Local `dev:worker` D1/R2 state lives under `worker/.wrangler/state`. Delete that directory and restart `dev:worker` anytime you want a clean empty instance.

---

## Database Schema Changes

First-run initialization reads `server/src/instance/baseline.generated.js`, which is generated from `server/db/migrations-flaretune/`. Whenever you update the schema, keep these in sync:
1. The numbered migration SQL under `server/db/migrations-flaretune/`;
2. The regenerated baseline module and empty-install tests.

For an existing instance, check its schema and migration records as described in [Database Notes](../server/db/README.md), then apply only the missing increments.

`db:migrations:list:local` and `db:migrations:apply:local` are low-level Wrangler utilities for debugging and do not replace the app's built-in initialization flow.

---

## Testing & Verification

Run the checks relevant to your changes before opening a PR:

```bash
# Core release test suite (Web, native Worker, tooling)
npm run test:release

# Full Node test suite
npm test

# Build frontend and verify Worker static assets
npm run build

# Verify 5-language UI catalogs and public doc relative links
npm run verify:i18n

# Verify built CSS output
npm run verify:dist-css

# Worker bundle dry run (does not deploy)
npm run verify:worker

# Build and run isolated local Worker HTTP smoke tests
npm run verify:worker:preview
```

### Handy Tips
- **Run a single test file**: `node --experimental-sqlite --test <test-file>` (add `--test-concurrency=1` if tests share state).
- **Full-site local preview**: `npm run preview:worker` boots an isolated preview with sample data under `server/.wrangler/state-preview` (default `http://127.0.0.1:8790`) without touching your `dev:worker` state.
- **After editing UI copy or docs**: Always run `npm run verify:i18n` to catch missing translations or broken links.

---

## Branch Workflow

- Target everyday changes and PRs to `dev`; verified changes merge into `main`.
- Never commit personal Cloudflare resource IDs, `SETUP_SECRET`, or private `wrangler.toml` bindings. If you use Cloudflare Branch Previews, configure dedicated D1/R2 preview bindings in your own account (see [Cloudflare Previews Configuration](https://developers.cloudflare.com/workers/previews/configuration/)).

See [Contributing](../CONTRIBUTING.en.md) for full guidelines.
