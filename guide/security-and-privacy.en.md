# Security & Credential Isolation

[简体中文](security-and-privacy.md) · [English](security-and-privacy.en.md)

Running a personal music hub on the public internet raises practical security questions: can anyone scrape your audio files, and how are your passwords, AI API keys, and third-party tokens protected?

This guide outlines FlareTune's security boundaries and credential isolation model.

---

## Private R2 Storage & Live Session Revocation

- **No Public Buckets**: R2 public access stays disabled. Audio, cover art, lyrics, and private user images under `users/<account-id>/` are always authenticated by the Worker before streaming.
- **Immediate Revocation**: Sessions are stored as token hashes in D1 (`account_sessions`). Signing out, changing a password, unlinking Google Sign-In, or disabling an account revokes the affected sessions immediately—blocking both API calls and subsequent media stream requests.
- **Rolling Session Lifetime**: Normal sessions last 180 days and renew automatically when checked from a trusted origin, at most once per day; an idle session expires after about half a year. Expired, revoked, suspended or password-change sessions cannot be restored by renewal, and a temporary sign-in for a mandatory password change lasts only 15 minutes.
- **Per-Account Isolation**: Favorites, personal playlists, queues, listening stats, and user images are strictly isolated by `account_id`, with CSRF and same-origin checks protecting browser write operations.

---

## Password Hashing & Enumeration Resistance

Cloudflare Workers WebCrypto caps a single `PBKDF2` call at 100,000 iterations. FlareTune chains **6 rounds × 100,000 iterations** (600,000 effective PBKDF2-SHA256 iterations) with domain-separated per-round salts:

- Constant-time byte comparison prevents timing leaks;
- Unknown usernames still execute an equivalent dummy KDF calculation so attackers cannot enumerate valid accounts by response time;
- Persistent rate limiting protects login endpoints against online guessing.

---

## Purpose-Scoped Key Derivation from `SETUP_SECRET`

`SETUP_SECRET` (at least 32 high-entropy characters, stored only in Worker environment secrets) is never used directly as a single shared cipher key. Instead, FlareTune derives **separate purpose-specific keys**:

- **Initial Admin Claim**: Verified in browser memory (10-minute window) to initialize an empty instance; cannot reset an existing admin password.
- **Isolated Secret Encryption**: Separate derived keys encrypt AI model API keys, Google OAuth Client Secret, and optional Subsonic password copies (AES-GCM, bound to account and password version).
- **Never Returned to Browsers**: Stored secrets are never echoed back to the UI.
- **Burn-on-Change for Subsonic**: Subsonic's `token/salt` auth requires an encrypted password copy; the feature is off by default, and turning it off, changing your password, or resetting a password immediately deletes the encrypted copy.
- **Sign-in and music sources.** Google sign-in verifies identity for your instance. The administrator manages playback sources separately. After rotating `SETUP_SECRET`, re-enter affected secrets.

---

## Outbound Request Guardrails

The instance YouTube Music connection provides shared search and playback. FlareTune does not send play or like events to a personal account. The provider may record authorized requests. Only the owner can see their FlareTune favorites and playlists. A track added to a local playlist can enter the shared catalog.

- **Custom Lyric Sources**: Restricted to standard HTTPS URLs; blocks plain HTTP, IP literals, loopback/local hosts, non-standard ports, embedded URL credentials, and redirects. Only track metadata (title, artist, duration, candidate ID) is sent, with strict timeout and payload limits.
- **Log Hygiene**: Keep query-string logging disabled on proxies and monitoring tools so Subsonic tokens (`t`, `s`) are never recorded in plain logs.

---

Related: [Architecture & Design](architecture.en.md) · [Deployment & Setup](deployment.en.md) · [Google Sign-In](google-login.en.md) · [Subsonic Clients](subsonic.en.md)
