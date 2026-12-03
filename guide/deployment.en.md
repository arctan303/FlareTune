# Deployment and Setup

[简体中文](deployment.md) · [English](deployment.en.md)

> **Start with an empty D1 database.** Prepare a Worker, an empty D1 database, a private R2 bucket, and a YouTube KV namespace. Complete initial setup in the browser after deployment.

## Free allowances and costs

FlareTune's core only needs Workers, D1 and private R2—no VPS—and is optimized for Cloudflare's free plan. Reference allowances below are per Cloudflare account and shared with your other apps:

| Service | Free allowance and boundaries |
| --- | --- |
| [R2 Standard](https://developers.cloudflare.com/r2/pricing/) | 10 GB-month storage, 1M Class A and 10M Class B operations per month; no egress fees for direct R2 reads. Storage is averaged over daily peaks and includes artwork and lyrics; overages are billed, and Infrequent Access is not included |
| [Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) | 100,000 dynamic requests/day and 10 ms CPU time per request; large uploads can still approach limits |
| [D1 Free](https://developers.cloudflare.com/d1/platform/pricing/) | 5M rows read/day, 100k rows written/day, 5 GB total storage across the account |
| [Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) | Static asset requests are free; private audio requires authentication through the Worker and does not count as free static requests |

Staying at zero cost depends on actual usage. Enabling R2 requires completing Cloudflare's billing onboarding, and free allowances are not hard spending caps—monitor usage and configure alerts. AI models, custom domains and optional external services may have separate costs.

## Deployment method

The root `wrangler.toml` declares the Worker, Static Assets, D1, private R2, plus `YTM_KV` and the same-Worker SQLite Durable Object `YTM_MEDIA_RUNTIME` (`ytm-media-v1` migration) used by built-in YouTube Music. Keep these bindings and migrations when customizing your Wrangler configuration.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

Default names and empty IDs in `wrangler.toml` are placeholders for your own account. New instances start with an empty D1 database; initial schema setup runs inside the app, so you do not need to run `wrangler d1 migrations apply`. For manual CLI deployment, verify your target account and bindings, then run `npm run deploy`. See [Cloudflare Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/).

## First installation

1. Start deployment from the public repository and create or bind a Worker, empty D1 database, private R2 bucket, YouTube KV namespace and Static Assets in your own account. Set a random `SETUP_SECRET` of at least 32 characters (see `.dev.vars.example`).
2. Open the deployed URL to start the setup wizard. Verify `SETUP_SECRET` first (this step does not write to D1; the verification token stays in page memory and expires after 10 minutes).
3. Create the first administrator username and a password of at least 8 characters. Submitting initializes the 1.0.0 schema and initial administrator in a D1 transaction. Sign in, upload music, and optionally enable external sources under **Settings → Feature Settings → External Sources**.

`SETUP_SECRET` is not your daily login password. It also serves as the root material for deriving encryption keys for AI model keys, optional Google Client Secret, user-enabled Subsonic password copies and Xiaomi speaker credentials. Rotating `SETUP_SECRET` requires re-entering those secrets and re-enabling Subsonic / re-linking Xiaomi accounts; it cannot reset administrator accounts. See [Google sign-in](google-login.en.md) for OAuth setup.

## Backups and recovery

1. Record your code version, resource bindings and `SETUP_SECRET`. Pause uploads and writes so your D1 and R2 backups come from the same time window.
2. Export full SQL using [D1 import/export](https://developers.cloudflare.com/d1/best-practices/import-export-data/), e.g. `npx wrangler d1 export YOUR_DATABASE --remote --output=backup.sql`. Backups contain accounts and settings—never commit them to a public repository.
3. Copy all objects from your R2 bucket via the [R2 S3-compatible API](https://developers.cloudflare.com/r2/api/s3/api/), preserving object keys, content and MIME types (audio, lyrics, artwork and `users/` private images). A D1 backup alone cannot restore audio files.
4. Rehearse recovery against a separate empty D1 and private R2 first: import SQL, restore objects, and deploy the same code version and `SETUP_SECRET` to the new bindings. Sign in directly without re-running initial setup, verify favorites, playlists, playback, lyrics and user images, then switch traffic.

FlareTune does not provide one-click full backups or atomic cross-D1/R2 snapshots.
