<p align="center">
  <img src="client/public/favicon.svg" alt="FlareTune" width="112" height="112">
</p>

<h1 align="center">FlareTune</h1>

<p align="center">
  <strong>Deploy once. Bring your own library and external sources together in a private streaming service.</strong>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="guide/quickstart.zh-Hant.md">繁體中文</a> · <a href="guide/quickstart.ja.md">日本語</a> · <a href="guide/quickstart.ko.md">한국어</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-F38020" alt="Runs on Cloudflare Workers">
  <a href="https://github.com/arctan303/FlareTune-Client/releases"><img src="https://img.shields.io/badge/client-Android-3DDC84" alt="Android client"></a>
</p>

FlareTune is a **personal streaming media hub** on Cloudflare. The server, accounts, library and web player run on Workers, metadata lives in D1, and audio and artwork stay in private R2 storage, with no always-on server to maintain. Music you upload and external sources enabled by your administrator join one library: sign in to the same instance from the web or Android to search, save, build playlists and play.

**[Deploy your instance](#deploy-your-instance)** · [Get the Android client](https://github.com/arctan303/FlareTune-Client/releases) · [User guide](guide/using-flaretune.en.md) · [Changelog](CHANGELOG.en.md)

> **1.0.0 is a fresh installation.** The new version uses a new architecture and an empty database; there is no migration from earlier versions. If you already run FlareTune, prepare a new Worker, D1 database, private R2 bucket and YouTube KV namespace. [Deployment and setup](guide/deployment.en.md#first-installation)

## Everything is a source

```mermaid
flowchart LR
  local["Your library (private R2)"] --> hub
  yt["YouTube Music"] --> hub
  more["More sources later"] -.-> hub
  hub["FlareTune hub<br/>Unified library · Accounts and access · Lyrics"] --> web["Web player"]
  hub --> android["Android client"]
```

- **One library model**: songs, artists and albums from every source share one format, each with a stable ID. Searches cover several sources at once, and a failing source does not hide results from the others.
- **Cross-source playlists**: put your uploaded tracks and external tracks in the same playlist; both the web and Android play them in order. Pin albums and artists to your personal library.
- **Nothing lost when a source drops**: if an external source is temporarily unavailable, library tracks, favorites, playlist order and lyrics remain, and playback explains what went wrong. Once the source recovers, the same items play again.
- **Connect once for everyone**: administrators connect, enable and disable external sources from the web. Members of the instance share them, with no redeployment.

## Everyday listening

- **Two clients, one instance**: the web player deploys with the server. The [Android client](https://github.com/arctan303/FlareTune-Client) signs in with your instance's HTTPS address and supports background and lock screen controls plus offline downloads. Each client keeps its own queue; favorites and playlists are shared.
- **A considered player**: queue, repeat and shuffle, desktop and mobile fullscreen layouts, and line or word synchronized lyrics. Audio format support depends on the client; the server does not transcode.
- **Lyrics workbench**: open it from the player to search online, preview candidates and let it pick the best match. Optionally fill in translations with AI or adjust timing by hand. Lyrics for a recording are shared across the instance.
- **Room for everyone**: administrators can create multiple accounts. Favorites, personal playlists and listening statistics are kept separately for each account.
- **Start with your files**: administrators upload small batches on the web, review each file's result and retry any that fail.

Optional extras: [Google sign-in](guide/google-login.en.md), [Subsonic clients](guide/subsonic.en.md), [Xiaomi speakers](guide/xiaomi-speaker.en.md), [lyric sources](guide/lyric-sources.en.md), five interface languages, and light and dark themes.

## Deploy your instance

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

1. Prepare a Cloudflare account with R2 enabled. Use the wizard to create or bind a Worker, an empty D1 database and a private R2 bucket.
2. Set a random `SETUP_SECRET` of at least 32 characters and keep it safe.
3. Open the deployed URL, verify the secret, create the first administrator, then upload music and enable external sources as needed.

Cloudflare R2 Standard includes **10 GB-month of free storage each month**, enough to start a small private library. Workers, D1 and storage operations have their own allowances, and FlareTune is optimized for usage on Cloudflare's free plan. Whether you stay at zero cost depends on total account usage, requests and the optional services you enable; see [allowances and costs](guide/deployment.en.md#free-allowances-and-costs).

Initial setup runs inside the application; no manual database migration is needed. See the [deployment guide](guide/deployment.en.md) for full steps, manual deployment, backups and upgrades. A new Cloudflare account follows the platform's current onboarding prompts.

## Boundaries

- FlareTune provides no music. Your library is for listening to and organizing audio you have the right to use.
- External sources such as YouTube Music are optional. Administrators connect them on their own, and use is subject to each platform's terms of service. FlareTune does not guarantee that an external source stays available.
- Google sign-in, AI translations, and third-party lyric and image sources are optional external services that may have their own costs or availability limits. Listening works without them.

## Docs and contributions

| Entry | Contents |
| --- | --- |
| [User guide](guide/using-flaretune.en.md) | Playback, playlists, lyrics, languages and appearance |
| [Administration](guide/administration.en.md) | Library, accounts, external sources and instance configuration |
| [Deployment](guide/deployment.en.md) | Installation, allowances, secrets, backups and upgrades |
| [Android client](https://github.com/arctan303/FlareTune-Client) | Installers, connecting to an instance and local builds |
| [Local development](guide/local-development.en.md) | React/Vite/Workers development and checks |
| [All docs](guide/README.en.md) | User, administrator and client documentation |
| [Contributing](CONTRIBUTING.en.md) | Code, translation, design, testing and feedback |

FlareTune grew from my personal player, “乐境”, after more than a year of iteration, and continues as an independent open-source project. Report reproducible problems through [GitHub Issues](https://github.com/arctan303/FlareTune/issues), or contribute code, design, translations and documentation.

Original code and docs use the [MIT](LICENSE) license; the protocol MD5 implementation retains [Apache-2.0](licenses/legacy-flaretune-Apache-2.0.txt). Music, photos and brand assets follow their [own terms](ASSETS.md); MIT does not cover them.
