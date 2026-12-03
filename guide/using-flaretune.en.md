# Using FlareTune

[简体中文](using-flaretune.md) · [English](using-flaretune.en.md)

FlareTune is a personal streaming media hub. After an administrator deploys an instance, uploads local music and optionally enables external sources (such as YouTube Music), members sign in to the same instance URL on the web or the [Android client](https://github.com/arctan303/FlareTune-Client) to search across sources, save favorites, build playlists and listen.

## Browse, search and play

- **Home**: quick entries, continue listening, shuffle picks and recently added tracks.
- **Discover**: browse your library by music language, artists and albums.
- **Search**: query your uploaded library and enabled external sources at once. If one source fails, results from the other sources are still returned.
- **Library**: manage Favorites, personal playlists, and artists or albums you have pinned to your personal library (from both local and external sources), with custom ordering.
- **Player**: queue, repeat and shuffle, desktop and mobile fullscreen layouts, cover or artist-photo view, and synchronized lyrics when available.

The web player and Android client each keep their own playback queue and state, while favorites, personal playlists and pinned items are shared across devices. The Android client also supports background and lock screen controls plus offline downloads for your library.

## Cross-source playlists and source outages

- **Mixed playlists**: put uploaded tracks and external-source tracks into the same playlist; both web and Android play them in order.
- **Shared instance library**: valid playback, favoriting or adding to a playlist records an external track into the instance library, while favorites, personal playlists and listening statistics remain isolated per account.
- **When a source is unavailable**: if an external source has a temporary error, loses authorization or is disabled by an administrator, saved tracks, favorites, playlist order, pinned items and existing lyrics stay intact. Playback reports the specific reason, and the same items play again once the source recovers.

## Lyrics workbench

- The player reads shared lyrics for the current recording, showing line or word synchronized lyrics and translations when available.
- Signed-in members can open the lyrics workbench from the player for the current track to search online, inspect candidate scores and translation languages, re-scrape or apply a candidate, adjust timing offsets or clear existing lyrics.
- When AI translation is enabled by the administrator, original lyrics are returned for playback first and missing target-language translations are generated asynchronously. Lyrics for a recording are shared across the instance.
- When a third-party lyric source is rate-limited, the UI shows the reason and a countdown so you can retry that source manually. See [Lyric sources](lyric-sources.en.md).

## Personal settings and connections

Open **Settings** from the sidebar. Members see:

- **General & Appearance**: follow system, light or dark theme, background and player preferences, and interface language (follow browser, 简体中文, English, 繁體中文, 日本語 or 한국어), synced with your account across devices.
- **Account & Security**: view account details, upload an avatar, update display name and change password.
- **Connections & Devices**: manage personal integrations including [Google sign-in](google-login.en.md) linking, the [Subsonic third-party client](subsonic.en.md) toggle, and [Xiaomi speaker](xiaomi-speaker.en.md) account linking.

Administrators also see **Feature Settings** (Lyrics, AI, External Sources) and site management sections; see [Administration](administration.en.md).

## Installation and clients

- Deploy your own instance: [Deployment and setup](deployment.en.md).
- Download the Android client: [FlareTune-Client Releases](https://github.com/arctan303/FlareTune-Client/releases).
