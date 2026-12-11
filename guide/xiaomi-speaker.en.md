# Xiaomi Speaker Output

[简体中文](xiaomi-speaker.md) · [English](xiaomi-speaker.en.md)

> **Experimental feature**
> Currently verified only on the **Xiaomi Smart Speaker Play (model L05B, reference firmware 1.68.2)** with **local library MP3 tracks** (no live transcoding). Other models, firmwares, and audio formats are not guaranteed.

Xiaomi Speaker Output turns the FlareTune Web player into a remote control for your smart speaker: pick songs, manage your queue, follow lyrics, and adjust volume in the browser while audio plays directly from the speaker—no extra NAS or always-on computer required.

---

## Connecting & Playing

### 1. Link Your Xiaomi Account
Each member manages their own speaker connection independently:
1. In the Web app, go to **Settings → Connections & Devices → Xiaomi Speaker** and review the authorization notice.
2. Scan the QR code using the Xiaomi account bound to your speaker and confirm on your phone (QR codes expire after ~5 minutes; click **Retry check** if needed, or generate a new code once expired).

### 2. Enable Speaker Output
1. Open **Speaker Output** from the player's More menu or a track menu.
2. Select your **L05B** speaker and turn on **Enable Speaker Output**.
   - If a track is already playing in the browser, it is sent to the speaker immediately.
   - If playback is paused, the speaker stays quiet until you press play.

### 3. Everyday Controls
- **Keep using normal Web controls**: Next/previous, pause/resume, and queue editing work as usual. The browser keeps running the stream muted in the background to drive lyrics (a slight timing offset between speaker audio and browser lyrics is normal).
- **Single volume slider**: While speaker output is active, the Web volume slider, mute toggle, scroll wheel, and shortcuts control **speaker volume**; turning speaker output off restores your local browser volume.
- **Safe hand-back**: Turning off speaker output stops the speaker first, then restores local audio. If the stop confirmation is uncertain or someone else takes over the speaker, the browser stays muted or paused so sound doesn't suddenly blast from both devices.
- **Page refresh**: Reloading the page does not auto-enable speaker output—re-enable it whenever you want to cast again.

---

## Privacy & Temporary Audio Links

Wondering how the speaker plays audio when your R2 bucket stays private?

1. **Encrypted per-user tokens**: Your Xiaomi account token is encrypted on the server using a key derived from `SETUP_SECRET` and is never sent to the browser. Re-scan if authorization expires or `SETUP_SECRET` is rotated.
2. **Per-track temporary links**: When casting a song, FlareTune generates a short-lived, session-bound media link for that single track—your R2 bucket stays completely private.
3. **Automatic invalidation**: Changing tracks, stopping playback, unlinking the speaker, signing out, or disabling the account immediately revokes subsequent requests to the old link.

> **Network requirement**: Your FlareTune instance must have a valid **HTTPS URL reachable from the speaker's network** (`localhost` won't work).
> Admins who want speaker traffic to use a separate custom HTTPS domain bound to the same Worker can set `SPEAKER_MEDIA_ORIGIN` (origin only, e.g., `https://music.example.com`, no path).

---

## Known Limitations

- **Browser progress is approximate**: Seeking or clicking lyrics sends a seek request to the speaker, though the device may not always report exact playback position back. If the UI reports uncertain delivery, check whether the speaker is already playing before clicking again.
- **Queue auto-advance needs the tab open**: Closing the browser tab lets the current song finish on the speaker, but automatic next-track advancement requires the Web tab to stay active.
- **Not currently supported**: Non-MP3 formats, multi-room sync, cloud background queues, voice selection, or reverse control from the Mi Home app. Because this relies on community-documented MiNA endpoints, upstream protocol changes may require re-linking or updates.

[Back to User Guide](using-flaretune.en.md)

