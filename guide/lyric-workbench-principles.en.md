# How Lyric Matching Works

[简体中文](lyric-workbench-principles.md) · [English](lyric-workbench-principles.en.md)

Lyrics are one of the trickiest parts of any self-hosted music player: a studio track gets matched to a live recording, word-by-word lyrics drift halfway through the song, or AI translation wastes tokens translating instrumental tracks and songs already in your native language.

This guide explains how FlareTune's Lyric Workbench avoids those traps.

---

## Core Rule: Bind Lyrics to the Recording, Not the Title

A single song often exists as a studio track, a live performance, an acoustic version, and a radio edit—same title, completely different intros and durations.

In FlareTune, every saved lyric asset is bound to a **specific recording (`track_id` + `recording_version`)** rather than reused globally by title and artist. Even if you edit the search query in the workbench to find alternate spellings or translations, saving always attaches the result to the exact recording you opened the workbench from.

---

## End-to-End Resolution Flow

When a player requests lyrics for a track, the server follows this pipeline:

```text
Player requests lyrics
  │
  ├─ 1. Marked as Instrumental? ──▶ Short-circuit immediately (0 network, 0 AI)
  │
  ├─ 2. Saved instance-shared lyrics in R2?
  │     └─ Yes ──▶ Return original + timing + translation immediately
  │                (0 upstream calls, 0 AI, 0 writes — works even if external source is down)
  │
  └─ 3. Missing / Explicit Re-Fetch
        └─ Multi-source search (built-in LRCLIB + enabled custom sources)
              │
              ├─ Filter wrong versions & score (recording version / duration / anchor lines / precision)
              ├─ Save structured lyrics to R2 (shared across the instance)
              └─ Need translation?
                    ├─ Source already provides target translation ──▶ Reuse directly (0 AI)
                    ├─ Primary language already matches target    ──▶ Cache "not needed" (0 AI)
                    └─ Translation needed & AI enabled            ──▶ Return original immediately,
                                                                      translate asynchronously in background
```

For any track that already has saved lyrics, normal playback hits R2 directly—zero third-party requests and zero AI calls.

---

## Search Match vs. Recording Match

The workbench splits matching into two distinct steps:

1. **Search match (casting the net)**: Answers *"which entries on a lyric provider might be this song?"* using title, artist, and aliases.
2. **Recording match (verifying fit)**: When previewing or auto-selecting, the workbench inspects the actual lyric payload and checks:
   - **Recording version & duration**: Studio vs. live tags and duration gaps weigh heavily.
   - **Anchor-line alignment**: When reference lines are available, the workbench compares timestamps of matching lines spread across the song to catch candidates that align at the intro but drift in later verses.
   - **Skip clear mismatches**: Auto-selection skips candidates with obvious version mismatches, severe timing drift, or unusable bodies—even if they remain previewable manually.

### How providers share the scoring pool

Each enabled search provider gets a first attempt. Candidates are deduplicated by provider and provider ID. Up to three summaries per responding provider get priority within the 60-result pool. Remaining places go to the closest matches. The workbench inspects each provider's first result before moving to the second, in batches of up to four. You can preview the first results while later batches finish. The same ranking rules apply across providers and the current preview stays selected.

### Timing Precision: Best Available, Never Fabricated

| Precision | Data Shape | Player Behavior |
| --- | --- | --- |
| **Word-level** | Per-word start/end ms inside each line (e.g., KRC, `yrc`/`klyric`) | Highlight sweeps smoothly across words as sung |
| **Line-level** | Start timestamp per line (standard LRC) | Highlight advances line by line |
| **Plain text** | No timestamps | Static readable lyrics |

**Precision never overrides recording accuracy**: if a live version has a 20-second extra intro, a line-level lyric matching that live recording beats a word-level lyric from the studio album.

---

## Multi-Source Budgets & Rate-Limit Protection

With built-in LRCLIB plus up to 8 custom sources, FlareTune protects both your UX and upstream services:

- **Bounded request budget with LRCLIB reserve**: Searches share a bounded budget while always reserving fallback capacity for LRCLIB. Budget limits are surfaced separately from upstream rate limits.
- **Coalescing & cooldowns**: Duplicate LRCLIB requests are merged and summaries briefly reused. Upstream `Retry-After` headers are respected (defaulting to 30 seconds) with a UI countdown for manual retry—never endless background retries.
- **Strict timeouts & payload caps**: Upstream failures never corrupt existing saved lyrics.

---

## AI Translation: Fast, Affordable & Timing-Safe

Rather than blocking playback or asking an LLM to rewrite timestamps, FlareTune uses three safeguards:

1. **Three gates to eliminate wasted calls**
   - **Instrumental short-circuit**: Zero lyric lookup, zero AI.
   - **Native translation first**: If the lyric source already includes a valid translation in your target language, FlareTune saves it directly with zero AI calls.
   - **Whole-song primary language check**: Uses existing language tags when available, or a lightweight classification pass when missing. If the song is already primarily in your target language (even with a few foreign chorus lines), FlareTune caches *"not needed"* permanently—zero future AI calls.
2. **Original lyrics first, background translation second**
   When translation is needed, the player receives the original lyrics immediately while a deduplicated background task translates them once for all devices.
3. **Strict line-ID alignment**
   The model outputs only `lineId → translation` pairs. The server validates line count and alignment before saving: credits or hummed lines can stay blank without shifting subsequent translations, and original text plus word-by-word timestamps remain completely untouched.

---

## Instance Sharing & Concurrency Protection

Lyrics are stored as structured assets in private R2 (indexed in D1 `lyric_records`) and shared across Web, Android, and Subsonic clients on the same instance:
- **Read-only preview**: Searching and previewing never modify shared lyrics or catalog un-saved external tracks.
- **Optimistic locking (ETag / revision)**: Saving checks the track version and lyric ETag. If someone else saved an update while you were editing, the server rejects the stale write and asks you to reload first. Background tasks never overwrite manually saved edits.

---

Related: [Lyric Workbench](lyric-workbench.en.md) · [Lyric Sources](lyric-sources.en.md) · [Architecture & Design](architecture.en.md) · [Lyrics API](../server/api/lyrics.md)

