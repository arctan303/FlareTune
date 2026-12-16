# User Guide

[简体中文](using-flaretune.md) · [English](using-flaretune.en.md)

FlareTune brings your private music library and external sources (such as YouTube Music) into one unified player. Whether you listen in a browser or the [Android app](https://github.com/arctan303/FlareTune-Client), your favorites, playlists, lyrics, and playback queue stay with your account.

---

## First Sign-In and Playback

1. **Get your instance URL and account**: Ask your instance admin for the site address and login credentials. On Web, open the URL directly; on Android, enter the full HTTPS root URL (such as `https://music.example.com`, with no extra path).
2. **Play a track**: Pick something from **Home** (Featured Cards, Random picks or From your library), or open **Search** to find songs and artists across your library and any enabled external sources.
3. **Save a track** from its menu by choosing Favorites or a personal playlist.
4. **Pick up on another device**: Build a queue on your computer, then open Android (or refresh an idle Web tab on another device)—your recent queue is pulled automatically and ready to play with one tap.

> **Is the Home screen empty?**
> A brand-new instance starts with no music. If you're the admin, head to [Upload Your First Tracks](administration.en.md#upload-your-first-tracks) or enable an external source in Settings.

---

## Key Screens at a Glance

- **Home**: Your daily starting point—Featured Cards, Continue listening, Random picks, and From your library, with entries to the play queue, play history, and listening statistics.
- **Discover**: Browse the library by language (Chinese, English, Japanese, Korean, Instrumental, Other), artist, or album.
- **Search**: Searches your local library and enabled external sources at once. If one external source hiccups, results from other sources still appear normally.
- **Library**: Your personal space—Favorites, personal playlists, and pinned artists or albums (from both local and external sources), with customizable order.
- **Player**: Full-screen layouts on desktop and mobile, switchable between the Classic player and Artist photos appearances, with synchronized lyrics.

### How Cross-Device Queue Handoff Feels

When you open or refresh an **idle** player on another device, FlareTune loads your account's latest queue and waits for you to press play (it never starts blasting audio unexpectedly):
- If handoff loads a **different track**, playback starts from the beginning.
- If it's the **same track** already paused on that device, your local position is preserved.

---

## Searching & Cross-Source Playlists

### Choosing Between Multiple Versions

Search with `"title artist"` to narrow results, then check the source badge, album, and duration. Preview live, remastered, or alternate recordings before saving them. Choose **Play to the next song** to insert a track right after the current one, or add it to a playlist for later.

Artists with the same name stay separate until someone links them on the artist page. The link applies across the instance. Old links and pins still work, and registered original names, spelling variants and nicknames remain searchable. Unlinking restores the individual pages. Each recording keeps its identity.

### Mixing Sources in One Playlist

You can mix tracks from different sources in the same playlist.

1. Create or open a playlist in **Library**.
2. Find uploaded local tracks and external tracks in **Search**, and add them all to the same playlist.
3. In a playlist or Favorites, switch between All and an individual source, then search by title, artist or album. Play all, shuffle and multi-select use the current results. Clear filters to return to the full list. You can view tracks in default order, or sort by title, artist or duration, or reverse the order. Manual track reordering is unavailable.

A qualifying listen, a favorite or a playlist addition can add an external recording to the shared catalog. Other members can use the recording and lyrics, but your listening history, playlists and favorites stay private.

### What Happens If an External Source Goes Down?

Your playlists stay safe. Even if an external source is temporarily unavailable, loses authorization, or is turned off by the admin:
- Your favorites, playlist order, pinned items, and saved lyrics remain intact.
- Tapping an affected track explains clearly why it can't play instead of making it vanish.
- Once the source comes back, your original items play again without any cleanup.

---

## Android App

The [Android app](https://github.com/arctan303/FlareTune-Client/releases) connects to the same instance, syncs your favorites, playlists and listening history, and adds:
- Background playback and lock-screen controls;
- **Cross-device queue handoff**: Build a queue on your computer, pick it up on your phone and press play;
- **Account-isolated lyric caching**: Lyrics you already fetched can be reused without another lookup;
- **Network-interruption resume**: If connectivity drops mid-song, the app keeps the current track and position and continues according to your current playback intent when the network returns.

Playback of both local and external tracks on Android requires a network connection; there are no manual offline downloads or offline library browsing. Qualifying listens made while offline stay on the device and are submitted when connectivity returns.

---

## Lyrics & the Lyric Workbench

The player displays shared lyrics for the current recording—with line-by-line or word-by-word highlighting and translations when available.

If a track has missing, mistimed, or wrong-version lyrics, open the **[Lyric Workbench](lyric-workbench.en.md)** from the player menu to pick a better candidate or adjust timing. Curious how matching and AI translation work behind the scenes? See [How Lyric Matching Works](lyric-workbench-principles.en.md).

---

## Personal Settings & Connections

Open **Settings** from the sidebar to customize your experience:

- **Playback & appearance**: Pick your interface language (Simplified Chinese, English, Traditional Chinese, Japanese, or Korean)—your choice syncs across devices—and choose Follow system, Light, or Dark under **Appearance mode**. Under **Player appearance** you can select Classic player or Artist photos. This page also controls what happens when you click a song and whether the lyric interlude indicator is shown.
- **Account & security** lets you update your avatar, display name or password. Under **Sign-in & access**, link [Google Sign-In](google-login.en.md) or enable [Subsonic third-party clients](subsonic.en.md).

Admins also see the **Administration** group in Settings, with **Music library**, **Services & sources**, **Accounts**, and **System settings**. See the [administration guide](administration.en.md).

---

## Troubleshooting

| Issue | Where to Check |
| --- | --- |
| **Can't sign in on Android** | Make sure you entered the full HTTPS root URL (e.g. `https://music.example.com`) with no extra path. Test the same URL and account in your mobile browser first. |
| **Track shows in search, fails to play** | Check the track's source badge and player message. If every track from an external source fails, ask your admin to check the [external source](administration.en.md#external-sources) status. |
| **Missing latest favorites or queue on another device** | Confirm both devices use the same instance and account. Pause playback on the receiving device, then refresh Web or tap Refresh in the Android sidebar. |
| **Lyrics drift further out of sync as the song plays** | That usually means a mismatched recording (e.g. live vs studio). Switch candidates in the [Lyric Workbench](lyric-workbench.en.md#adjusting-timing-or-clearing-lyrics) rather than forcing a flat offset. |
