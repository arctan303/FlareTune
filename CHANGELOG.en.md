# FlareTune changelog

## 1.1.2 — 2026-12-31

### Windows desktop sign-in

- Added Google Sign-In support for the official Windows desktop app (**FlareTune Desktop v1.1.2+**), using a local loopback handoff so sign-in returns straight to the app with no custom protocol registration or extra instance configuration.

### Web playback and queue behavior

- Unified playback actions across the Web player: clicking a song in playlists, albums, artists, or Continue Listening replaces the queue and starts from that position; clicking a song in All Songs, Discover, Search, or Listening History inserts it next and starts playback right away; clicking the currently playing song toggles play/pause.
- **Play Next** now works on the currently playing song too without interrupting playback.
- The playback queue now supports duplicate entries, keeping your exact current position when removing or undoing a removal, and **Add to queue** keeps every selected track.

### Sources and stability

- Refined the KuGou source toggle behavior and fixed several edge cases around queue restoration, undo feedback, and playback state sync.

### Upgrade notes

- No database schema changes are required; existing `v1.1.0` / `v1.1.1` instances can upgrade smoothly in place.

## 1.1.1 — 2026-12-28

### Third-party music clients (Subsonic / OpenSubsonic)

- Expanded OpenSubsonic compatibility with form-based requests, genre and chart browsing, random songs and similar recommendations, artist and album details, cross-device play queue sync, scrobble reporting, and enhanced lyrics with word timing and translations. Imported tracks from active online sources also stream at the requested audio quality tier.
- Fixed Subsonic authentication rate limiting so normal browsing and playback no longer trigger false lockouts, and failed client logins are tracked separately from Web and Android sign-in attempts.

### Web experience and lyrics

- Added a per-device "Show source badges" toggle under Settings → Playback and lyrics to show or hide source badges across playlists, library views, and search results.
- Refined lyric fallback display in both the bottom and sidebar player bars for smoother transitions during preludes, interludes, or tracks without lyrics.
- Polished the lyrics workbench layout and timeline adjustment controls.

## 1.1.0 — 2026-12-26

### Multi-source library and audio quality

- Added KuGou Music as a built-in online source under Settings → Services & sources. When an external source is disabled, its library tracks appear dimmed and cannot be played while still allowing favorites, playlist removal, and batch organization.
- External tracks are added to the library automatically after 10 seconds of playback, or when favorited or added to a playlist, saving artist, album, and cover artwork together. Browsing and searching no longer create extra library entries.
- Online audio quality is now a per-device setting under Settings → Playback and lyrics, offering Standard, High, and Lossless tiers that take effect on the next track. Local library files always play as uploaded.
- Unified source filtering across Discover and Search with per-source status notices, and added audio format details to track info.

### Artist groups and artist photos

- Upgraded cross-source artist merging into standalone artist groups. Any signed-in member can merge two or more artists, manage group names, aliases, and members, browse by source, or pin groups to their library; dissolving a group restores each individual source entry.
- Artists and artist groups now use a single pinned photo managed in the redesigned Artist management dialog, supporting automatic matching, preview-before-apply selection from KuGou Music, Wikimedia Commons, and linked album covers, and local image upload. Attribution and source links are preserved where required.
- Focused playback on the classic player with a single artist photo, removing the immersive photo player, multi-photo carousel, and floating picture-in-picture window. Switching between the bottom and sidebar player bars remains available with a cleaner centered bottom bar.

### Lyrics

- Stored lyrics independently from library tracks: looking up, previewing, or saving lyrics no longer creates placeholder library items, and removing an external track from the library keeps its saved lyrics.
- Fixed several lyrics workbench and sync issues: resolved save conflicts after background or remote updates, added timestamps to exported translation lyric files, preserved original source info when restoring lyric backups, fixed negative-offset timeline saves, fixed lookup lockouts after skipping tracks or brief upstream failures, and improved chunked AI translation and word-synced alignment.

### Web experience and accounts

- Updated playlist, album, and all-songs pages with a desktop split-pane layout and unified menus. Recent searches can now be expanded, collapsed, or edited; press `?` to view keyboard shortcuts; removing songs from the queue, favorites, or playlists now offers quick Undo.
- Administrators can permanently delete other accounts under Account management (excluding themselves and the last administrator), clearing that account's playlists, favorites, history, and personal data while keeping the shared library and lyrics.
- Linking and unlinking Google sign-in no longer require re-entering your password, and unlinking no longer signs out other devices (a local password is still required before unlinking). Added one-click copy buttons for redirect URIs, device codes, and authorization links.
- Simplified initial site setup to a single step, and enabled direct saving and browser caching for avatars and playlist covers.

### Upgrade notes

- `v1.1.0` upgrades from `v1.0.4`. The recommended path is **FlareTune Manager**'s guided one-click upgrade, which handles D1 backup, existing artist photo migration, deployment, and step-by-step database migration automatically.
- For manual upgrades, back up your D1 database first, deploy the new server build, and open the site upgrade page with your setup secret to run the migration steps (manual upgrades reset legacy artist photos so they can be re-matched automatically).
- Update the Android client and FlareTune Manager to `v1.1.0` together.

## 1.0.4 — 2026-12-18

### Multi-source library and metadata

- The local library and YouTube Music now share one track identity. Artists, albums, and multiple credited performers are stored as independent records, with support for merging, renaming, and alias search. Playlists, favorites, lyrics, and history stay linked after a rename or source refresh.
- Administrators can review and edit library tracks by source under Settings → Site management → Library management. Imported external tracks allow editing the title, language, and cover art, or removing the track from the library while keeping existing references; a later valid play registers it again from source metadata. Local tracks still referenced by a playlist, favorite, play record, listening history, handoff checkpoint, or saved lyrics cannot be deleted.
- Playlists and Favorites can filter by source and search by title, artist, or album; play, shuffle, and multi-select apply only to the filtered results. Playlist membership is saved incrementally, preserving added dates and order for unchanged items. Manual drag reordering inside playlists has been removed.
- Removed the dedicated Xiaomi speaker output along with its settings, endpoints, player options, and guides. Standard Bluetooth audio, Subsonic, and shared lyrics remain. Review the migration notes below before upgrading.

### Listening history and Continue listening

- Added per-account listening history. A track counts as a valid listen after 30 seconds of actual playback, or half of a track shorter than 60 seconds; skips, early stops, and browsing do not count. Songs, artists, albums, and playlists record the entry point that started playback, and Web and Android share the same record. Clearing history keeps cumulative statistics.
- Continue Listening on the home page is now generated from valid listens and active choices in the last 30 days, mixing songs, playlists, and artists up to 27 cards. Valid listens made while Android is offline are reported after connectivity returns.

### Lyrics

- Candidate lookup now gives every configured lyrics source a fair first chance before keeping reserved candidates per source and checking full lyrics in batches. The first batch can be previewed, and later candidates are checked on demand. Manually selected candidates are not overwritten by automatic scoring.
- AI translation now requests lyrics in chunks of up to 100 lines, with translations keyed by original line number and lines that need no translation omitted. Malformed replies are retried once; embedded newlines are normalized to spaces and empty values are treated as untranslated. If a chunk still fails after retrying, existing lyrics or translations stay available for a manual retry. Meaningful non-target-language lines in mixed-language songs are still translated, and suspected echoed lines keep one targeted repair pass.
- Instance administrators can configure the lyrics translation target language and Chinese Simplified/Traditional display separately under Services & sources → Content language. Library display and playback lyrics can use Simplified or Traditional Chinese while keeping the original by default; saved track metadata, lyric files, word timing, and matching records are not rewritten. YouTube Music’s default Smart content region keeps or restores original titles where possible, preserves an existing library original title when a source only offers romanization, and keeps manual content region settings.

### Web interface and sign-in

- Site management is now organized into Library management, Services & sources, Account management, and System settings. Source configuration, uploads, and imported-track management are grouped under library sources. The services overview is more compact, and the lyrics translation language can be changed and saved inline.
- Retired the legacy site-wide wallpapers. Appearance settings now cover interface language, light/dark mode, and player appearance.
- Standard sign-in sessions now last 180 days and renew as you use the site, at most once per session per day; temporary passwords still last 15 minutes. The web app keeps open pages through brief network or service failures instead of treating a single failed protected request as a lost sign-in.
- Administrators can configure the instance’s own Google OAuth client under System settings → Google sign-in. Google sign-in only links to an existing FlareTune account. The public guide now includes illustrated setup steps.

### Self-hosting and documentation

- Added migrations `0006`–`0008`. `0006` removes the retired Xiaomi speaker output and binding table after the old endpoints and writes are stopped. `0007` adds catalog identities, multiple credits, and external track registration. `0008` backfills and maintains listening history. Before upgrading an existing instance, take a backup, confirm the old endpoints no longer receive writes, and apply missing migrations in order as described in the [database migration notes](https://github.com/arctan303/FlareTune/blob/v1.0.4/server/db/README.md).
- Rewrote and expanded the Chinese and English public guides, adding architecture principles, playback and sync, and security and privacy pages, 11 setup screenshots including Google sign-in, and removing the retired Xiaomi speaker guide.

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
