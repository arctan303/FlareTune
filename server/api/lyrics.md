# 统一歌词 API：客户端接入合同

## 1.0.0 原生歌词读写

实例配置 `value.chineseScript` 支持 `original`（默认）、`simplified`、`traditional`。PUT 缺省此字段沿用原值，非法值返回 400。实际变更后更新曲库同步版本。播放读取按当前配置返回中文歌词与译文，工作台编辑保留原文。转换不改变歌词文件版本、ETag、resultRef、原有语种标签和时间轴。客户端更新曲库版本后需重新读取展示数据，不能只凭歌词文件版本判断显示文字是否变化。

`GET /api/tracks/{id}/lyrics` 使用统一曲目 ID 和有效 Cookie。成功响应为 `{ "ok": true, "data": { "version": 2, ... } }`。`status: "ready"` 返回 `lines`、`syncMode`、`etag` 和已有的 `translation`。`status: "not_found"` 返回空行。`status: "not_needed"` 表示纯音乐。当前录音的歌词记录指向缺失或版本不一致的对象时，服务端返回可重试的 `503`。外部录音首次查词可由音源核验并建立共享录音信息，播放和工作台都无需等待曲库入库或个人播放回执。普通读取直接从私有存储取得已保存的歌词，同一录音供实例成员共用。

缺少文件时，若实例允许联网，原生工作台负责有界获取及自动补译。Web 和 Subsonic 在各自宿主入口按普通业务规则鉴权。工作台复用本次授权、设置和模型配置，处理期间不轮询会话、角色、凭据或模型版本。保存核对歌曲、录音版本和歌词 ETag，普通站点会话的有效性在同一次写入中核对。已保存的歌词读取不复查音源连接。

`POST /api/tracks/{id}/lyrics/translate` 接受播放器的 `resultRef` 或工作台的歌词草稿和版本。真正发起模型请求时以空白心跳保持 JSON 响应。读取客户端仍解析完整 JSON，处理开始后的失败用 `{ "ok": false, "code": 409, "error": "LYRIC_RESULT_CHANGED" }` 这类信封表示最终状态，即使响应头已发出 HTTP 200。启动前的失败使用对应 HTTP 状态。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/lyrics/sources?trackId={id}` | 读取该曲目的可用来源，查询参数可省略以列出通用来源 |
| GET | `/api/tracks/{id}/lyrics/workspace` | 读取歌词的工作台状态和当前录音版本 |
| GET | `/api/tracks/{id}/lyrics/candidates` | 按可选的 `source`、`title`、`artist` 搜索候选 |
| POST | `/api/tracks/{id}/lyrics/candidates/inspect` | 读取指定候选的标准歌词、匹配和译文信息 |
| POST | `/api/tracks/{id}/lyrics/candidates/apply` | 选用并发布指定候选，按实例策略补译 |
| POST | `/api/tracks/{id}/lyrics/rescrape` | 重新查词与自动择优，成功时发布并返回新歌词 |
| POST | `/api/tracks/{id}/lyrics/preview` | 预览当前时间轴草稿 |
| PUT | `/api/tracks/{id}/lyrics` | 保存工作台草稿，或对已保存歌词整体调时 |
| GET / PUT | `/api/admin/lyrics/settings` | 管理员读取或修改联网查词、补译、DeepSeek 思考模式、目标语言与中文简繁显示的实例策略 |
| GET / PUT | `/api/admin/lyrics/sources` | 管理员读取或按修订号保存自定义歌词源 |
| POST | `/api/admin/lyrics/sources/test` | 管理员试查草稿来源，返回候选数、阶段、解析结果与耗时 |

请求均使用有效会话。写操作沿用 `Origin`、`X-Requested-With: FlareTune`、`X-CSRF-Token` 与 JSON 正文。客户端可带 `X-FlareTune-Expected-Account` 关联当前会话上下文。来源试查不保存配置或歌词。

歌词设置的 `value.thinkingEnabled` 默认为 `false`。更新设置时可以传布尔值，省略时保留已保存值。它控制 DeepSeek 翻译的思考模式，语种识别使用非思考模式。DeepSeek Chat Completions 的上游以流式接收，本站只在完整译文通过对齐校验后返回结果。

翻译请求按原顺序提交整首原文。模型按翻译提示决定原样保留或留空的行。Worker 检查 JSON、单行字符串、与原词相同的行数和至少一项非空内容。每次请求最多执行一次翻译。结构无效时返回 `INVALID_LYRIC_AI_OUTPUT`，用户可发起新的手动补译或重新挂削。此结果不会覆盖已保存的原词或译文。

候选按来源和来源内标识去重。在 60 条摘要上限内，每个有结果的来源优先保留至多 3 条，余量按匹配补齐。Web 和 Android 先检查各源第 1 条，再检查各源第 2 条，每批至多 4 条，之后可继续检查。结果按评分合并，自动补批不会切换用户正在预览的录音。检查或预览不发布文件。

按曲目检查候选时响应含 `targetLanguage`。检查成功的候选返回 `ranking`，包括 `score`（最高 25）、`version`（0、2、3、10、11 或 12）、`sync`（无时间轴 0、逐行 5、逐字 12）、`translation`（0 或 1）、`eligible`、`versionEvidence` 和 `durationDelta`（秒，未知为 `null`）。总分相同时先比较录音版本分，再比较时长差。明确错版、整曲时长差超过 25 秒、时间轴逐渐偏离或没有可用正文时，`eligible` 为 `false`、`score` 为 `null`，仍可预览已返回的内容。检查失败不返回 `ranking`。列表的 `score` 衡量搜索匹配度，手动改写歌名或歌手时，第三方来源的匹配证据来自提交的搜索条件。

如果提交不同于当前曲目的歌名或歌手，第三方检查结果额外返回 `rankingUsesSearch: true`。此时分数用于参考提交的搜索条件，原音源候选仍按当前曲目评分。

`syncMode`（`word`、`line`、`none`）和 `ranking.score` 分别为候选检查后的同步类型和工作台评分，适用于 Web 和安卓预览。

`translation.language` 是来源实际提供且可以确认的译文语言。有译文但语言未知时省略该字段。`targetTranslationAvailable` 表示该候选已有完整、符合实例目标语言的译文。

保存工作台草稿时，从工作台响应带回 `expectedRevision` 对应的修订号、`recordingVersion` 和 `etag`。首次保存的 `etag` 显式使用 `null`。已有歌词整体调时使用 `{ "deltaMs": 125, "etag": "<当前歌词 ETag>" }`。

清除当前录音的共享歌词时，向 `PUT /api/tracks/{id}/lyrics` 提交 `reset: true` 和上述三个版本字段。成功返回新的修订号和 `status: "not_found"`。后续播放不会为该录音自动查词。主动重新挂削、选用候选或保存草稿可以再次发布歌词。

### 从播放器打开工作台

Web 和安卓都使用当前曲目 ID 打开工作台。默认用当前歌名和歌手，用户可以修改后发起 `GET /api/tracks/{id}/lyrics/candidates?title=...&artist=...`。其他歌词源按照用户输入的搜索词查找，当前曲目仍用于录音匹配和获取对应的原音源歌词。预览时提交候选的 `source`、`providerLyricId`，以及同一次搜索使用的 `searchTitle`、`searchArtist`。搜索和预览不写共享歌词。

从 `GET /api/tracks/{id}/lyrics/workspace` 取得 `revision`、`recordingVersion` 和 `etag`。把 `revision` 以 `expectedRevision` 提交。第一次发布且暂无文件时，按工作台返回值提交版本，`etag` 为 `null`。

点选用时向 `/api/tracks/{id}/lyrics/candidates/apply` 提交上述三个版本字段和候选的 `source`、`providerLyricId`。如果用户改过搜索词，带上与预览一致的 `searchTitle`、`searchArtist`。服务端按这些条件复查选中的候选，再发布到当前曲目。

`rescrape` 正文只带上述三个版本字段。请求会重新调用自动查词和择优，有旧文件时仍会查找。

两个保存接口成功时返回统一歌词读取的 `ready` 数据和新版本。工作台依照实例策略判断译文；需要后台补译时，原词先可播放，返回的 `translation.state` 为 `pending`。补译完成后用统一 GET 读回。重新挂削或选择候选发布其自身时间轴，时间轴校准继续使用原有 `PUT`。

`404 LYRIC_RESCRAPE_NOT_FOUND` 表示自动查找未取得可用歌词，`404 LYRIC_CANDIDATE_NOT_FOUND` 表示选中的候选已不可用。来源暂时失败为 `503 LYRIC_SOURCE_UNAVAILABLE`。联网查词被关闭为 `409 LYRIC_ONLINE_DISABLED`。并发保存或更换录音导致版本不匹配时返回 `409 LYRIC_RESULT_CHANGED`，客户端应重读工作台再请求。查词或保存失败时当前文件继续可用。

缺歌曲语种标签时，AI 从整首歌不同位置的短样本判断主要演唱语言。翻译模型收到按顺序排列的完整原文文本。模型响应与原文一行对一行，工作台负责保留行和逐字时间。可跳过的介绍、署名及纯哼唱保存为空字符串，在原行下没有译文。API 继续返回逐行对齐的 `translation.lines` 数组。
