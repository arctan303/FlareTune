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
- **Shared playback and private accounts.** Administrators configure search and playback sources. Each FlareTune account has its own favorites, mixed playlists, queue and statistics. Google sign-in only verifies identity.
- **On-demand cataloging.** Searching and previewing do not add external tracks to the catalog. Visiting an artist can register that identity, and lyric processing can retain a recording snapshot. A qualifying play, favorite or playlist addition admits a verified track with its existing ID. Streaming stays independent of statistics writes. Playlists, favorites and saved lyrics survive source outages.
- **Artist and album identity.** Each recording supports ordered artist credits and one optional release. An album artist can differ from the performers. Display names are resolved on read. Registered artists with the same name can remain distinct. Members can link or unlink identities. Original names, aliases, platform IDs, existing links and pins survive a merge. Search groups linked artists while preserving recordings and editions.

---

## Staying Within Cloudflare D1 Free Limits

Cloudflare D1 Free offers 5 million row reads per day, which unindexed `COUNT(*)` or `LIKE` scans can burn through quickly. FlareTune avoids this with four techniques:

1. **Precomputed FTS5 Search**: Normalized titles/artists/albums, Japanese romaji, and CJK n-grams are precomputed on write into `tracks_fts`, eliminating full-table scan queries during search.
2. **Language Bucket Indexes & Cursor Pagination**: Routine browsing omits exact `COUNT(*)` queries (reserved for admin views) and uses a 6-bucket language index plus cursor pagination, keeping page queries to roughly a dozen row reads even on a 10,000-track catalog.
3. **Browse Snapshots with Revision Reconciliation**: Web saves per-account browse snapshots of catalog pages, playlists and listening history and shows them when you open or return to a page; Android reuses the current account's snapshot for the duration of an app run. Clients check catalog, account and history revision numbers via the lightweight `/api/account/sync-state`, refreshing only when something actually changed. Android's sidebar **Refresh** and Home pull-to-refresh bypass the interval.
4. **On-Demand Heavy Views**: Full listening stats and artist-merge candidates load only when opened; Android submits search queries explicitly rather than on every keystroke.

---

## Private R2 Storage & Secret Boundaries

- **Private Bucket Only**: R2 public access stays disabled. Audio, covers, lyrics, and private user images under `users/` are streamed through the Worker with live session checks and HTTP `Range` support. Sign-out, password changes, and account suspension revoke access immediately.
- **Isolated Credential Encryption**: Account passwords use irreversible KDF hashes. External secrets (AI API keys, Google Client Secret, and Subsonic password copies) are encrypted at rest with purpose-specific keys derived from `SETUP_SECRET` and are never returned to the browser.

---

## Fresh-Instance Zero-CLI Setup

A fresh Worker includes the schema generated from the migration files. Bind an empty D1 database and verify `SETUP_SECRET` in the setup wizard to create the tables, FTS5 indexes, triggers and first administrator. Check the existing schema and a restore point before upgrading an installed instance.

---

Next: [Lyric Matching](lyric-workbench-principles.en.md) · [Playback, Handoff & Sync](playback-and-sync.en.md) · [Security & Credential Isolation](security-and-privacy.en.md) · [Local Development](local-development.en.md)
