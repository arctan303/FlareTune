# FlareTune changelog

## 1.0.1 — 2026-12-11

### Playback handoff and preferences

- Sign in to the same instance and account to pick up the latest queue and track across the web player and compatible Android clients. Opening or refreshing an idle player loads the newer queue, shows where it came from, and waits for you to start playback. A different track starts at the beginning. The same track keeps its local position.
- Two preferences under Settings → Playback and lyrics sync with your account. Choose whether selecting a song inserts and plays it immediately or starts the current list from that song. You can also choose whether to show the lyric interlude indicator.
- Save the current queue as a playlist on the web. Queue rows give track and artist names more room and reveal the remove button on hover or keyboard focus.

### Web player and browsing

- Set a sleep timer in the fullscreen player menu to stop after a set number of minutes or at the end of the current track. Desktop browsers that support picture-in-picture can open a floating mini player. System media controls and seek shortcuts also work with the player.
- Song and player menus now group song information and lyrics tools. Open the artist or album, copy song information, or copy the internal track ID and search for the full ID to find that exact track.
- Updated the fullscreen player, bottom bar, and sidebar layouts and controls. Browse Continue Listening horizontally on the home page. Google sign-in from supported web settings pages takes you back to the settings page you came from.
- Local library tracks can store ReplayGain gain and peak values, which the web player can use to adjust playback loudness for supported tracks. Self-hosted administrators can run `npm run loudness:backfill` to measure existing local audio.

### Lyrics

- The player’s Lyrics tools menu can refresh lyrics, search for and apply replacement lyrics, or open the lyrics workbench. Existing lyrics stay available if there is no suitable replacement for the recording. Time alignment is available inside the workbench.
- Improved matching lyrics to the recording, handling configured lyrics sources, and selecting translations. Instances with DeepSeek translation enabled support streaming and preserve existing full-track translations.

### Self-hosting and documentation

- Added D1 indexes and revision tracking so clients can refresh the catalog and personal library as they change. Updated cache and index reads for YouTube Music tracks and added clearer feedback when D1 reaches its quota.
- Before upgrading an existing instance, check its migration history, take a backup, and apply any missing migrations from `0002` through `0005` in order. These cover catalog indexes, sync revisions, loudness metadata, and per-account playback queues. Run a compatible Worker before enabling the `0003` triggers. See the [database migration notes](https://github.com/arctan303/FlareTune/blob/1.0.1/server/db/README.md).
- Expanded the Chinese and English user, administration, and lyrics workbench guides, and updated the FlareTune logo and browser icon.
