# User Guide

[简体中文](using-flaretune.md) · [English](using-flaretune.en.md)

FlareTune brings your private music library and external sources (such as YouTube Music) into one unified player. Whether you listen in a browser or the [Android app](https://github.com/arctan303/FlareTune-Client), your favorites, playlists, lyrics, and playback queue stay with your account.

---

## First Sign-In and Playback

1. **Get your instance URL and account**: Ask your instance admin for the site address and login credentials. On Web, open the URL directly; on Android, enter the full HTTPS root URL (such as `https://music.example.com`, with no extra path).
2. **Play a track**: Pick something from **Home** (Recently Added or Random Picks), or open **Search** to find songs and artists across your library and any enabled external sources.
3. **Save what you like**: Tap the heart to favorite a track, or use the track menu to add it to a personal playlist.
4. **Pick up on another device**: Build a queue on your computer, then open Android (or refresh an idle Web tab on another device)—your recent queue is pulled automatically and ready to play with one tap.

> **Is the Home screen empty?**
> A brand-new instance starts with no music. If you're the admin, head to [Upload Your First Tracks](administration.en.md#upload-your-first-tracks) or enable an external source in Settings.

---

## Key Screens at a Glance

- **Home**: Quick shortcuts, Continue Listening, Random Picks, and Recently Added tracks.
- **Discover**: Browse the library by language (Chinese, English, Japanese, Korean, Instrumental, Other), artist, or album.
- **Search**: Searches your local library and enabled external sources at once. If one external source hiccups, results from other sources still appear normally.
- **Library**: Your personal space—Favorites, personal playlists, and pinned artists or albums (from both local and external sources), with customizable order.
- **Player**: Full-screen layouts on desktop and mobile, switchable between album cover and artist photo views, with synchronized lyrics.

### How Cross-Device Queue Handoff Feels

When you open or refresh an **idle** player on another device, FlareTune loads your account's latest queue and waits for you to press play (it never starts blasting audio unexpectedly):
- If handoff loads a **different track**, playback starts from the beginning.
- If it's the **same track** already paused on that device, your local position is preserved.

---

## Searching & Cross-Source Playlists

### Choosing Between Multiple Versions

Search with `"title artist"` to narrow results, then check the source badge, album, and duration. Preview live, remastered, or alternate recordings before saving them. Use **Play Next** to queue a track immediately, or add it to a playlist for later.

### Mixing Sources in One Playlist

You never have to split your playlists by music provider:

1. Create or open a playlist in **Library**.
2. Find uploaded local tracks and external tracks in **Search**, and add them all to the same playlist.
3. Play the list seamlessly in order on both Web and Android.

When you play, favorite, or add an external track to a playlist, FlareTune catalogs it into the instance library for faster access and shared lyrics—while keeping your favorites, personal playlists, and listening history strictly private to your account.

### What Happens If an External Source Goes Down?

Your playlists stay safe. Even if an external source is temporarily unavailable, loses authorization, or is turned off by the admin:
- Your favorites, playlist order, pinned items, and saved lyrics remain intact.
- Tapping an affected track explains clearly why it can't play instead of making it vanish.
- Once the source comes back, your original items play again without any cleanup.

---

## Android App & Offline Listening

The [Android app](https://github.com/arctan303/FlareTune-Client/releases) connects to the same instance and adds:
- Background playback and lock-screen controls;
- **Offline downloads for local library tracks**: Download songs, albums, or playlists from your own library before a flight or commute and listen without a connection.

> External-source tracks inside a mixed playlist still require an internet connection—only **uploaded local library tracks** can be downloaded offline.

---

## Lyrics & the Lyric Workbench

The player displays shared lyrics for the current recording—with line-by-line or word-by-word highlighting and translations when available.

If a track has missing, mistimed, or wrong-version lyrics, open the **[Lyric Workbench](lyric-workbench.en.md)** from the player menu to pick a better candidate or adjust timing. Curious how matching and AI translation work behind the scenes? See [How Lyric Matching Works](lyric-workbench-principles.en.md).

---

## Personal Settings & Connections

Open **Settings** from the sidebar to customize your experience:

- **General & Appearance**: Choose Light, Dark, or System theme, customize backgrounds and player options, and pick your UI language (Simplified Chinese, English, Traditional Chinese, Japanese, or Korean)—your choice syncs across devices.
- **Account & Security**: Update your avatar, display name, or password.
- **Connections & Devices**: Link [Google Sign-In](google-login.en.md), enable [Subsonic third-party clients](subsonic.en.md), or connect a [Xiaomi speaker](xiaomi-speaker.en.md).

Admins also see **Feature Settings** and **Site Management**; see [Administration](administration.en.md).

---

## Troubleshooting

| Issue | Where to Check |
| --- | --- |
| **Can't sign in on Android** | Make sure you entered the full HTTPS root URL (e.g. `https://music.example.com`) with no extra path. Test the same URL and account in your mobile browser first. |
| **Track shows in search, fails to play** | Check the track's source badge and player message. If every track from an external source fails, ask your admin to check [External Sources](administration.en.md#external-sources). |
| **Missing latest favorites or queue on another device** | Confirm both devices use the same instance and account. Pause playback on the receiving device, then refresh Web or tap Global Refresh in the Android sidebar. |
| **Lyrics drift further out of sync as the song plays** | That usually means a mismatched recording (e.g. live vs studio). Switch candidates in the [Lyric Workbench](lyric-workbench.en.md#adjusting-timing-or-clearing-lyrics) rather than forcing a flat offset. |

