# Playback, Handoff & Offline Sync

[简体中文](playback-and-sync.md) · [English](playback-and-sync.en.md)

A great music player is defined by subtle moments: instant playback start, responsive seeking, consistent volume across albums, and picking up your queue seamlessly when switching from desktop to phone.

This guide explains how FlareTune handles private audio streaming, loudness normalization, cross-device playback handoff, idempotent play stats, and cache-first sync.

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

---

## Cache-First Sync & Android Offline Downloads

- **Revision Reconciliation**: Web and Android cache library and account data per `(instance, account)` for instant startup, periodically checking lightweight library/account revision numbers via `/api/account/sync-state` and refreshing only what changed. Manual pull-to-refresh or sidebar refresh bypasses the interval.
- **Offline Downloads on Android**: Local library tracks, albums, and playlists can be downloaded for offline listening (with bounded concurrent audio downloads and serial lyric fetches); external tracks in mixed playlists stay visible in the list and play when online.

---

Related: [Architecture & Design](architecture.en.md) · [Security & Credential Isolation](security-and-privacy.en.md) · [User Guide](using-flaretune.en.md)

