# Lyric Workbench

[简体中文](lyric-workbench.md) · [English](lyric-workbench.en.md)

Missing lyrics, matched to a live version by mistake, or half a second off the beat? Open the **Lyric Workbench** to search candidates, preview them live, and dial in the timing.

- **On Web**: Start playing a track, then open the player's **More** menu → **Lyric Workbench**.
- **On Android**: Open **Lyric Management** from the track menu (available features depend on client version and instance settings).

> **Saved lyrics are shared across the instance**: Searching and previewing are completely private to you. Once you choose or save a version, it becomes the shared lyrics for that recording so everyone on your instance benefits.

---

## Finding & Previewing Candidates

1. **Search for candidates**
   The workbench pre-fills the current track's title and artist. If you don't see a good match—for instance, because the title has a `(Live)` or `(Remastered)` tag, or a lyric provider indexes it under an alternate language—edit the search query freely. **No matter what you type in the search box, saving always binds the lyrics to the track you opened the workbench from.**

   The first batch checks up to four candidates. More providers' results are inspected automatically. You can start listening right away. A higher-scoring result arriving later will leave your selection in place. Check another batch to compare more options.

2. **Preview with the "three-spot check"**
   Open any candidate to inspect its timing precision (word-level, line-level, or plain text), duration, match quality, and translation language.
   **Tip**: Don't stop after checking the first line! Listen to the **opening line**, then scrub to the **middle chorus** and **near the end**. Some edits match at the start but drift later—checking three spots catches wrong versions immediately.

3. **Apply the candidate**
   Once everything lines up cleanly, apply the candidate to save it.

### Auto Re-Fetch: Find Replacement Lyrics

Don't want to compare candidates manually? In the player's more menu, choose **Find replacement lyrics** and confirm **Find and replace lyrics**. FlareTune searches all enabled sources and picks the best match automatically. Your current lyrics stay visible during the search and are only replaced if a better version is found and saved. Use **Refresh lyrics** in the same menu to reload the current saved lyrics without replacing them.

---

## Adjusting Timing or Clearing Lyrics

If lyrics feel slightly off during preview, check which case applies:

| What you hear | Best fix |
| --- | --- |
| **Lyrics appear ~0.5 s early throughout the song** | Shift the offset later by `+0.50 s`, spot-check the start and end, then save. |
| **Lyrics appear ~0.5 s late throughout the song** | Shift the offset earlier by `-0.50 s`, preview, then save. |
| **Off by 0.5 s at the start, off by several seconds near the end** | This is a **different recording version** (live, radio edit, or remaster). Pick a better-matching candidate instead of forcing an offset. |

### Editing Drafts Manually

In the Web workbench, you can edit lyric text directly to fix typos. If you edit a line that has **word-by-word timing**, the workbench warns you that those edited lines will save as **line-by-line** timing (untouched lines keep their word timing). Preview your edits before saving.

### Clearing Existing Lyrics

If a track is instrumental or stuck with completely wrong lyrics and no good replacement yet, select **Clear Existing Lyrics** in the Web workbench and save. The recording stays lyric-free across the instance (and won't auto-refetch the bad version on the next play) until someone explicitly re-fetches, picks a candidate, or saves a draft.

---

## Why Do Translations Sometimes Appear a Few Seconds Later?

When your instance has **AI Lyric Translation** enabled and a candidate lacks a translation in your target language, FlareTune won't make you wait:
- The player **displays the original lyrics immediately** so you can read along right away.
- In the background, AI translates the lines aligned to the original timing, and the translation appears automatically a few seconds later.

The target language is configured by your admin in [Content Language and Lyrics Service](administration.en.md#content-language-and-lyrics-service).

---

## When Something Goes Wrong

- **A source is rate-limited**: Wait for the countdown shown in the UI before retrying that source; you can browse candidates from other sources in the meantime.
- **Online lyric lookup is disabled**: Ask your admin to check [Content Language and Lyrics Service](administration.en.md#content-language-and-lyrics-service). Previously saved lyrics still load normally.
- **Version conflict on save**: Another member (or another open tab) saved an update while you were editing. Reopen the workbench to review the latest version before submitting so nobody's work gets overwritten.

---

Want to see how FlareTune filters wrong versions, handles word-level timing, and keeps AI translation fast and affordable? Read **[How Lyric Matching Works](lyric-workbench-principles.en.md)**.
