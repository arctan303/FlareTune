# Playback, Handoff & Sync

[简体中文](playback-and-sync.md) · [English](playback-and-sync.en.md)

A great music player is defined by subtle moments: instant playback start, responsive seeking, consistent volume across albums, and picking up your queue seamlessly when switching from desktop to phone.

This guide explains how FlareTune handles private audio streaming, loudness normalization, cross-device playback handoff, idempotent play stats, and cache revision reconciliation.

---

## Fast Private Streaming with HTTP Range

Because R2 buckets remain strictly private, all local audio is served through the Worker's `/media/*` route with two strict rules:

1. **Native HTTP `200 / 206 Range` Streaming**: After live session validation, the Worker streams the requested byte range directly from R2 without buffering the full file, keeping startup and seeking fast.
2. **Decoupled from Database Writes**: Audio streaming never waits on D1 play-stat writes or external track cataloging. Even if stats reporting retries in the background, playback stays smooth.

---

## Loudness Normalization (ReplayGain)

Tracks from different eras vary widely in loudness. FlareTune stores per-track `replaygain_track_db` and `replaygain_track_peak` values in `track_audio_properties` (bound to `recording_version` so replacing an audio file never applies stale measurements). Players use these values to level playback volume while avoiding clipping.

---

## Cross-Device Playback Handoff

Devices report a bounded playback checkpoint (current track, position, device label, and up to 50 deduplicated queue track IDs) to D1:

- **Idle-Only & No Auto-Start Surprises**: Handoff only loads into an idle player and waits for you to press play.
- **Smart Position Handling**: If handoff switches to a different track, playback starts from the beginning; if it is already the same track on the receiving device, your local position is preserved.

---

## Idempotent Play Events

To keep play counts accurate across spotty mobile networks:
- Clients assign each valid play a stable `event_id` and keep it in an offline queue until acknowledged.
- The server deduplicates by `(account_id, event_id)` and performs external track cataloging, event receipt recording, and counter updates inside a single D1 transaction.

### Listening history and Continue listening

A play qualifies after 30 seconds of actual listening, or halfway through a track shorter than a minute. Seeking past a section adds no listening time. Playing a song from Search adds the song to history. Opening an artist page adds nothing. Starting a qualifying play from an artist, album or playlist also records that specific starting point.

Song, artist, album and playlist history syncs with the current account on this instance. Removing or clearing history takes effect on other devices after refresh. Lifetime counts remain. Queue snapshots and searches stay on the device.

Continue listening draws on playable tracks heard in the past 30 days and artists and playlists you deliberately revisit. A single event contributes at most one card. A small playlist can qualify, and a looping track does not count as another deliberate visit. Each device builds its own cards from the shared listening records.

---

## Caching, Revision Reconciliation & Android Playback

### 1. Browse Snapshots and Revision Reconciliation
Web saves per-`(instance, account)` browse snapshots of catalog pages, playlists and listening history, and shows them when you open or return to a page. Android reuses the current account's browse snapshot for the duration of the app run. Clients then request the lightweight `/api/account/sync-state` at an interval (about 7 minutes on Web and 5 minutes on Android), and when a page opens or returns to the foreground (Web also checks when the network returns). Only catalog, account and history revisions are compared; unchanged content stays in place and only affected sections refresh. On Android, **Refresh** in the sidebar and pull-to-refresh on Home bypass the interval.

### 2. Android Playback without Manual Downloads
The Android app supports background playback, lock-screen controls, cross-device queue handoff, account-isolated lyric caching, and network-interruption resume: when the whole device goes offline or buffering runs out, the client keeps the current track and position and continues according to your current playback intent when connectivity returns. A failed track is retried, then skipped if it still cannot play, and playback stops at the end of the queue. Both local and external tracks stream from the instance and require a network connection. Manual offline downloads, the offline browsing state machine and versioned audio caching were retired on 2026-12-16; qualifying listens recorded while offline still stay on the device and are submitted when connectivity returns.

---

Related: [Architecture & Design](architecture.en.md) · [Security & Credential Isolation](security-and-privacy.en.md) · [User Guide](using-flaretune.en.md)
