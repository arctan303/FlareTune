# Administration

[简体中文](administration.md) · [English](administration.en.md)

Admins manage the instance under **Settings → Administration**, which contains **Music library**, **Services & sources**, **Accounts** and **System settings**. Regular members cannot open these pages or call the admin endpoints.

---

## Admin Controls at a Glance

### Music library
- Choose **All**, **Local** or an available external source, then switch between songs, artists and albums. Manage cataloged local and external recordings, shared credits and albums here, and upload local audio.
- **Source settings** in the header opens **Services & sources → Library sources**; **Upload songs** opens the upload page.

### Services & sources
- **Content language** sets the shared lyrics translation language and Chinese script. Save your selections to apply them.
- **Library sources** shows local library and YouTube Music status. Choose **Configure** next to YouTube Music to switch the source on or off, check or renew authorization, pick a content locale and decide whether to fetch YouTube lyrics.
- **Lyrics service** provides **Lyrics processing** for online lookup, lyrics AI, the AI model plan and thinking mode, plus **Lyric sources** for built-in LRCLIB and custom sources.
- **AI service** maintains named model profiles (provider, protocol, API key and model ID) used by features such as lyric translation.

### Accounts and System settings
- **Accounts** lets you create accounts, assign roles, disable accounts and reset passwords.
- **System settings** shows the instance status and lets you manage the site name, allowed origins and [Google sign-in](google-login.en.md).

---

## Upload Your First Tracks

Start with one or two tracks to confirm everything plays smoothly before uploading larger batches:

1. Open **Settings → Administration → Music library**, choose **All** or **Local**, then **Upload songs** and select audio files on your computer.
2. Check the extracted title, artist, album, and cover art. Fix any missing or garbled tags right in the form—search and discovery rely on these fields.
3. Start the upload and watch per-track progress. If a track shows **Retry Needed**, check its error message, adjust if needed, and retry that single item.
4. Check the track under **Music library → Local → Songs**, then find and play it from the regular **Search** page.

### Manage catalog entries

Find the recording under its source. You can edit the title, artists, album, language and cover for both local and cataloged external tracks. Edits apply to your instance and leave the provider’s copy untouched.

- **Deleting a local track** requires confirmation. A playlist (including Favorites), play receipts or cumulative plays, listening history, playback checkpoint or saved lyrics referencing it will block deletion. Without references, only the track metadata is deleted and uploaded media is kept.
- **Removing an external track from the catalog** discards instance edits and returns the track to its original source details. The original recording, members’ favorites, playlist entries and listening history remain. It can still appear in provider search results. A qualifying listen, favorite or playlist addition can add it to the catalog again.

### Changing one credit or every linked track

- For a single incorrect credit or release, select the correct artist or album in the track editor. Choose collaborators in credit order. You can create separate artists with the same name and select a default for future uploads. A compilation can have its own album artist.
- Edit an album's display name to change how it appears across linked tracks. Clear it to restore the original. Artists also support display names and aliases. Editing a track title leaves a same-titled album unchanged.
- A manual language correction takes priority. If the source lacks reliable audio language information, FlareTune can reuse an existing lyric language decision for that recording. Tracks with insufficient evidence remain playable under Other.

---

## External Sources

As an administrator, open **Settings → Administration → Services & sources**. In the **Library sources** group, choose **Configure** next to YouTube Music; you can also get there from **Source settings** in Music library. New instances start with this source disabled. Each member keeps their own favorites and mixed playlists in FlareTune.

![A connected YouTube Music source with a switch, connection status, content locale and lyrics preference](images/source-youtube-en.jpg)

- **Check the status.** “YouTube Music connected” means the instance has a connection on record. Individual tracks may still be unavailable. If authorization needs attention, check the source account and its authorization status. Changing the Google sign-in client alone does not require reconnecting the source.
- **Adjust preferences.** The source switch takes effect immediately. **Content locale** defaults to **Smart (prefer original titles)**. Choosing a region manually can change search results and the language of song details. After changing **Content locale** or **Fetch YouTube lyrics**, choose **Save**.
- **Pause access.** Turning the source off preserves the connection settings, saved lyrics and playlist entries. Local playback continues. Confirming **Disconnect** removes the current connection for all members.

### Can I use the Google sign-in secret for YouTube Music?

[Google sign-in](google-login.en.md) verifies member identity. The built-in source has a separate device authorization flow and no field for an API key or playback token. A source token depends on account authorization and cannot be created directly in Cloud Console. Keep sign-in secrets, browser cookies and credentials issued to other apps out of source settings.

The [YouTube Data API](https://developers.google.com/youtube/v3/getting-started) provides search and resource data. Creating an API key does not grant standalone audio playback rights. Google's [device authorization flow](https://developers.google.com/identity/protocols/oauth2/limited-input-device) is intended for limited-input devices such as TVs. [YouTube developer policies](https://developers.google.com/youtube/terms/developer-policies) restrict undocumented interfaces, audio separation and background playback. The built-in source plays media differently from the [official embedded player](https://developers.google.com/youtube/iframe_api_reference). Check permitted uses before deployment. FlareTune does not supply commercial music.

---

## AI Settings

To enable **AI Lyric Translation**, create one or more named model profiles under **Settings → Administration → Services & sources → AI service → AI model configuration**:

- Supports **DeepSeek, OpenAI, Anthropic, Gemini**, and custom compatible providers (just enter the HTTPS base URL, protocol, API key, and model ID).
- API keys are encrypted on the server using keys derived from `SETUP_SECRET` and are **never returned to the browser**. Leave the key field blank when editing a profile to keep the existing key.
- Skipping AI setup has zero impact on playback, search, playlists, or standard lyrics.

---

## Content Language and Lyrics Service

Open **Settings → Administration → Services & sources**. Under **Content language**, choose a translation language for the workbench, AI and supported sources. **Chinese script** defaults to **Keep original**. Simplified or Traditional Chinese applies to catalog names, playback lyrics and Chinese translations. Ambiguous text may keep its original spelling. Reopen the content to see changes. Stored metadata and editable lyrics remain intact.

Use **Lyrics service** to manage lookup and translation. **Lyrics processing** toggles **Fetch lyrics online** and **Enable lyrics AI**, selects the AI model plan, and exposes thinking mode where the model supports it. **Lyric sources** lists built-in LRCLIB and custom sources.

- **Online lookup and custom sources**: Built-in LRCLIB is controlled by the **Fetch lyrics online** switch; you can add up to **8 custom lyric sources** and run **Quick test** before saving. See [Lyric Sources](lyric-sources.en.md).
- **AI lyric translation**: Turn on **Enable lyrics AI** and select one of the model plans you configured above.

> Disabling or removing a lyric source **never** deletes shared lyrics that have already been saved.

---

## User Images & Storage Safety

Members can change their avatar under **Account & security** and upload custom covers for regular personal playlists (JPEG, PNG, or WebP up to 5 MiB each, stored as square WebP).

Private user images are stored in R2 under `users/<internal-account-id>/avatars/` and `playlist-covers/`, accessible only with that user's live session. Keep two storage rules in mind:

1. **Keep the R2 bucket strictly private**: Never enable public read access—audio, covers, lyrics, and user images are all served through the authenticated Worker.
2. **Never set `MEDIA_PREFIX` to `users` or a subdirectory of `users/`**: That prefix is reserved for private user images.

---

## Data & Routine Backups

- **D1 Database**: Accounts, sessions, catalog index, favorites/playlists, play history, and settings.
- **Private R2 Bucket**: Audio files, covers, lyrics, and user images.
- **`SETUP_SECRET`**: Master key used to encrypt AI keys, Google Client Secret, and Subsonic password copies (cannot reset admin passwords).

See [Deployment & Setup → Backup and Recovery](deployment.en.md#backup-and-recovery) for full export and restore steps.
