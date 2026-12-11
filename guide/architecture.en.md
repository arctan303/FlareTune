# Architecture & Design

[简体中文](architecture.md) · [English](architecture.en.md)

FlareTune was designed around a simple goal: **host a personal music hub with zero VPS maintenance, without splitting your uploaded library and external streaming sources into separate apps.**

This guide explains how FlareTune fits a multi-source music hub, cross-device sync, private media streaming, and fast search inside the **Cloudflare Free Tier**.

---

## High-Level Overview

```text
┌────────────────────────────────────────────────────────────────────┐
│  Clients                                                           │
│  Web App (React)  ·  Android App  ·  Subsonic-Compatible Players   │
└──────────────────────────────┬─────────────────────────────────────┘
                               │ HTTPS (Same-origin API & live auth)
┌──────────────────────────────▼─────────────────────────────────────┐
│  Edge Runtime: Single Cloudflare Worker                            │
│  ├─ /api/* & /auth/*  App API, sessions, lyric workbench, AI       │
│  ├─ /media/*          Authenticated private media & Range streams  │
│  ├─ /rest/*           Subsonic 1.16.1 + OpenSubsonic lyrics        │
│  └─ Everything else   Static Web UI (Static Assets)                │
└──────┬──────────────────────┬───────────────────────┬──────────────┘
       │                      │                       │
┌──────▼──────┐       ┌───────▼────────┐      ┌───────▼──────────────┐
│ Cloudflare  │       │ Cloudflare R2  │      │ KV + Durable Object  │
│     D1      │       │   (Private)    │      │  (External sources)  │
│ Accounts,   │       │ Audio, covers, │      │ YTM_KV &             │
│ FTS5, lists │       │ lyrics, images │      │ YTM_MEDIA_RUNTIME    │
└─────────────┘       └────────────────┘      └──────────────────────┘
```

Everything runs inside one Worker with no always-on server to patch or monitor.

---

## Unified `SourceProvider` Model

Both the uploaded local library (`local`) and built-in external sources such as YouTube Music (`youtube`) implement the same `SourceProvider` interface:

- **Stable Track Identity**: Tracks from any source receive a unified stable ID, so playback, favorites, mixed playlists, and lyrics work the same way across Web and Android.
- **Instance-Level Sources, Account-Level Data**: An admin enables an external source once for the instance; favorites, playlists, queues, and play counts remain strictly isolated per account.
- **On-Demand Cataloging & Outage Resilience**: Searching, browsing, streaming, and previewing lyrics do not pollute the instance catalog. External tracks are cataloged only on valid playback, favorite, or playlist addition. Audio streaming (`200/206 Range`) never blocks on D1 play-stat writes. If an external source goes down or is disabled, your playlists, favorites, and saved lyrics remain intact.
- **Cross-Source Artist Linking**: Same-name artists stay separate by default, and members can explicitly link or unlink an artist's local and external identities into a shared view.

---

## Staying Within Cloudflare D1 Free Limits

Cloudflare D1 Free offers 5 million row reads per day, which unindexed `COUNT(*)` or `LIKE` scans can burn through quickly. FlareTune avoids this with four techniques:

1. **Precomputed FTS5 Search**: Normalized titles/artists/albums, Japanese romaji, and CJK n-grams are precomputed on write into `tracks_fts`, eliminating full-table scan queries during search.
2. **Language Bucket Indexes & Cursor Pagination**: Routine browsing omits exact `COUNT(*)` queries (reserved for admin views) and uses a 6-bucket language index plus cursor pagination, keeping page queries to roughly a dozen row reads even on a 10,000-track catalog.
3. **Cache-First UI with Revision Reconciliation**: Web and Android render local per-account cache immediately and periodically check lightweight library/account revision numbers via `/api/account/sync-state`, refreshing only when something actually changed.
4. **On-Demand Heavy Views**: Full listening stats and artist-merge candidates load only when opened; Android submits search queries explicitly rather than on every keystroke.

---

## Private R2 Storage & Secret Boundaries

- **Private Bucket Only**: R2 public access stays disabled. Audio, covers, lyrics, and private user images under `users/` are streamed through the Worker with live session checks and HTTP `Range` support. Sign-out, password changes, and account suspension revoke access immediately.
- **Isolated Credential Encryption**: Account passwords use irreversible KDF hashes. External secrets (AI API keys, Google Client Secret, Subsonic password copies, and Xiaomi speaker tokens) are encrypted at rest with purpose-specific keys derived from `SETUP_SECRET` and are never returned to the browser.

---

## Single-Baseline Zero-CLI Setup

Instead of asking self-hosters to run manual database migrations, FlareTune ships a single clean baseline schema inside the Worker. Bind an empty D1 database, open your deployed URL, verify `SETUP_SECRET`, and the setup wizard creates all tables, FTS5 indexes, triggers, and the initial admin account in one transaction.

---

Next: [Local Development](local-development.en.md) · [Lyric Matching](lyric-workbench-principles.en.md)

