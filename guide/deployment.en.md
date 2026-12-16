# Deployment & Setup

[简体中文](deployment.md) · [English](deployment.en.md)

FlareTune runs entirely on Cloudflare—no VPS to rent, no database server to patch. If you already have a Cloudflare account, you can have your own music hub running in about ten minutes.

> **Two things to prepare before you start:**
> 1. A Cloudflare account with **R2** enabled (Cloudflare requires a payment method to activate R2, though usage within the free tier is not charged).
> 2. A high-entropy random string of at least 32 characters for your `SETUP_SECRET` (explained below).

---

## Free Allowances and Costs

FlareTune is heavily optimized for the Cloudflare Free Tier. For personal listening or sharing with a few close friends, everyday usage typically stays well within the free allowances.

Here are Cloudflare's published free allowances for reference (note that allowances are counted **per Cloudflare account**, shared across all apps on that account):

| Cloudflare Service | Role in FlareTune | Free Allowance Reference | Practical Notes |
| --- | --- | --- | --- |
| **[R2 Standard](https://developers.cloudflare.com/r2/pricing/)** | Stores uploaded audio, covers, lyrics, and user images | 10 GB-month storage, 1M Class A ops, 10M Class B ops, **$0 egress** | Covers and lyrics count toward storage; Infrequent Access is not covered by these free allowances |
| **[Workers Free](https://developers.cloudflare.com/workers/platform/pricing/)** | Runs the backend API and authenticates media streams | 100,000 dynamic requests/day, 10 ms CPU per request | Plenty for daily listening; upload very large libraries in smaller batches |
| **[D1 Free](https://developers.cloudflare.com/d1/platform/pricing/)** | Stores accounts, catalog index, playlists, and settings | 5M row reads/day, 100k row writes/day, 5 GB total storage | FlareTune uses low-read indexing and cache reconciliation to keep reads tiny |
| **[Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)** | Serves the Web frontend bundle | Unlimited free static requests | Private audio requires auth through the Worker and counts as Worker requests |

> **A note on billing**
> Free allowances are not hard spending caps—usage above them is billed by Cloudflare. Consider enabling usage alerts in your Cloudflare dashboard. Third-party AI translation models or custom domains are billed separately by their providers.

---

## One-Click Deploy to Cloudflare

The easiest way to get started is to deploy directly into your own Cloudflare account:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

Cloudflare reads the repository's `wrangler.toml` and provisions the bindings automatically—no manual SQL setup required:

- **Worker & Static Assets**: Hosts the Web UI and backend API.
- **Empty D1 Database**: The first-run setup wizard creates all tables automatically.
- **Private R2 Bucket**: Stores your music, covers, lyrics, and avatars (**keep public access disabled**).
- **KV (`YTM_KV`) & Durable Object (`YTM_MEDIA_RUNTIME`)**: Used by the built-in YouTube Music source when enabled. Even if you only plan to host local files, keep these default bindings in place.

### Setting `SETUP_SECRET`

During deployment, Cloudflare asks for a `SETUP_SECRET` environment variable. Generate a random string of **at least 32 characters** (for example `openssl rand -hex 32`), store it safely in a password manager, and **do not lose it**.

> **Why `SETUP_SECRET` matters**
> It is not your everyday login password—it is your instance's master key:
> 1. **First-run claim**: Prevents anyone else from claiming admin access before you finish setup.
> 2. **Secret encryption**: Derives encryption keys for your AI API keys, optional Google Client Secret, and Subsonic password copies.
>
> If you rotate `SETUP_SECRET` later, you will need to re-enter those external secrets and re-enable Subsonic. It **cannot** be used to reset a forgotten admin password.

### Deploying from the CLI

If you prefer the command line, clone the repository, verify that `wrangler.toml` points to your own account's resources, and run `npm run deploy`. See [Cloudflare Wrangler Configuration](https://developers.cloudflare.com/workers/wrangler/configuration/) for details.

> Always bind a **fresh, empty D1 database** for a new instance—do not run `wrangler d1 migrations apply` manually.

---

## First-Run Setup

Once deployed, open your instance URL (either `*.workers.dev` or your custom domain) to launch the setup wizard:

1. **Verify `SETUP_SECRET`**
   Enter the `SETUP_SECRET` you configured during deployment. Verification stays in browser memory for 10 minutes and does not write to D1 yet.
2. **Create the Initial Admin**
   Choose an admin username and a password (at least 8 characters). Submitting creates the current schema in a single D1 transaction along with your admin account.
3. **Start Listening**
   Sign in right away, then:
   - Open **Settings → Administration → Music library** and choose **Upload songs** under **All** or **Local** to [upload your first tracks](administration.en.md#upload-your-first-tracks).
   - To enable YouTube Music, open **Source settings** in Music library, or go to **Settings → Administration → Services & sources → Library sources**.
   - An administrator can set up [Google Sign-In](google-login.en.md) for the instance. Members then link their own accounts.

---

## Backup and Recovery

Your instance data lives in two places—both are needed for a complete backup:
- **D1 Database**: Accounts, playlists, favorites, play history, catalog metadata, and settings.
- **Private R2 Bucket**: Audio files, covers, lyrics, and user images under `users/`.

### Creating a Backup

1. **Record your baseline**: Note your deployed code version, resource bindings, and `SETUP_SECRET`. Pause uploads so D1 and R2 stay consistent.
2. **Export D1**: Follow [Cloudflare D1 Import/Export](https://developers.cloudflare.com/d1/best-practices/import-export-data/) to dump full SQL:
   ```bash
   npx wrangler d1 export YOUR_DATABASE --remote --output=backup.sql
   ```
   > `backup.sql` contains account records and settings. Store it privately and **never commit it to a public repository**.
3. **Copy all R2 objects**: Use the [R2 S3-compatible API](https://developers.cloudflare.com/r2/api/s3/api/) (e.g., `rclone` or AWS CLI) to copy every object while preserving keys, contents, and content types.

### Restoring a Backup

Practice recovery on a separate empty D1 and R2 pair before switching live traffic:

1. Import `backup.sql` into the empty D1 database and restore all R2 objects to their original keys.
2. Deploy the same code version with your **original `SETUP_SECRET`** (changing it prevents previously encrypted secrets from decrypting).
3. Open the site and sign in directly with an existing account—**do not** run the first-time setup wizard. Verify playlists, favorites, playback, lyrics, and user images before cutting over traffic.
