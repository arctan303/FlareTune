# FlareTune 1.1.x Subsonic 兼容 API

先在 Web 的「设置 → 账号与安全 → 登录与接入 → 第三方音乐客户端」为自己的账号启用 Subsonic，再在客户端填写实例根 HTTPS 地址。兼容端点采用 `/rest/{method}` 或 `/rest/{method}.view`。详见 [Subsonic 使用指南](https://flaretune.arcinks.com/docs/subsonic/)。

## 请求与扩展

- 支持 `GET` 与 OpenSubsonic `formPost`（`POST` + `application/x-www-form-urlencoded`，最大 64 KiB）。流媒体、下载、封面和头像端点也支持 `HEAD`。
- 发送协议版本 `v`（`1.13`–`1.16`）、客户端名 `c`、账号 `u`、随机盐 `s` 和令牌 `t=MD5(password + salt)`。可设 `f=json`，默认 XML。鉴权成功路径零 D1 写入，失败计数使用独立 `subsonic_fail` 桶，不影响 Web/Android 登录。
- 使用 `getOpenSubsonicExtensions` 发现扩展：当前声明 `songLyrics` v1/v2、`formPost` v1、`indexBasedQueue` v1。
- Web 使用 `GET /api/account/subsonic` 和 `PUT /api/account/subsonic` 管理当前账号的兼容开关，遵循[会话 API](../API.md#连接与认证)。部署、代理和诊断日志应剔除协议凭据所在的查询参数。

## 常用方法

| 能力 | 常用方法 |
| --- | --- |
| 核验连接与状态 | `ping`、`getLicense`、`getUser`、`getAvatar`、`getNowPlaying`、`getScanStatus`、`getOpenSubsonicExtensions` |
| 本站与已入库多源曲库 | `getMusicFolders`、`getIndexes`、`getArtists`、`getArtist`、`getAlbum`、`getSong`、`getMusicDirectory`、`search2`、`search3`、`getRandomSongs`、`getAlbumList`、`getAlbumList2` |
| 语种流派与发现 | `getGenres`、`getSongsByGenre`、`getArtistInfo`、`getArtistInfo2`、`getAlbumInfo`、`getAlbumInfo2`、`getTopSongs`、`getSimilarSongs`、`getSimilarSongs2` |
| 播放、下载与封面 | `stream`（本地原文件直出；已入库可用外源按 `maxBitRate`/`format` 映射三档音质）、`download`（仅限本地曲目）、`getCoverArt`、`getCoverArt2`（兼容别名；支持 `cover_*`、`al-*`、`ar-*`、`pl-*` 及 `ETag`/`304`） |
| 歌单、收藏与资料库 Pin | `getPlaylists`、`getPlaylist`、`getPlaylist2`（兼容别名）、`createPlaylist`、`updatePlaylist`、`deletePlaylist`、`getStarred`、`getStarred2`、`star`、`unstar`（支持曲目、歌手、专辑） |
| 播放上报与跨端队列 | `scrobble`（`submission=true` 写入播放事件与历史）、`getPlayQueue`、`savePlayQueue`、`getPlayQueueByIndex`、`savePlayQueueByIndex`（底层最多保留 50 首去重队列） |
| 歌词 | `getLyrics`、`getLyricsBySongId`（支持 `enhanced=true` 逐字 cue 与译文层） |

实际方法与参数见[协议入口](../src/instance/freshSubsonic.js)、[曲库处理](../src/instance/subsonic/catalog.js)、[媒体处理](../src/instance/subsonic/media.js)、[播放与队列](../src/instance/subsonic/playback.js)和[歌单处理](../src/instance/subsonic/playlists.js)。
