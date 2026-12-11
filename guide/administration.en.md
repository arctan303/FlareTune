# Administration

[简体中文](administration.md) · [English](administration.en.md)

When you sign in with an admin account, **Settings** includes two additional sections alongside personal settings: **Feature Settings** and **Site Management**. Regular members cannot open these pages or call admin endpoints.

---

## Admin Controls at a Glance

### Feature Settings
- **Lyric Settings**: Enable or disable online lyric lookup, add and test custom lyric sources, set the instance-wide translation language, and toggle AI lyric translation.
- **AI Settings**: Manage named AI model profiles (provider, protocol, API key, and model ID) used by features like lyric translation.
- **External Sources**: Enable, configure, or disable built-in external sources (such as YouTube Music) without redeploying.

### Site Management
- **Upload Music**: Upload local audio files directly from your browser, inspect metadata per track, and retry any failed items.
- **Catalog Management**: Browse, edit metadata/covers, or delete uploaded tracks.
- **Account Management**: Create member accounts, assign roles, disable accounts, or reset passwords.
- **System Settings**: View instance status, configure the site name, allowed origins, and [Google Sign-In](google-login.en.md).

---

## Upload Your First Tracks

Start with one or two tracks to confirm everything plays smoothly before uploading larger batches:

1. Open **Settings → Site Management → Upload Music** and pick local audio files from your computer.
2. Check the extracted title, artist, album, and cover art. Fix any missing or garbled tags right in the form—search and discovery rely on these fields.
3. Start the upload and watch per-track progress. If a track shows **Retry Needed**, check its error message, adjust if needed, and retry that single item.
4. Confirm the track appears in **Catalog Management**, then find and play it from the regular **Search** page.

> **Deleting tracks**
> Catalog Management asks for confirmation before deleting a track. If a track is still referenced by a playlist, play history, or saved lyrics, deletion is blocked to prevent broken entries.

---

## External Sources

External sources are built into FlareTune and managed in **Settings → Feature Settings → External Sources**:

- **Instance-level binding**: Configure an external source once as an admin, and every active member can search, favorite, build mixed playlists, and play tracks from it on Web and Android.
- **YouTube Music**: Disabled by default on fresh installs. You can toggle it anytime, choose a content region (defaults to Auto), and decide whether to use its built-in lyrics.
- **Safe to disable anytime**: Turning off an external source stops new upstream requests while keeping your configuration saved for later. Local tracks keep playing normally, and external tracks already in member playlists remain intact.

> Always follow the terms of service of any external source you enable. FlareTune does not supply commercial music content.

---

## AI Settings

To enable **AI Lyric Translation**, create one or more named model profiles in **Settings → Feature Settings → AI Settings**:

- Supports **DeepSeek, OpenAI, Anthropic, Gemini**, and custom compatible providers (just enter the HTTPS base URL, protocol, API key, and model ID).
- API keys are encrypted on the server using keys derived from `SETUP_SECRET` and are **never returned to the browser**. Leave the key field blank when editing a profile to keep the existing key.
- Skipping AI setup has zero impact on playback, search, playlists, or standard lyrics.

---

## Lyric Settings and Sources

In **Settings → Feature Settings → Lyric Settings**, you control lyric behavior across the instance:

- **Online lookup & custom sources**: Built-in LRCLIB is always enabled, and you can add up to **8 custom lyric sources** with built-in Quick Test before saving. See [Lyric Sources](lyric-sources.en.md).
- **Instance translation language**: Shared by the Lyric Workbench, AI translation, and sources that support language selection.
- **AI lyric translation**: Toggle on and select one of your configured AI model profiles.

> Disabling or removing a lyric source **never** deletes shared lyrics that have already been saved.

---

## User Images & Storage Safety

Members can upload their own avatar in personal settings and custom covers for regular personal playlists (JPEG, PNG, or WebP up to 5 MiB each, stored as square WebP).

Private user images are stored in R2 under `users/<internal-account-id>/avatars/` and `playlist-covers/`, accessible only with that user's live session. Keep two storage rules in mind:

1. **Keep the R2 bucket strictly private**: Never enable public read access—audio, covers, lyrics, and user images are all served through the authenticated Worker.
2. **Never set `MEDIA_PREFIX` to `users` or a subdirectory of `users/`**: That prefix is reserved for private user images.

---

## Data & Routine Backups

- **D1 Database**: Accounts, sessions, catalog index, favorites/playlists, play history, and settings.
- **Private R2 Bucket**: Audio files, covers, lyrics, and user images.
- **`SETUP_SECRET`**: Master key used to encrypt AI keys, Google Client Secret, Subsonic password copies, and Xiaomi speaker tokens (cannot reset admin passwords).

See [Deployment & Setup → Backup and Recovery](deployment.en.md#backup-and-recovery) for full export and restore steps.

