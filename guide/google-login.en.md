# Google Sign-In

[简体中文](google-login.md) · [English](google-login.en.md)

Want to skip typing your username and password on every new browser? You can optionally enable **Google Sign-In** for your FlareTune instance.

It is disabled by default and designed to stay predictable:
- **Links existing accounts only**: Google Sign-In never auto-registers new users or merges accounts by email address, and never changes roles or personal data.
- **Local passwords stay active**: Standard username/password sign-in continues to work, and initial setup still requires a local password.

---

## Step 1: Admin Configuration

### 1. Create an OAuth Client in Google Cloud

Open [Google Cloud Console](https://console.cloud.google.com/) (an existing project is fine), configure the OAuth consent screen, and create a **Web application** OAuth client. Copy the **Client ID** and **Client Secret**.

> If your OAuth consent screen is still in **Testing** mode, add each member's Google email under **Test users**.

### 2. Enter the Settings in FlareTune

1. Sign in as an admin and go to **Settings → System Settings → Google Sign-In → Edit Configuration**.
2. Paste your **Client ID** and **Client Secret**.
3. Enter your **fixed callback origin**, such as `https://music.example.com`.
   - Include only scheme + host (+ port)—**no** path and **no** trailing slash.
   - Production requires HTTPS; local development can use a fixed origin such as `http://127.0.0.1:8790`.
4. Copy the generated callback URL shown in the dialog—for example:
   `https://music.example.com/auth/google/callback`
   Add it verbatim to **Authorized redirect URIs** in Google Cloud Console and save. Both sign-in and account linking share this exact URL.
5. Save the configuration in FlareTune, then flip the enable toggle on the card (saved immediately).

Visiting the login page at that origin will now show **Sign in with Google**.

> **About secret storage**
> - Client Secret is encrypted on the server using `SETUP_SECRET` and never displayed again. Leave it blank when editing other fields to keep the saved secret; changing Client ID requires entering its matching Secret.
> - Rotating `SETUP_SECRET` requires re-entering the Google Client Secret (local password sign-in is unaffected).
> - Turning off the toggle hides the login button while preserving existing member links.

---

## Step 2: Members Link Their Google Account

Once enabled, each member can choose whether to link Google:

1. Sign in with your FlareTune username and password first.
2. Open **Settings → Connections & Devices → Google Sign-In** and click **Link Google**.
3. Confirm your current local password, then choose your Google account and approve access.
4. Next time, click **Sign in with Google** to skip typing your local password.

### Good to Know
- **One-to-one linking**: Each Google account can link to only one FlareTune account.
- **Unlinking safely**: To switch Google accounts, unlink first and then link the new one. Unlinking requires confirming your local password and signs out all active sessions for that account, while keeping all playlists, favorites, and play history intact.
- **Account checks**: Disabled accounts or accounts that must change their password cannot use Google Sign-In until resolved.

---

## Troubleshooting

| Symptom | What to Check |
| --- | --- |
| **`redirect_uri_mismatch`** | Confirm the browser URL origin, FlareTune's configured origin, and Google Console's Authorized redirect URI match character for character. |
| **No Google button on the login page** | Check that the toggle is enabled, Client ID/Secret are saved, and you're visiting the exact configured origin (don't proxy through a different domain, or browser cookies won't match the callback). |
| **Sign-in expired or failed** | Start again in the same browser—don't copy callback links into another browser. If multiple tabs start sign-in at once, only the newest transaction completes. |
| **Account not linked** | Matching email addresses do not auto-link. Sign in with your local password first and link Google in Settings. |

References: [Google Web OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)

