# FlareTune 1.0.0 Subsonic 兼容 API

先在 Web 的「连接与设备」为自己的账号启用 Subsonic，再在客户端填写实例根 HTTPS 地址。兼容端点采用 `/rest/{method}` 或 `/rest/{method}.view`。详见 [Subsonic 使用指南](https://flaretune.arcinks.com/docs/subsonic/)。

## 请求

- 使用 GET。流媒体、下载和封面端点也支持 HEAD。
- 发送协议版本 `v`、客户端名 `c`、账号 `u`、随机盐 `s` 和令牌 `t=MD5(password + salt)`。可设 `f=json`，默认 XML。使用 `getOpenSubsonicExtensions` 发现扩展。
- JSON 协议响应将状态和数据放在 `subsonic-response` 下。媒体成功时直接返回原始内容。音频可使用 HTTP Range 拖动。
- Web 使用 `GET /api/account/subsonic` 和 `PUT /api/account/subsonic` 管理当前账号的兼容开关，遵循[会话 API](../API.md#连接与认证)。部署、代理和诊断日志应剔除协议凭据所在的查询参数。

## 常用方法

| 能力 | 常用方法 |
| --- | --- |
| 核验连接 | `ping`、`getUser` |
| 本站曲库 | `getArtists`、`getArtist`、`getAlbum`、`getSong`、`search3` |
| 播放、下载和封面 | `stream`、`download`、`getCoverArt` |
| 当前账号歌单和收藏 | `getPlaylists`、`getPlaylist`、`createPlaylist`、`updatePlaylist`、`deletePlaylist`、`star`、`unstar` |
| 歌词 | `getLyrics`、`getLyricsBySongId` |

兼容曲库提供本站可播放音频。实际方法与参数见[协议入口](../src/instance/freshSubsonic.js)、[曲库处理](../src/instance/subsonic/catalog.js)和[歌单处理](../src/instance/subsonic/playlists.js)。
