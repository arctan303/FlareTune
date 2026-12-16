# Lyric Sources

[简体中文](lyric-sources.md) · [English](lyric-sources.en.md)

FlareTune includes **LRCLIB** out of the box. To improve hit rates for Chinese, Japanese, Korean, or word-by-word lyrics, admins can open **Settings → Administration → Services & sources → Lyrics service → Lyric sources** and add up to **8 custom lyric sources**.

---

## Adding a Custom Lyric Source

Click **Add Source** and fill in:

- **Name**: Displayed in the Lyric Workbench candidate list so members know where a candidate came from.
- **Note** (optional): Visible only to admins for maintenance notes.
- **Search URL & Download URL**: Full HTTPS endpoints that you have the right to use.
- **Source Translation Language**: Tells FlareTune which language this source's built-in translations use (e.g. Simplified Chinese), so the workbench can reuse matching translations without calling AI.

> **Security boundaries for custom sources**
> - Endpoints must be complete **HTTPS** URLs with no query parameters, fragments, or embedded URL credentials. IP literals, loopback/local hosts, non-standard ports, and redirects are blocked.
> - FlareTune sends only search metadata (title, artist, duration, candidate ID)—**never** site accounts or login credentials.
> - Endpoint URLs are visible only to admins; members query enabled sources through the server.
> - Disabling or deleting a source keeps previously saved lyrics intact.

---

## Use Quick Test Before Saving

You don't have to guess whether an endpoint works—fill in the URLs and click **Quick Test** directly inside the dialog (no need to save or enable first):

1. If a song is currently playing, Quick Test pre-fills its title, artist, and duration; you can also type any well-known track manually.
2. The server runs a search using your unsaved draft, then downloads and parses up to the first 3 candidates.
3. You'll see candidate count, search/download/parse timings, detected precision (word-level, line-level, or plain text), line count, and whether a translation was found.

> Seeing 0 candidates simply means that specific song wasn't found and download wasn't exercised yet—try a popular track before assuming the endpoint is broken. Click **Save** once you're happy with the test.

---

## Supported Endpoint Formats

Custom sources don't require scripting or custom headers. Any service implementing **either** of the two formats below is detected automatically (for other APIs, adapt the response in your own lightweight proxy).

### Format 1: Separate KRC / LRC Download (Kugou-style)

For example, Kugou's endpoints use Search URL `https://lyrics.kugou.com/search` and Download URL `https://lyrics.kugou.com/download`, with Source Translation Language set to Simplified Chinese.

**1. Search request (`GET`)**
Query params: `keyword` (title + artist), `duration` (ms, when available), `ver=1`, `man=yes`, `client=pc`.

Example response:
```json
{
  "candidates": [
    {
      "id": "track-1",
      "accesskey": "candidate-token",
      "song": "Example Song",
      "singer": "Example Artist",
      "album": "Example Album",
      "duration": 200000
    }
  ]
}
```

**2. Download request (`GET`)**
Requests word-level format first: `id`, `accesskey`, `fmt=krc`, `charset=utf8`, `ver=1`, `client=pc`, expecting `{"content": "BASE64_CONTENT"}`.
- Standard `krc1`-prefixed KRC payloads are decoded into **word-level timestamps** and built-in translations.
- If KRC is unavailable, FlareTune falls back to `fmt=lrc` (Base64 UTF-8 LRC).

### Format 2: Single Endpoint Returning Timed Lyrics & Translation (NetEase-style)

**1. Search request (`GET`)**
Query params: `s` (title + artist), `type=1`, `offset=0`, `limit=10`.

Example response:
```json
{
  "code": 200,
  "result": {
    "songs": [
      {
        "id": "track-1",
        "name": "Example Song",
        "artists": [{ "name": "Example Artist" }],
        "album": { "name": "Example Album" },
        "duration": 200000
      }
    ]
  }
}
```

**2. Download request (`GET`)**
Query params: `id`, `lv=1`, `kv=1`, `tv=1`, `yv=1`.

Example response:
```json
{
  "code": 200,
  "lrc": { "lyric": "[00:01.000]Example lyric" },
  "tlyric": { "lyric": "[00:01.000]Example translation" }
}
```

- If `yrc` or `klyric` word-level lines are present (`[lineStartMs,lineDuration]` followed by `(wordStartMs,wordDuration,flag)`), FlareTune parses them into word-by-word lyrics.
- `tlyric` is optional and aligned by timestamp.
- **No fabricated precision**: Word-level displays as word-level, line-level as line-level, and plain text as plain text.

---

## Request Budgets, Rate Limits & Safeguards

- **Bounded budget with LRCLIB reserve**: Multi-source searches share a bounded request budget while always reserving fallback capacity for built-in LRCLIB. If too many sources hit the budget cap, the UI distinguishes that clearly from upstream rate limits.
- **Deduplication & cooldowns**: Duplicate LRCLIB requests are coalesced and summaries briefly reused. Upstream rate limits honor `Retry-After` (defaulting to a 30-second cooldown) with a visible countdown for manual retry—no background retry loops, and candidates from other sources stay intact.
- **Timeouts & size caps**: Every fetch and decode step has strict limits so upstream errors never corrupt existing saved lyrics.

---

Curious how FlareTune scores and picks the best candidate across sources? Read [How Lyric Matching Works](lyric-workbench-principles.en.md) · [Back to Administration](administration.en.md)
