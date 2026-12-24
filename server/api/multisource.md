# 多源曲库、收听历史和混合歌单

沿用[会话、写请求与响应约定](../API.md#连接与认证)。所有个人入口从正常会话取当前账号。切换实例或账号时丢弃旧请求的结果。时间戳与修订号原样回传。遇到 409 刷新相关对象后重新确认，避免重复提交。

## 曲库身份和管理

- `GET /api/tracks/search` 接受 `q`、`type=all|tracks|artists|albums`、`source`、`language`、`limit` 和不透明的 `cursor`。原名和已登记别名通过索引与全文搜索共同召回。站内歌手组先归一再分页。搜索不会批量登记陌生来源。保留不同录音与不同发行版本。
- `GET /api/artists/{id}` 的成员请求保留请求 ID，通过 `canonicalArtistId` 返回主歌手；合并详情统一在顶层返回 `name`、`coverUrl`、`photo`、`aliases`、`sources` 与 `members`。`GET /api/artist-groups` 返回 `{ revision, groups }`，`GET /api/artist-groups/candidates?q=&online=1` 返回 `{ revision, candidates }`（含 `groupId`）。`POST /api/artist-groups` 以 `memberIds` 建组，`PATCH /api/artist-groups/{id}` 改名称/别名，`DELETE /api/artist-groups/{id}` 解散，`POST/DELETE /api/artist-groups/{id}/members` 增删成员，均校验 `expectedRevision`。旧 `/api/artists/links` 与旧总歌手封面字段/上传已移除。映射对实例生效，固定和取消固定按账号处理。
- 歌手与总歌手写真统一为单张固定文件：`GET /api/artists/{id}/photos` 返回 `{ revision, managed, photo, mode }`（只读；未入库临时外部 ID 返回 `managed: false, photo: null`），`POST .../photos/candidates`、`POST .../photos/automatic`、`PUT .../photos`、`PUT .../photos/upload` 写入，媒体为 `/media/artist-photos/{id}?v={revision}`。旧 `/api/artist-photo`、`photos[]` 数组、旧 UUID 子路径和旧 `cover_ref`/`cover_source_artist_id` 字段/上传已移除。自动补全在歌手 `?visit=1` 或显式 `automatic` 时执行，读取工作区不产生写入。
- 管理员在 `/api/admin/catalog/artists`、`/api/admin/catalog/albums` 用 `GET` 列表或追加 `/{id}` 读详情。列表可传 `q`、`source=all|local|youtube`（默认全部）、`offset`、`limit`（1–100，默认 40），返回对应数组和 `nextOffset`。按身份自己的来源筛选。详情含 `originalName`、`displayName`、`aliases`、`updatedAt`。
- 向集合 `POST` 新建本地身份，歌手传 `name`，专辑传 `title`。向详情 `PATCH` 时传 `expectedUpdatedAt`。可改 `displayName`（空串恢复原名）和 `aliases`（含自动保留的旧展示名至多 64 个）。本地歌手可设 `defaultForName`。专辑的 `artistId` 和 `year` 可分别更改，传 `null` 明确清空，在三方源再次返回时也生效。管理端专辑保留原指派的 `artistId`，`artistSource` 为该歌手的来源。每次更改共享展示名都会影响关联入口。
- `GET /api/admin/catalog/tracks` 按录音来源筛选。传 `source=all|local|youtube`（省略时沿用本地），可传 `q`、`limit`（1–100）、`cursor`、`includeTotal=1`。返回 `tracks`、`nextCursor` 和按需计算的 `total`。只列正式入库曲目。成员端 YouTube 录音的 `cataloged` 标识当前是否已入库。
- 管理员用 `GET /api/admin/catalog/tracks/{id}` 读取单曲。`source` 始终为录音来源，`creditedArtists[].source`、`albumSource` 分别表示已指派的歌手和专辑身份来源。在同一路径 `PUT` 时传 `expectedUpdatedAt` 和改动字段。两种来源均可改 `title`、`language`、有序 `artistIds`（空数组解除）、`albumId`（`null` 解除）和已上传的 `coverRef`。可选其他来源已登记的身份，或用 `artist`、`album` 文本按本地规则匹配。未改封面时省略 `coverRef`，清除时传 `null`。YouTube 的 `customCover` 标识自定义曲目封面，清除后恢复来源封面。本地另支持 `albumArtistId`、`albumArtist`、`year` 等字段。
- 部分 YouTube 合唱署名只有名字。调整其他歌手或顺序时，可用 `artistCredits` 代替 `artistIds`，以 `{ "id": "art_loc_..." }` 选择身份，以 `{ "keepIndex": 1 }` 保留当前修订的 `creditedArtists` 中下标为 1 的无 ID 署名。下标从零计，不能重复或自行提交姓名。总署名数最多 32。
- `DELETE /api/admin/catalog/tracks/{id}` 用 `expectedUpdatedAt` 和 `confirmDelete:true` 确认。本地歌曲仍被任意账号的歌单（含收藏）、播放回执或累计、收听历史、接力检查点（当前曲目或队列）或已保存歌词引用时返回 409 `TRACK_IN_USE`，不修改歌曲、引用、审计或同步版本；无引用时删除歌曲元数据及其附属记录（包括上传回执、贡献者关联、音频属性和未命中的歌词记录），保留已上传的媒体对象，返回 `{deleted:true,id}`。对已入库 YouTube 歌曲，成功返回 `{id,removed:true}`：共享曲库移出该录音并撤销本次入库以来的手工曲目修改，来源快照、歌词、私人收藏、歌单及历史仍按原 ID 读取，再次新增收藏、加入歌单或产生新有效收听可重新入库；浏览和重复回执不触发入库。编辑与移出均不向音乐平台写入。
- `POST /api/admin/catalog/reconcile` 接受 `after`、`limit`（1–6）和 `recoverSource`（默认关闭）。返回 `inspected`、`changed`、`unresolved`、`deferred` 和 `next`。下一批将非空 `next` 作为 `after`。开启来源核验会访问共享来源，仅补有依据的缺项。人工纠正受保护，不产生 AI 调用。

## 有效收听与历史

- `POST /api/account/play-events` 的 `events` 至多 25 条。每条含稳定的 `eventId`、`trackId` 与毫秒时间 `playedAt`。新客户端报告 `mode`（`manual`、`auto`、`repeat`）。有真实入口才成对提供 `originKind`（`artist`、`playlist`、`album`）与 `originId`。客户端累计实际播放 30 秒，短于 60 秒的录音听满一半即合格。浏览、拖动跳过和恢复暂停不计。
- 响应含 `recorded`、`historyRevision`、`acceptedEventIds`、`deferredEventIds` 和 `rejectedEventIds`。重试保留原事件和时间，不给旧事件补造入口。`GET /api/account/sync-state` 可用于比较修订。
- `GET /api/account/play-events?view=summary&includeHistoryRevision=1` 在同一批查询内附带本账号的 `historyRevision`，空排行也可返回。省略参数时保留原响应。Web 首页借已有统计预览检查新修订，只在历史缺失或落后时补读，保留七分钟浏览对账和播放中的稳定批次。
- `GET /api/account/history` 返回 `revision`、`tracks`（最多 100）、`artists`（40）、`collections`（专辑和歌单共 40）。按最后有效收听倒序。摘要含 `playedAt`、`playCount`、`manualCount`、`lastManualAt` 和 `lastEventId`。首页在本机生成，搜索和历史队列留在设备。
- 向同一路径 `DELETE` 提交 `expectedRevision` 与 `kind`（`track`、`artist`、`album`、`playlist`、`collection` 或 `all`）。单一类型可附 `ids` 选 1–100 个对象，省略则清该范围。返回更新后的历史。保留防重回执、累计统计及队列，迟到旧事件不恢复清除项。

## 混合歌单和登录

管理员管理实例的搜索与播放通道。Google 登录由各实例自建，只为已绑定的 FT 账号建立会话。音乐来源与成员登录分别配置。客户端从 `/api/account/playlists` 读取与维护自己的站内歌单，按稳定曲目 ID 混放本地和外部录音。来源筛选、查询和视图排序不改动成员关系。普通歌单的标题、封面和成员编辑仍然校验本人身份与修订。站内收藏和歌单操作不写回音乐平台。

实现见[收听历史](../src/instance/freshHistory.js)、[站内歌单](../src/instance/freshLibrary.js)与[登录绑定](../src/instance/freshGoogle.js)。
