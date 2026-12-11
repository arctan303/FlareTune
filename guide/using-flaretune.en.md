# Using FlareTune

[简体中文](using-flaretune.md) · [English](using-flaretune.en.md)

FlareTune is a personal streaming media hub. After an administrator deploys an instance, uploads local music and optionally enables external sources (such as YouTube Music), members sign in to the same instance URL on the web or the [Android client](https://github.com/arctan303/FlareTune-Client) to search across sources, save favorites, build playlists and listen.

## Sign in and play your first track

1. Ask your instance administrator for the site address and an account. Open the address in a browser. In the Android app, enter the instance's HTTPS root URL, such as `https://music.example.com`.
2. After signing in, pick a track on **Home**, or enter a title or artist in **Search**. Search covers the instance library and enabled external sources.
3. Start playback and open the player to see the current track and queue. To find the track later, favorite it or use its menu to add it to a personal playlist.
4. Sign in to the same instance and account on another device. Open **Library** to find your favorites and playlists. To pick up the queue, refresh the web player while it is idle, or open the Android app or use its sidebar refresh.

If Home is empty, check whether the administrator has uploaded music or enabled an external source. Administrators can start with [uploads and deletion](administration.en.md#uploads-and-deletion).

## Browse, search and play

- **Home**: quick entries, continue listening, shuffle picks and recently added tracks.
- **Discover**: browse your library by music language, artists and albums.
- **Search**: query your uploaded library and enabled external sources at once. If one source fails, results from the other sources are still returned.
- **Library**: manage Favorites, personal playlists, and artists or albums you have pinned to your personal library (from both local and external sources), with custom ordering.
- **Player**: queue, repeat and shuffle, desktop and mobile fullscreen layouts, cover or artist-photo view, and synchronized lyrics when available.

The web player and compatible Android clients share favorites, personal playlists, and pinned items. Opening or refreshing an idle player can load the latest queue for your account. The player shows where the queue came from and waits for you to press play. A different track starts at the beginning. If the track is the same, the current device keeps its position. The Android client also supports background and lock screen controls plus offline downloads for your library.

### Find the right version of a song

Search for the title and artist together, then compare the source, album and duration. When results include live versions, re-recordings or songs with the same title, listen before saving one. Queue a result to hear it next, or add it to a personal playlist to come back to it later.

## Cross-source playlists and source outages

- **Mixed playlists**: put uploaded tracks and external-source tracks into the same playlist; both web and Android play them in order.
- **Shared instance library**: valid playback, favoriting or adding to a playlist records an external track into the instance library, while favorites, personal playlists and listening statistics remain isolated per account.
- **When a source is unavailable**: if an external source has a temporary error, loses authorization or is disabled by an administrator, saved tracks, favorites, playlist order, pinned items and existing lyrics stay intact. Playback reports the specific reason, and the same items play again once the source recovers.

### Build a playlist across sources

1. Create a personal playlist in **Library**, or choose an existing one.
2. Find an uploaded track and a track from an external source in **Search**. Use the track menus to add both to the same playlist.
3. Open the playlist on the web or on Android under the same account. If one track fails to play, check its source and the player's message before picking another playable result.

### Listen offline on Android

Before going offline, download songs, albums or playlists from the instance library in the Android app and wait for the tracks you want to finish downloading. External tracks in mixed playlists still depend on their source. Favoriting or adding an external track saves its entry. Its audio still comes from the external source.

## Lyrics workbench

The player displays the shared lyrics for the current recording, with line or word synchronization and translation when available. After signing in, you can open the [lyrics workbench](lyric-workbench.en.md) to find, preview, apply, or adjust lyrics for tracks you can access. [How the workbench chooses lyrics](lyric-workbench-principles.en.md) explains recording matches, translations, and sharing across the instance.

## Personal settings and connections

Open **Settings** from the sidebar. Members see:

- **General & Appearance**: follow system, light or dark theme, background and player preferences, and interface language (follow browser, 简体中文, English, 繁體中文, 日本語 or 한국어), synced with your account across devices.
- **Account & Security**: view account details, upload an avatar, update display name and change password.
- **Connections & Devices**: manage personal integrations including [Google sign-in](google-login.en.md) linking, the [Subsonic third-party client](subsonic.en.md) toggle, and [Xiaomi speaker](xiaomi-speaker.en.md) account linking.

Administrators also see **Feature Settings** (Lyrics, AI, External Sources) and site management sections; see [Administration](administration.en.md).

## Common questions

| What you see | What to check |
| --- | --- |
| Android sign-in fails | Check that you entered the instance's HTTPS root URL. Open the same address in a browser and try the same account to check that both work. |
| A track appears in search but fails to play | Check the track's source and the playback message. If several tracks from that source fail, ask your administrator to check [External Sources](administration.en.md#external-sources). |
| Favorites, playlists, or the latest queue are missing on another device | Check that you signed in to the same account on the same instance. Pause the receiving player, then refresh the web page or use the Android sidebar refresh. |
| Lyrics drift further as the song plays | Check the recording in the [lyrics workbench](lyric-workbench.en.md#adjust-timing-or-clear-lyrics) before adjusting the timing. |

## Installation and clients

- Deploy your own instance: [Deployment and setup](deployment.en.md).
- Download the Android client: [FlareTune-Client Releases](https://github.com/arctan303/FlareTune-Client/releases).
