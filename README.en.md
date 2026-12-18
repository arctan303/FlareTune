<p align="center">
  <img src="guide/images/flaretune-logo-rounded.svg" alt="FlareTune logo" width="96" height="96">
</p>

<h1 align="center">FlareTune</h1>

<p align="center">
  <strong>Stream your music library and external sources in one player.</strong>
</p>

<p align="center">
  <strong><a href="#quick-start">Deploy your instance</a></strong> · <a href="guide/using-flaretune.en.md">User guide</a> · <a href="https://github.com/arctan303/FlareTune-Client/releases">Android download</a> · <a href="RELEASE-INTRO.en.md">Introducing 1.0.0</a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · English · <a href="guide/quickstart.zh-Hant.md">繁體中文</a> · <a href="guide/quickstart.ja.md">日本語</a> · <a href="guide/quickstart.ko.md">한국어</a>
</p>

FlareTune is a personal music service on Cloudflare. The server and web player deploy together. D1 stores library metadata, and a private R2 bucket holds your uploaded audio and artwork.

## Multiple sources, one library

```mermaid
flowchart LR
    files["Your music"] --> library["FlareTune library"]
    sources["External sources"] --> library
    library --> web["Web player"]
    library --> android["Android client"]
```

- **Search and organize.** Search your library and enabled external sources together. Mix tracks from different sources in a playlist and pin albums or artists. Saved entries and lyrics stay in your library when a source is temporarily unavailable.
- **Listen on web and Android.** Favorites, mixed playlists, listening history and the latest queue follow your account across devices. Search within a playlist and filter songs by source. Android supports background playback, lock-screen controls, lyric caching and resuming after a network interruption.
- **Follow synchronized lyrics.** Read line- or word-timed lyrics. Search and preview candidates in the lyrics workspace, adjust timing, or enable AI-assisted translation.
- **Manage your instance.** Upload small batches in the browser with per-file retries, manage member accounts, and enable optional external sources for your instance. YouTube Music is available in the first release.

You can also connect [Google sign-in](guide/google-login.en.md) and [Subsonic clients](guide/subsonic.en.md). The web player offers five interface languages and light and dark themes.

## Quick start

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

1. Enable R2 in your Cloudflare account. Follow the [deployment guide](guide/deployment.en.md) to set up a Worker, an empty D1 database, a private R2 bucket, and the required YouTube Music bindings.
2. Set a random `SETUP_SECRET` of at least 32 characters. Open your instance in the browser to initialize the database and create the first administrator.
3. Open **Settings → Administration → Music library**. Choose **Upload songs** for local audio, or configure an external source in **Source settings** (under **Services & sources → Library sources**).

Use music you have the right to store and play. External services have their own terms, availability, and costs. See [Cloudflare allowances and costs](guide/deployment.en.md#free-allowances-and-costs).

## Documentation and contributions

[Administration](guide/administration.en.md) · [Lyric sources](guide/lyric-sources.en.md) · [Local development](guide/local-development.en.md) · [All docs](guide/README.en.md)

FlareTune grew out of the personal music player “乐境” and is maintained as an independent open-source project. See the [contribution guide](CONTRIBUTING.en.md) or report reproducible issues on [GitHub](https://github.com/arctan303/FlareTune/issues).

Original code and documentation use the [MIT license](LICENSE). The protocol's MD5 implementation retains [Apache-2.0](licenses/legacy-flaretune-Apache-2.0.txt). See [asset licensing](ASSETS.md) for third-party content and brand artwork.
