# FlareTune Documentation

[简体中文](README.md) · [English](README.en.md)

FlareTune is a self-hosted personal music service. An administrator deploys an instance, and members use the same instance's library and features from the web or Android app.

## Quick start

- **Set up your own music service.** Start with [Deployment and setup](deployment.en.md) for Cloudflare free usage allowances, resource bindings, first-time setup, and recovery. Then [upload your first tracks](administration.en.md#uploads-and-deletion).
- **Connect to an existing instance.** Follow [Sign in and play your first track](using-flaretune.en.md#sign-in-and-play-your-first-track), or [download the Android app](https://github.com/arctan303/FlareTune-Client/releases). See [FlareTune Client](https://github.com/arctan303/FlareTune-Client/blob/main/README.en.md) for app details.

## User guides

- [Using FlareTune](using-flaretune.en.md) covers multi-source search, mixed playlists, the player, your library, and preferences.
- [Using the lyrics workbench](lyric-workbench.en.md) covers finding and previewing candidates, replacing lyrics, adjusting timing, and clearing lyrics.

## Administration

- [Administration](administration.en.md) covers library uploads, member accounts, external sources, and system settings. [Backups and recovery](deployment.en.md#backups-and-recovery) explains what to save and restore.
- [Lyric source configuration](lyric-sources.en.md) covers custom sources, quick tests, interface formats, and rate limits.
- See the setup guides for [Google sign-in](google-login.en.md), [Subsonic clients](subsonic.en.md), and [Xiaomi speakers](xiaomi-speaker.en.md).

## How it works

- [How the lyrics workbench chooses lyrics](lyric-workbench-principles.en.md) explains recording matches, line and word timing, translation, and sharing lyrics within an instance.

## Development and project information

- [Project overview](../README.en.md) and [Introducing 1.0.0](../RELEASE-INTRO.en.md)
- [Local development](local-development.en.md) and [Contributing](../CONTRIBUTING.en.md)
- [Server HTTP API](../server/API.md) and [Lyrics API](../server/api/lyrics.md) in Chinese

Quickstarts are also available in [繁體中文](quickstart.zh-Hant.md), [日本語](quickstart.ja.md), and [한국어](quickstart.ko.md).
