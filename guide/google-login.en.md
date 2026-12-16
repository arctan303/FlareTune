# Google Sign-In

[简体中文](google-login.md) · [English](google-login.en.md)

An administrator sets up Google sign-in once for the instance. Each member links an existing FlareTune account. The instance talks directly to Google. Members need no Cloud project and can still sign in with their local password.

**Only looking for YouTube Music?** See the [YouTube Music connection status](administration.en.md#external-sources). Google sign-in checks identity only. It requires no YouTube Data API or playlist permissions.

## 1. Copy the callback URL from FlareTune

Sign in as an administrator on the web. Go to **Settings → Administration → System settings → Google sign-in → Edit configuration**. On first use, FlareTune suggests the current site address. If your instance has multiple addresses, choose the one members normally visit.

![The Google sign-in card on a new instance, with Edit configuration beside the switch](images/google-login-edit-en.jpg)

| Field | Example |
| --- | --- |
| Callback origin in FlareTune | `https://music.example.com` |
| Authorized redirect URIs in Google | `https://music.example.com/auth/google/callback` |

Replace the example domain with your own. In FlareTune, enter only the scheme, host and port if needed. Omit the path and trailing slash. **Copy the full URL generated below the field** for step 3. Sign-in and account linking use the same callback.

![FlareTune adds /auth/google/callback to the example origin in the preview below the field](images/google-login-origin-en.jpg)

## 2. Set up the project and audience

1. [Create a Google Cloud project](https://console.cloud.google.com/projectcreate) with a recognizable name or select an existing project dedicated to this instance. A personal Google account can use **No organization**.
2. Open [Google Auth Platform Overview](https://console.cloud.google.com/auth/overview) and check the project name at the top. On first use, choose **Get started**. Enter an app name that members will recognize and a **User support email**. Members can see this address.
3. Choose **External** to invite family or friends. Internal access is limited to a Workspace or Cloud Identity organization. [Personal mode](https://support.google.com/cloud/answer/15544987?hl=en) is for the creator alone. You cannot switch a Personal project to multi-user access later.
4. Enter the contact email for project notifications. Read the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy). If you agree, accept it and finish creating the app.

## 3. Create a web client

Go to [Clients](https://console.cloud.google.com/auth/clients), choose **Create client** and select **Web application**. The FlareTune server receives Google's callback even when members sign in on Android. The client name helps you identify it in the console.

![Web application selected with FlareTune Web as the example client name](images/google-cloud-web-en.jpg)

There are two **Add URI** buttons. Use the one under **Authorized redirect URIs** and paste the full URL from step 1. You can leave **Authorized JavaScript origins** empty.

![JavaScript origins left blank, with the full callback in Authorized redirect URIs](images/google-cloud-callback-en.jpg)

Choose **Create** and immediately store the Client ID and Client Secret together in a secure location. [Google shows the full new secret only at creation](https://support.google.com/cloud/answer/15549257?hl=en). Keep credentials out of chat, screenshots, repositories and public guides.

## 4. Save and verify

1. In the FlareTune dialog from step 1, enter the Client ID and Client Secret from the same web client. Choose **Save Google configuration**. Check that the Google sign-in switch is on. The switch saves separately and should still show **Enabled** after a refresh.
2. Each member signs in with their local password, opens **Settings → Account & security → Sign-in & access → Google sign-in** and chooses **Link Google**. Confirm the current local password and choose a Google account. Members who already linked an account can skip this step.
3. Keep the original window signed in. In a private window, visit the address from step 1 and choose **Sign in with Google**. Confirm the original account, favorites and playlists appear.

Links are one-to-one within an instance. Google sign-in never creates members, links accounts by matching emails or changes roles. To switch Google accounts, unlink the current one with your local password. This signs you out on all devices. Sign in with your password to link a different account. Disabled accounts and accounts awaiting a mandatory password change cannot use Google sign-in.

## Invited members and public release

FlareTune requests only `openid email`. For these identity scopes, [Google’s Testing exception](https://support.google.com/cloud/answer/15549945?hl=en) lets members sign in without individual test-user entries or a seven-day authorization expiry. Organizational restrictions may still apply. Recheck eligibility if you add more scopes.

Before opening an instance to the public, check the home page, privacy policy, terms of service and authorized domains under **Branding**. Review the publishing status under **Audience** and follow Google's [brand verification guidance](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification) for domain ownership and review. Google’s publishing status and the FlareTune switch are independent.

Before changing clients, test password sign-in, keep a secure backup of the old settings and register the exact callback on the new client. Repeat step 4 with a linked member. If it fails, use the administrator window to restore the previous client ID, matching secret and callback origin. Keep the old project while other instances or services still depend on it.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Sign-in button missing | Check the switch and saved secret. The browser and Worker must see the configured scheme, host and port. A custom domain and `workers.dev` are separate origins. Each instance currently uses one callback origin. |
| `redirect_uri_mismatch` | Check the client ID in Google Cloud and recopy the full URI. Check the port, `/auth/google/callback` path and trailing slash. |
| Account not linked | Sign in with a local password to link Google. For new members, the administrator first creates the account and the member completes the required password change. |
| Sign-in failed or expired | Start again in the same browser. Avoid concurrent sign-in attempts and never forward a callback link. |
| Sign-in stopped after rotation | With the same Client ID, leave the secret blank to keep the saved value. After a Client ID change or `SETUP_SECRET` rotation, enter the matching Client Secret again. Turning off the switch keeps existing account links. |

## Local development

[Google allows HTTP on loopback addresses](https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation). [Google OAuth policies](https://developers.google.com/identity/protocols/oauth2/policies) require separate projects for development and production. Serve the web app, Worker and callback on the same origin. If the whole site runs at `http://127.0.0.1:8789`, register `http://127.0.0.1:8789/auth/google/callback` in Google. Use either `localhost` or `127.0.0.1` consistently.

The [default development setup](local-development.en.md) proxies Vite port `3000` to Worker port `8789`, so they may see different origins. The isolated `npm run preview` environment blocks requests to Google. For a real sign-in test, use the fixed address of a deployed development instance.
