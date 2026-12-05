# Using the lyrics workbench

[简体中文](lyric-workbench.md) · [English](lyric-workbench.en.md)

Use the lyrics workbench to find lyrics for a track, switch versions, or adjust timing. On the web, start playback and open **Lyrics workbench** from the player's More menu. On Android, choose **Manage lyrics** from the track actions. Available features depend on the app version and instance configuration.

## Find and preview lyrics

1. Search with the title and artist already filled in. If the title includes a version suffix or the source uses a different spelling, try a common title, a translated title, or an artist alias. Applying the result still updates the track you opened in the workbench.
2. Open a candidate and check the recording match, duration, timing detail, and translation language. Listen for the first line, then seek to the middle and near the end to check whether the highlighting still follows the vocals. This helps catch recordings that only match at the beginning.
3. Apply the candidate once it lines up with the recording. Search and preview let you check the lyrics first. After you apply them successfully, other members of the same instance see them for that recording.

### Run a fresh lookup

If you have no suitable candidate, you can ask the workbench to search the available sources again and choose automatically. Existing lyrics stay available while it searches and are replaced once a suitable result is saved. To pick a specific version, preview and apply it yourself using the steps above.

## Adjust timing or clear lyrics

| What you hear | What to do |
| --- | --- |
| The lyrics appear about half a second before the vocals throughout the track | Delay the timeline by about `+0.50 s`. Listen at the beginning and in the second half before saving. |
| The lyrics appear about half a second after the vocals throughout the track | Move the timeline earlier by about `−0.50 s`. Listen again before saving. |
| The lyrics are half a second off at the start and several seconds off near the end | Pick a candidate that matches the current recording. Live versions, re-recordings, and edits can have different tempos and sections. |

In the web workbench, you can edit a lyrics draft. When you change text on a word-synced line, the workbench warns that the changed line will use line timing after saving. Listen to the edited section before you save.

To remove the saved lyrics, clear them in the web workbench and save. This leaves subsequent playback without lyrics for that recording across the instance. To restore them, run a new lookup, apply a candidate, or save a draft.

## Why a translation can appear later

If your instance has AI translation enabled and the candidate lacks a translation in the target language, the player can show the original lyrics first and display the translation when it is ready. An administrator sets the target language in [Lyrics settings](administration.en.md#lyrics-settings-and-sources).

## When search or saving fails

- **A source is rate-limited.** Wait for the countdown before retrying that source. You can check candidates from other sources in the meantime.
- **Online lookup is disabled.** Ask an administrator to check [Lyrics settings](administration.en.md#lyrics-settings-and-sources). Saved lyrics remain available.
- **A candidate is no longer available.** Search again and preview a new candidate before applying it.
- **The lyrics or recording version has changed.** Reopen the workbench and check the current version before submitting again. The lyrics already in use remain available.

[How the lyrics workbench chooses lyrics](lyric-workbench-principles.en.md) · [Documentation home](README.en.md)
