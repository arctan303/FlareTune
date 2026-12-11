# FlareTune Documentation

[简体中文](README.md) · [English](README.en.md)

Welcome to the FlareTune documentation.

FlareTune is a self-hosted personal music hub built for Cloudflare. You don't need to rent a VPS or maintain a database server—upload your own music to private storage, optionally enable external sources like YouTube Music, and enjoy everything together in one library and one playlist across Web and Android.

---

## Where Would You Like to Start?

### I want to host my own music hub

1. **[Deployment & Setup](deployment.en.md)** — Check Cloudflare free allowances, deploy to your own account in one click, and complete the first-run setup wizard.
2. **[Upload Your First Tracks](administration.en.md#upload-your-first-tracks)** — Upload a few local audio files in the browser or enable an external source, and start listening within minutes.
3. **[Administration](administration.en.md)** — Create accounts for friends and family, configure AI lyric translation, manage your catalog, and set up [Backup & Recovery](deployment.en.md#backup-and-recovery).

### I already have a server URL and account

1. **[User Guide](using-flaretune.en.md)** — Sign in on Web or Android, search across sources, build mixed playlists, hand off queues across devices, and download tracks for offline listening.
2. **[Download the Android App](https://github.com/arctan303/FlareTune-Client/releases)** — Background playback, lock-screen controls, and offline downloads for your library (see [FlareTune Client](https://github.com/arctan303/FlareTune-Client)).
3. **[Lyric Workbench](lyric-workbench.en.md)** — Search, preview, pick the right recording version, and fine-tune timing—saved once and shared with everyone on the instance.

---

## Documentation Map

### Using FlareTune
- **[User Guide](using-flaretune.en.md)** — First sign-in, cross-source playlists, multi-device playback handoff, and troubleshooting.
- **[Lyric Workbench](lyric-workbench.en.md)** — Finding candidates, comparing versions, adjusting timing offsets, and how background translation works.

### Administration & Integrations
- **[Administration](administration.en.md)** — Uploads, catalog management, member accounts, external sources, AI profiles, and instance settings.
- **[Lyric Sources](lyric-sources.en.md)** — Adding custom lyric sources, running Quick Test, supported API formats, and rate-limit handling.
- **[Google Sign-In](google-login.en.md)** — Connect Google OAuth so members can sign in without typing their local password every time.
- **[Subsonic Clients](subsonic.en.md)** — Connect Subsonic-compatible players such as StreamMusic or Feishin.
- **[Xiaomi Speaker](xiaomi-speaker.en.md)** — Cast library MP3s directly to a Xiaomi Smart Speaker Play L05B (experimental).

### Architecture & Development
- **[Architecture & Design](architecture.en.md)** — How FlareTune fits a multi-source music hub, low-read D1 search, and private R2 streaming inside the Cloudflare Free Tier.
- **[How Lyric Matching Works](lyric-workbench-principles.en.md)** — Recording-level binding, wrong-version filtering, timing precision fallbacks, and cost-saving AI translation.
- **[Playback, Handoff & Offline Sync](playback-and-sync.en.md)** — Private Range streaming, ReplayGain loudness normalization, playback checkpoints, idempotent play stats, and cache-first sync.
- **[Security & Credential Isolation](security-and-privacy.en.md)** — Private R2 buckets, live session revocation, chained PBKDF2 password hashing, `SETUP_SECRET` key derivation, and outbound guardrails.
- **[Local Development](local-development.en.md)** — Run the frontend and local simulated Worker, explore the codebase, and verify changes.

---

## Project Links

- [Project Overview](../README.en.md) · [1.0.0 Release Intro](../RELEASE-INTRO.en.md) · [Contributing](../CONTRIBUTING.en.md)
- [Server HTTP API](../server/API.md) · [Lyrics API](../server/api/lyrics.md)
- Quickstarts in other languages: [繁體中文](quickstart.zh-Hant.md) · [日本語](quickstart.ja.md) · [한국어](quickstart.ko.md)

