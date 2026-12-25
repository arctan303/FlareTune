# FlareTune HTTP 接口

现行 Worker 从 [flaretune.js](src/flaretune.js) 进入[实例路由](src/instance/freshRouter.js)。浏览器和原生程序使用实例根 HTTPS 地址以及当前账号的会话。

## 连接与认证

1. 请求 `GET /api/instance/status` 检查实例是否为 `ready`。新实例在 Web 中完成认领和管理员创建。
2. 使用 `POST /api/auth/login` 登录，保存服务端设置的会话 Cookie。使用 `GET /api/auth/session` 读回账号及 CSRF 令牌；需要改密的账号先完成 `POST /api/auth/change-password`。
3. 已登录写请求带可信 `Origin`、`X-Requested-With: FlareTune` 和 `X-CSRF-Token`。客户端可带 `X-FlareTune-Expected-Account` 校验会话对应的账号。
4. 普通业务 JSON 响应包含 `ok`，成功时读取 `data`，失败时读取 `error`。会话、实例状态、协议接口及媒体有各自的响应形式。

密码与 Google 普通登录有效期为 180 天。`GET /api/auth/session` 在有效期内自动续期，每 24 小时最多延长一次。原生端应保存该响应更新的 Cookie。临时密码会话仅 15 分钟，不续期。业务请求失败时通过会话接口核对身份，网络故障不代表已退出。

## 业务入口

| 接口 | 用途 |
| --- | --- |
| `GET /api/tracks/search` | 搜索曲目、歌手和专辑，使用 `q`、`type`、`cursor`，可按来源或语种筛选 |
| `GET /api/tracks`、`/api/artists`、`/api/albums` | 浏览曲库，使用 `nextCursor` 继续分页。省略 `language` 浏览全部。`other` 包含五个主要语种之外及未标语种的条目。曲目请求可用 `sort=recently_added` 按实际入库时间浏览。 |
| `GET /api/tracks/{id}`、`/api/artists/{id}`、`/api/albums/{id}` | 读取曲目、歌手或专辑详情 |
| `GET /api/artist-groups`、`GET /api/artist-groups/candidates?q=&online=1` | 读取实例总歌手列表（含 `revision`）与合并候选。写入使用 `POST /api/artist-groups`、`PATCH/DELETE /api/artist-groups/{id}`、`POST /api/artist-groups/{id}/members`、`DELETE /api/artist-groups/{id}/members/{artistId}`，均校验 `expectedRevision`。旧 `/api/artists/links` 与总歌手封面上传已移除。 |
| `GET /api/artists/{id}/photos` | 读取歌手或总歌手的固定写真工作区 `{revision, managed, photo, mode}`（单个 `photo` 或 `null`）。`POST .../candidates` 挂削候选，`POST .../automatic` 自动匹配，`PUT .../photos` 选定候选，`PUT .../photos/upload?expectedRevision=` 上传（Web）；媒体为 `GET /media/artist-photos/{id}?v=revision`。旧 `/api/artist-photo` 与旧写真路径已移除。 |
| `/api/account/playlists`、`/api/account/library` | 操作当前账号的歌单、收藏和个人资料库 |
| [曲库身份、收听历史与混合歌单](api/multisource.md) | 管理曲库录音与署名、收听回执、站内歌单权限 |
| `GET /api/account/sync-state` | 正常会话读取 `catalogRevision`、本账号 `libraryRevision`、`historyRevision` 及轻量 `playbackCheckpoint` 摘要（单行主键点查，含 `revision`、`updatedAt`、`trackId`、`positionSec`、`deviceId`、`deviceLabel`，无检查点时为 `null`）。浏览版本对账可用 `includePlaybackCheckpoint=0` 省略摘要。 |
| `GET / PUT / DELETE /api/account/playback-checkpoint` | 跨端续听接力单行检查点。`PUT` 保存当前账号的 `trackId`、`positionSec`、`queueTrackIds`（去重保序最多 50 首）、`queueIndex`、`deviceId`、`deviceLabel` 并递增 `revision`（或传 `{ clear: true }` 清除）；`GET` 读取当前账号检查点并尽量解析 `track` 与 `queueTracks`（断源/已删曲目列入 `unavailableTrackIds` 且不报错）；`DELETE` 清除当前账号检查点。所有写请求校验会话、CSRF 与 `X-FlareTune-Expected-Account`。 |
| `GET /media/tracks/{id}` | 按曲目详情返回的媒体地址取流，支持 HTTP Range |
| `GET /api/account/playback-checkpoint?summary=1` | 单独读取 `data.checkpoint` 摘要，结构与 `sync-state.playbackCheckpoint` 一致，无曲目展开。 |
| `GET / PATCH /api/account/listening-preferences` | `GET` 返回 `data.preferences`，含 `songClickAction`（`insert` 或 `replace`，默认 `insert`）与 `showLyricInterludes`（布尔值，默认 `true`）。每次 `PATCH` 更新一个已知字段，`data` 返回已保存的字段和值。会话按实例和登录账号校验。 |
| [原生歌词](api/lyrics.md) | 读取、查词、选用候选、调时和补译 |
| `/api/admin/catalog/tracks`、`/api/admin/extensions/youtube` | 管理员维护实例曲库及 YouTube Music。曲库列表可显式传 `includeTotal=1` 取得精确总数。Web 操作见[管理指南](https://flaretune.arcinks.com/docs/administration/)。 |
| `/api/admin/accounts`、`/api/admin/accounts/{id}` | 管理员列出、创建和更新账号；`DELETE /api/admin/accounts/{id}` 永久删除账号，请求体须含 `confirmDelete: true` 与当前 `expectedUpdatedAt`。本人账号不可删除（409 `SELF_DELETE_FORBIDDEN`），最后一位可用管理员受保护，版本不符返回 409。删除在同一事务清除账号行及级联的个人数据（凭据、会话、Google/Subsonic 凭证、歌单、收藏、历史、播放接力），并清理个人语言/收听偏好/图片槽位与图片记录、`google_oauth_states`、`catalog_upload_receipts`，追加 `account.delete` 审计；共享曲库不受影响。随后尽力删除 R2 `users/<accountId>/` 前缀对象。`offline_device_proofs` 行保留并标记 `deleted = 1`，客户端携带离线凭证请求 `/api/auth/session` 时可读到 `offlineAccountState.state = "deleted"`。 |
| [Subsonic 接入](api/subsonic.md) | 兼容客户端的认证、媒体、歌单和歌词 |

D1 达到账号日读行限制时，普通业务入口返回 HTTP 503、`D1_READ_QUOTA_EXCEEDED` 和距 UTC 日界的 `Retry-After` 秒数。客户端可沿用现有缓存和待传操作，并推迟自动探测。

日志和反馈应省略会话 Cookie、CSRF 令牌和包含凭据的链接。
