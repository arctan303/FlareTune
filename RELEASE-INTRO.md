# FlareTune 1.0.0 首发介绍

FlareTune 是部署在 Cloudflare 上的个人流媒体服务中心。一次部署就有服务端、Web 播放器和管理界面。曲库资料存放在 D1，自己上传的音频和封面存放在私有 R2。

## 把音乐放进同一个曲库

- **从自己的音乐开始。** 管理员可以在 Web 上传少量音频文件，逐项查看结果，并单独重试失败的文件。
- **在一个播放器里听不同来源。** 管理员可按需启用 YouTube Music。成员可以同时搜索本站曲库和已启用的音源，把不同来源的曲目放进同一张歌单。收藏和歌单按账号保存，专辑与歌手也可固定到个人资料库。
- **随音乐看歌词。** Web 播放器支持逐行和逐字同步歌词。歌词工作台可以查词、预览候选并校准时间轴。管理员也可配置 AI 补译。
- **按需连接。** 可配置 Google 登录、Subsonic 客户端和小米音箱。

## 部署自己的实例

准备 Cloudflare Workers、空 D1、私有 R2 和首次认领所用的 `SETUP_SECRET`。按部署指南配置 YouTube Music 的 KV 和取流绑定，打开实例地址并完成管理员认领，再上传第一批歌曲。YouTube Music 由管理员绑定后使用，曲库内容由你自己提供。

[部署与初始化](https://github.com/arctan303/FlareTune/blob/v1.0.0/guide/deployment.md) · [Web 使用指南](https://github.com/arctan303/FlareTune/blob/v1.0.0/guide/using-flaretune.md)
