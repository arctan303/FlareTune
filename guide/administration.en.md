# Administration

[简体中文](administration.md) · [English](administration.en.md)

## Management sections

After signing in as an administrator, two additional groups appear in the Settings sidebar (members cannot access these pages or their APIs):

- **Feature Settings**:
  - **Lyrics Settings**: configure online lyric search, custom lyric sources, target translation language, and AI lyric translation.
  - **AI Settings**: maintain named AI model profiles (combining provider connection, protocol, API key and model ID in one form).
  - **External Sources**: connect, enable and disable built-in external sources (such as YouTube Music) without redeploying.
- **Site Management**:
  - **Library Management**: browse, edit or delete local library tracks and metadata.
  - **Add Music**: select local audio files in the browser for small-batch uploads, inspect per-file results and retry failed items.
  - **Accounts**: create member accounts, manage roles, disable accounts or reset passwords.
  - **System Settings**: instance name, status, allowed origins and instance-level integrations such as Google sign-in.

Administrators upload their own audio files. Local audio, artwork and lyrics are served from private R2 through the Worker with session authentication.

## External sources

External sources are built into FlareTune. Administrators manage them under **Settings → Feature Settings → External Sources**:

- External sources use **instance-level binding**: once connected by an administrator, all active members can search, favorite, add to playlists and play on both web and Android.
- YouTube Music is disabled by default on a fresh install. Administrators can toggle it, pick a content region (defaulting to Smart) and choose whether to enable its built-in lyrics.
- Disabling an external source stops new requests to that source while keeping the local library playable and retaining saved settings for re-enabling later.

Use of any external source is subject to that platform's terms of service. FlareTune provides no commercial music catalog.

## AI settings

Maintain named AI model profiles under **Settings → Feature Settings → AI Settings**, supporting DeepSeek, OpenAI, Anthropic, Gemini and custom compatible endpoints (HTTPS base URL, protocol, API key and model ID).

- API keys are encrypted with a key derived from `SETUP_SECRET` and are never returned to the browser; leaving the key blank when editing preserves the stored key.
- Features that use AI (such as lyric translation) simply pick a configured profile and manage their own enable switch. Playback, search and playlists work without AI.

## Lyrics settings and sources

Under **Settings → Feature Settings → Lyrics Settings**, administrators configure:

- Online lyric search and custom lyric sources (built-in LRCLIB is always enabled; up to 8 custom sources with draft quick-testing). See [Lyric sources](lyric-sources.en.md).
- A unified **target translation language** shared by the workbench, AI translation and sources that support translation language selection.
- The AI lyric translation switch and its selected model profile.

Disabling or removing a source does not delete lyrics that have already been saved.

## Uploads and deletion

### Upload your first tracks

1. As an administrator, open **Settings → Site Management → Add Music** and select a few local audio files. Start with one track if you want to check the full path from upload to playback.
2. Check the title, artist, album, and cover in the upload form. Correct missing or inaccurate tags before uploading so you can find the track by that information later.
3. Start the upload and check the result for each track. If a track needs a retry, read its error message, correct the problem, and retry that item.
4. Confirm the upload in **Library Management**. Search for the track on the regular **Search** page and play it to check the audio and track details.

Deleting a track in Library Management requires confirmation. The app rejects deletion if playlists, playback history, or lyrics still reference the track.

## User images and private storage

Members can upload, replace or remove their own avatar in Account settings, and set covers for custom personal playlists (JPEG, PNG or WebP up to 5 MiB, stored as square WebP).

Private R2 stores user images under `users/<accountId>/avatars/` and `playlist-covers/`, readable only by the owning session. `users/` is a reserved prefix; do not set `MEDIA_PREFIX` to `users` or a subdirectory of it, and do not enable public bucket reads.

## Secrets and data

- `SETUP_SECRET` is used for initial instance claim and as the root material for deriving encryption keys for AI model keys, optional Google Client Secret, user-enabled Subsonic password copies and Xiaomi speaker credentials. It cannot reset administrator accounts.
- D1 stores accounts, sessions, library indexes, personal collections and instance settings; private R2 stores audio, artwork, lyrics and user images. See [Deployment and setup](deployment.en.md#backups-and-recovery) for backup and recovery steps.
