# Lyric sources

[简体中文](lyric-sources.md) · [English](lyric-sources.en.md)

Administrators manage lyric sources under **Settings → Feature settings → Lyrics workbench**. The built-in LRCLIB source is always enabled. Choose **Add source**, then enter a name, an optional note, the search and download URLs, and the source translation language. The workbench detects the interface and the available timing. For the same candidate, it prefers word timing, then line timing, then plain text. You can add up to eight sources and edit, enable, disable or delete each one. Names appear in candidate lists, and only administrators can see notes. Disabling a source preserves its configuration. Saved lyrics remain available after disabling or deleting a source. Saving applies changes to the current source, and Cancel discards the draft. Refresh the page and reopen the dialog after a revision conflict.

Previous custom configurations retain their endpoints and IDs when read, and the first save writes the new named-source list. LRCLIB always uses its official URL, `https://lrclib.net/api`; previous changes to its URL or enabled state no longer apply. Restore the previous lyric-source settings snapshot together with older code when rolling back.

Customization covers endpoint URLs and source details; requests and responses must follow the formats below. There is no arbitrary request-header or script editor. Use HTTPS search and download endpoint URLs you are entitled to access. The domains below are examples. URLs cannot include credentials, query strings or fragments; IP literals, local hostnames, nonstandard ports and redirects are unsupported. Requests contain song metadata and candidate identifiers, without application login credentials. Only administrators receive endpoint URLs; members can read enabled source IDs, names and lyrics.

## Quick test

Enter the endpoint URLs in the Add or Edit source dialog, then run the quick test. When a current song is available, its title, artist and available duration are filled in automatically. You can use the current song again or enter a title and artist yourself. The test uses the current unsaved draft; you do not need to save or enable the source first.

The test searches, then downloads and parses up to the first three candidates. Results show the candidate count, search/download/parsing stages and elapsed time. A successful parse shows the actual lyric type, line count and whether a translation is available. No candidates means this search found no match and downloading remains unverified; it does not establish that the service is broken or fully usable. Network, timeout, download and parsing failures show a reason and can be retried after editing the inputs. Test again after changing the source or test song.

The quick test returns a summary. Endpoint URLs, raw lyrics and candidate access tokens stay on the server. After testing, an administrator can select **Save** to apply the configuration.

## Search and download endpoints

To configure KuGou manually, enter `https://lyrics.kugou.com/search` as the search URL and `https://lyrics.kugou.com/download` as the download URL. Select Simplified Chinese as the source translation language.

Example endpoints: `https://lyrics.example.com/search` and `https://lyrics.example.com/download`. Search uses GET with `keyword` (title and artist), `duration` (milliseconds, when available), `ver=1`, `man=yes` and `client=pc`:

```json
{"candidates":[{"id":"track-1","accesskey":"candidate-token","song":"Example Song","singer":"Example Artist","album":"Example Album","duration":200000}]}
```

Download uses GET with `id`, `accesskey` from search, `fmt=krc`, `charset=utf8`, `ver=1` and `client=pc`. Return `{"content":"BASE64_CONTENT"}`. KRC content contains the `krc1` header and the format's compressed/encrypted payload; the app decodes word timing and available translations. If KRC is unavailable, it requests `fmt=lrc` with Base64-encoded UTF-8 LRC content. Word timestamps produce word-timed lyrics, line timestamps produce line-timed lyrics, and content without timing produces plain text. The app does not invent higher timing precision.

## Legacy endpoint compatibility

Existing sources keep their configured interface. The workbench can also detect the following search format for new sources.

Example endpoints: `https://lines.example.com/search` and `https://lines.example.com/download`. Search GET parameters are `s` (title and artist), `type=1`, `offset=0` and `limit=10`:

```json
{"code":200,"result":{"songs":[{"id":"track-1","name":"Example Song","artists":[{"name":"Example Artist"}],"album":{"name":"Example Album"},"duration":200000}]}}
```

Download GET parameters are `id`, `lv=1`, `kv=1` and `tv=1`. The workbench also sends `yv=1` to request word timing when available. A source can return word timing in `yrc` or `klyric`. Each line starts with `[lineStartMs,lineDurationMs]`, and each text segment starts with `(wordStartMs,wordDurationMs,flag)`. A line-timed response looks like this.

```json
{"code":200,"lrc":{"lyric":"[00:01.000]Example lyric"},"tlyric":{"lyric":"[00:01.000]Example translation"}}
```

`tlyric` is optional and aligned by timestamp. Set **Source translation language** to identify supplied translations correctly when comparing the lyrics AI target language. Each source stores its own endpoint pair. Services using another response shape need their own server-side adapter.

Source requests and tests have timeout, response-size and decoding limits. Failures retain existing lyrics. Matching considers title, artist, version and duration. Members can preview and import candidates in the workbench. New searches use enabled sources.

Queries across sources share a bounded request budget while preserving built-in LRCLIB fallback capacity. Searching many sources can reach the operation's request limit; the interface distinguishes this from upstream throttling. Completed lyrics and candidates remain available. Select fewer sources and retry if the operation reaches its limit.

Duplicate LRCLIB requests are coalesced, successful candidate summaries are briefly reused and outgoing calls are paced; preview inspection and import still perform fresh validation. Upstream rate limits honor Retry-After, with a 30-second cooldown when no wait is provided. Candidate search and preview failures show a reason and countdown, followed by an explicit retry. Retrying one source retains other candidates and does not start an automatic retry loop. Third-party services may still refuse requests, and the displayed wait does not guarantee recovery.

[Back to administration](administration.en.md)
