<p align="center">
  <img src="guide/images/flaretune-logo-rounded.svg" alt="FlareTune" width="88" height="88">
</p>

<h1 align="center">FlareTune</h1>

<p align="center">
  <strong>Music, back in your hands.</strong><br>
  Turn your own library and external sources into a personal streaming hub — native across Web, Windows, and Android, serverless on Cloudflare.
</p>

<p align="center">
  <a href="https://flaretune.arcinks.com/en/"><strong>Website</strong></a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="https://flaretune.arcinks.com/en/docs/">Documentation</a> ·
  <a href="https://github.com/arctan303/FlareTune-Client">Official Clients</a>
</p>

<p align="center">
  <a href="https://github.com/arctan303/FlareTune/releases"><img src="https://img.shields.io/github/v/release/arctan303/FlareTune?style=flat-square&color=111113" alt="Latest Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111113?style=flat-square" alt="MIT License"></a>
  <a href="https://flaretune.arcinks.com/en/"><img src="https://img.shields.io/badge/runtime-Cloudflare%20Workers-f38020?style=flat-square" alt="Cloudflare Workers"></a>
  <a href="https://github.com/arctan303/FlareTune-Client/releases"><img src="https://img.shields.io/badge/Windows-10%2F11-0078d4?style=flat-square" alt="Windows Desktop Client"></a>
  <a href="https://github.com/arctan303/FlareTune-Client/releases"><img src="https://img.shields.io/badge/Android-6.0%2B-3ddc84?style=flat-square" alt="Android Client"></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · English · <a href="guide/quickstart.zh-Hant.md">繁體中文</a> · <a href="guide/quickstart.ja.md">日本語</a> · <a href="guide/quickstart.ko.md">한국어</a>
</p>

<br>

<p align="center">
  <a href="https://flaretune.arcinks.com/en/">
    <img src="guide/images/readme-web-player-en.jpg" alt="FlareTune fullscreen player and synced lyrics" width="880">
  </a>
</p>

<p align="center">
  <a href="https://flaretune.arcinks.com/en/">
    <img src="guide/images/readme-web-home-en.jpg" alt="FlareTune web library" width="880">
  </a>
</p>

<p align="center">
  <sub>Explore interactive Web, Desktop, Tablet, and Phone previews at <a href="https://flaretune.arcinks.com/en/">flaretune.arcinks.com/en</a></sub>
</p>

---

## Why FlareTune

- **One catalog, every source.** Search your private R2 library alongside optional third-party sources (YouTube Music built in), mix them into the same playlists, and unify artists across sources.
- **Native listening & queue handoff.** Web handles library management and lightweight playback; the official [Windows & Android clients](https://github.com/arctan303/FlareTune-Client) deliver native desktop audio, floating lyrics, Jetpack Compose mobile listening, background controls, and seamless queue handoff from desk to pocket.
- **Word-by-word lyrics & workbench.** Fluid artwork atmosphere with line- and word-timed lyrics. Compare candidates, calibrate timing, and optionally connect your own AI model for on-demand translations.
- **Serverless edge architecture.** Cloudflare Workers serves the API and Web player, D1 indexes your library, and private R2 stores audio and artwork—tuned carefully for Cloudflare Free allowances with zero VPS upkeep.
- **Data ownership & open ecosystem.** Everything lives in your own Cloudflare account. Supports multi-user isolation, optional self-hosted [Google Sign-In](https://flaretune.arcinks.com/en/docs/google-login/), [Subsonic clients](https://flaretune.arcinks.com/en/docs/subsonic/), five interface languages, and light/dark themes.

| Dimension | Traditional Self-Hosting | FlareTune |
| --- | --- | --- |
| **Runtime** | Rent a VPS, maintain Docker, TLS, and reverse proxies | Runs on Cloudflare Workers at the edge with zero server upkeep |
| **Storage & Egress** | Limited by host bandwidth and disk upgrades | Private R2 with 10 GB free storage and zero egress fees |
| **Music Sources** | Usually limited to local downloaded files | Private R2 library and third-party sources mixed in one queue |

## Quick Start

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

Clicking the button automatically provisions and binds the Worker, an empty D1 database, and a private R2 bucket in your Cloudflare account:

1. **Enable R2 & deploy**: Enable R2 in Cloudflare, click Deploy, and set a random `SETUP_SECRET` of at least 32 characters.
2. **Claim admin**: Open your deployed URL (`*.workers.dev` or your custom domain) to initialize the database and create the first administrator.
3. **Start listening**: Upload your audio in **Settings → Administration → Music library**, or enable external sources under **Services & sources → Library sources**, then connect via the [Windows or Android app](https://github.com/arctan303/FlareTune-Client/releases).

> See the full [Deployment Guide](https://flaretune.arcinks.com/en/docs/deployment/) and [Free Allowances & Costs](https://flaretune.arcinks.com/en/docs/deployment/#free-allowances-and-costs).

## Ecosystem & Docs

- **Website & Docs**: [flaretune.arcinks.com/en](https://flaretune.arcinks.com/en/) · [All Docs](https://flaretune.arcinks.com/en/docs/) · [User Guide](https://flaretune.arcinks.com/en/docs/using-flaretune/) · [Administration](https://flaretune.arcinks.com/en/docs/administration/) · [Lyric Sources](https://flaretune.arcinks.com/en/docs/lyric-sources/) · [Local Development](https://flaretune.arcinks.com/en/docs/local-development/)
- **Official Clients**: [FlareTune-Client (Android & Windows available)](https://github.com/arctan303/FlareTune-Client) · iOS open to community
- **Local Management Tool**: [FlareTune-Manager (Windows / macOS / Linux)](https://github.com/arctan303/FlareTune-Manager) — batch ingest, local loudness & AI jobs, D1 backups, and storage audits ([Guide](https://flaretune.arcinks.com/en/docs/manager/))
- **Contributing**: Read the [contribution guide](CONTRIBUTING.en.md) or open an issue on [GitHub](https://github.com/arctan303/FlareTune/issues). FlareTune ships in 5 languages (Simplified Chinese, English, Traditional Chinese, Japanese, and Korean)—native speakers are very welcome to submit translation polish PRs.

## License

Original code and documentation are licensed under [MIT](LICENSE). The protocol's MD5 implementation retains [Apache-2.0](licenses/legacy-flaretune-Apache-2.0.txt). See [ASSETS.md](ASSETS.md) for third-party content and brand artwork.
