# Introducing FlareTune 1.0.0

FlareTune is a personal music streaming hub that runs on Cloudflare. One deployment includes the server, web player, and administration interface. D1 stores library metadata, and a private R2 bucket holds your uploaded audio and artwork.

## Bring your music into one library

- **Start with your own music.** Administrators can upload small batches of audio files in the browser, review each result, and retry individual failures.
- **Play multiple sources in one player.** An administrator can enable YouTube Music. Members can search the local library and enabled sources together and mix tracks from different sources in a playlist. Favorites and playlists belong to each account, and members can pin albums and artists to their personal library.
- **Follow along with the lyrics.** The web player supports line and word timing. The lyrics workspace lets you look up lyrics, preview candidates, and adjust timing. Administrators can also configure AI translation.
- **Connect what you use.** Google sign-in, Subsonic clients, and Xiaomi speakers are optional.

## Deploy your own instance

Set up Cloudflare Workers, an empty D1 database, a private R2 bucket, and a `SETUP_SECRET` for initial setup. Follow the deployment guide to configure the YouTube Music KV and streaming bindings. Then open your instance, create the first administrator, and upload your first tracks. You provide the music for your library, and the administrator can connect YouTube Music when needed.

[Deployment and setup](https://github.com/arctan303/FlareTune/blob/v1.0.0/guide/deployment.en.md) · [Web user guide](https://github.com/arctan303/FlareTune/blob/v1.0.0/guide/using-flaretune.en.md)
