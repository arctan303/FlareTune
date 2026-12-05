# How the lyrics workbench chooses lyrics

[简体中文](lyric-workbench-principles.md) · [English](lyric-workbench-principles.en.md)

A studio recording and a live recording can have the same title and different timing. The workbench saves lyrics against a specific recording. It looks at recording version, duration, and available timing detail when evaluating a candidate.

## From saved lyrics to candidates

The player first reads the lyrics saved for the current recording. If lyrics are missing and the instance allows online lookup, the workbench can search enabled sources. You can also search manually, starting with the current track's title and artist. Editing the terms can surface candidates with other names or spellings. Applying a candidate still updates the recording you opened in the player.

### Search matches and recording matches

Search looks for entries in each source that might be the song, so titles, artists, and aliases affect the results. Opening a candidate lets the workbench read the lyrics and available source details to check whether it fits the recording. A result near the top of search can still turn out to be a different version. When you edit the search terms, match scores for third-party results use those terms, so listen to the preview before applying one.

## Timing detail and recording matches

The workbench identifies the timing mode from the timestamps the source supplies.

| Timing mode | What the player can do |
| --- | --- |
| Word timing | Finer timestamps let the highlight move within a line as the vocals progress. |
| Line timing | Each line has a start time, so the highlight moves as playback reaches the next line. |
| Plain text | The player can display the lyrics for reading. |

Automatic selection considers the recording version, timing detail, and target-language translation. Known versions and durations help establish a match. When there are reference lyrics, the workbench can also compare matching lines from different points in the track. It skips candidates with a clear version mismatch, detectable timing drift, or unusable lyrics, even when a preview is available.

For example, a live recording might have an extra intro. A line-synced candidate for that live recording will usually align better than word-synced lyrics for the studio recording. Use the workbench to adjust the offset when the lyrics have a small, consistent delay or lead.

## Translation and sharing

The instance can specify a target language for lyric translations. The workbench can use source translations that match the target language. If the target translation is missing and AI translation is enabled, the player can show the original lyrics first. The workbench aligns the new translation to the original lines and keeps the original timing.

A translation has a corresponding place for each original line. Credits or humming can have blank translations, and the following translations still line up with the right original lines. The original timestamps determine when the player highlights the lyrics.

Search and preview are for inspection. A successful apply, save, or renewed lookup updates the shared lyrics for the recording. Web and Android players connected to the same instance read those lyrics from the server. Existing lyrics remain available when a source fails or a save conflicts.

For example, two members may open lyrics for the same track. If one saves while the other still has an older version open, the workbench asks the second member to reload the current version before submitting. That protects the edits that were just saved.

[Using the lyrics workbench](lyric-workbench.en.md) · [Lyric source configuration](lyric-sources.en.md) · [Lyrics API (Chinese)](../server/api/lyrics.md)
