# Subsonic Clients

[简体中文](subsonic.md) · [English](subsonic.en.md)

In addition to the official Web and Android apps, FlareTune supports the **Subsonic 1.16.1** API and the **OpenSubsonic lyrics extension**. You can connect third-party players like **StreamMusic (音流)**, Feishin, or Symfonium directly to your FlareTune instance.

---

## How to Connect

For security, Subsonic access is **off by default** and enabled per account:

1. In the FlareTune Web app, open **Settings → Account & security → Sign-in & access → Third-party music clients**.
2. Turn on **Allow Subsonic client connections** and verify with your current login password.
3. In your Subsonic client, choose **Subsonic** as the server type and enter:
   - **Server URL**: Your FlareTune root URL (e.g., `https://music.example.com`, **without** `/rest`).
   - **Username & Password**: Your regular FlareTune credentials.
   - **Auth Mode**: Select **token / salt** (plaintext password param `p` and API keys are not supported).
4. **Disable transcoding**: Choose original quality and disable server-side transcoding or bitrate limits in the client.

> **Password changes & security**
> - Subsonic's `token/salt` auth requires the server to store an extra AES-GCM encrypted copy of your password (isolated from Web login, which still uses an irreversible hash).
> - Turning off the toggle, changing your password, or having an admin reset your password **immediately deletes** this encrypted copy and disables Subsonic access. Simply re-verify with your new password to turn it back on.
> - Turning off access immediately blocks new API/stream requests, though files already cached locally by your client are not removed automatically.

---

## Supported Features

Built for lightweight Cloudflare Workers, FlareTune's Subsonic layer focuses on core listening and library workflows:

| Supported | Notes |
| --- | --- |
| **Browse & Search** | Artists, albums, tracks, and search (catalog directory views cache for ~60 s per Worker instance; supports up to 10,000 tracks) |
| **Original Playback & Download** | Direct original-quality streaming, HTTP `Range` seeking, offline downloads, and cover art |
| **Favorites & Personal Playlists** | **Two-way sync** with Web and Android—favorites and regular playlists created or edited in a Subsonic client show up on Web and vice versa (up to 50 regular playlists, 500 tracks each) |
| **Lyrics & Auto-Fetch** | Standard Subsonic lyrics plus OpenSubsonic `songLyrics` v1/v2; missing lyrics trigger automatic lookup on first request |

### Not Supported
- Server-side transcoding, thumbnail resizing, play count scrobbling (`scrobble`), play history/queue sync, album/artist favorites, shared playlists, podcasts, video, or admin management.

---

## Synchronized Lyrics & Word-by-Word Support

FlareTune implements OpenSubsonic **`songLyrics` v1 and v2**:
- Standard `getLyrics` and default `getLyricsBySongId` return plain text or line-by-line timed lyrics.
- Clients supporting v2 (`enhanced=true`) receive **word-by-word timestamps** (accurate for CJK and emoji) and a separate **translation layer**, already adjusted by your saved Lyric Workbench offset.

> **Why does my client still show plain line-by-line lyrics?**
> Even though FlareTune serves v2 word-level and translation data, rendering it requires the **client app itself** to implement `songLyrics` v2 and request `enhanced=true`. Many clients still default to traditional LRC rendering.

References: [Subsonic API](https://www.subsonic.org/pages/api.jsp) · [OpenSubsonic songLyrics v2](https://opensubsonic.netlify.app/docs/extensions/songlyrics/)

---

## Troubleshooting

### A track stays stuck at `00:00`?
1. Confirm original quality is selected (transcoding disabled) and your server connection is healthy.
2. If access was previously disabled or hit an error, some clients (such as StreamMusic) may cache the error XML as an `.mp3` file locally. Clear that track's local cache inside the client and re-fetch—**do not delete the track from your server library**.

### Privacy Note for Instance Admins
Subsonic passes authentication tokens (`t` and `s`) in URL query strings. Keep query-string invocation logs disabled on Cloudflare and any reverse proxy or log collector, and never share full URLs containing `t` or `s` in public issue reports.

[Back to User Guide](using-flaretune.en.md)
