# FlareTune 文档

[简体中文](README.md) · [English](README.en.md)

欢迎来到 FlareTune 文档。

FlareTune 是一个可以部署在 Cloudflare 上的个人音乐站。你不需要买服务器，也不需要折腾复杂的运维——把自己的音乐上传到私有存储里，或者按需开启 YouTube Music 等外部音源，就能在网页和 Android 客户端上把所有歌曲放进同一个曲库、同一份歌单里流畅收听。

---

## 你想从哪里开始？

### 我想自己搭一个音乐站

1. **[部署与初始化](deployment.md)**：了解 Cloudflare 免费额度、一键部署到自己的账号，以及首次打开网页如何完成初始化。
2. **[上传第一批歌曲](administration.md#上传第一批歌曲)**：在网页后台上传几首本地音频，或者按需开启外部音源，几分钟就能听到声音。
3. **[管理与维护](administration.md)**：给家人朋友开账号、配置 AI 歌词补译、管理曲库，以及[数据备份与恢复](deployment.md#备份与恢复)。

### 我已经拿到了站点地址和账号

1. **[使用指南](using-flaretune.md)**：在浏览器或 Android 客户端登录，跨来源搜歌、做混合歌单、多设备接续播放，以及 Android 离线下载。
2. **[下载 Android 客户端](https://github.com/arctan303/FlareTune-Client/releases)**：支持后台播放、锁屏控制与本站曲库离线收听（客户端项目主页见 [FlareTune Client](https://github.com/arctan303/FlareTune-Client)）。
3. **[歌词工作台](lyric-workbench.md)**：自己给歌挑最准的逐字歌词、微调时间轴，改好后站内所有成员都能直接用。

---

## 文档地图

### 日常使用
- **[使用指南](using-flaretune.md)**：从第一次登录听歌，到跨来源歌单、多设备同步与常见问题。
- **[歌词工作台](lyric-workbench.md)**：搜词、试听对比、换版本、调偏移，以及译文为什么会稍晚几秒出现。

### 管理与集成
- **[管理与维护](administration.md)**：曲库上传与整理、成员账号、外部音源、AI 模型与站点设置。
- **[歌词源配置](lyric-sources.md)**：添加自定义歌词源、用快速测试验证接口，以及支持的返回格式。
- **[Google 登录](google-login.md)**：给站点接入 Google OAuth，让成员免输本站密码一键登录。
- **[Subsonic 第三方客户端](subsonic.md)**：用音流等兼容 Subsonic 的播放器连接 FlareTune。
- **[小米音箱输出](xiaomi-speaker.md)**：把曲库里的 MP3 直接投送到小爱音箱 Play L05B 播放（实验性功能）。

### 原理与开发（适合进阶用户与开源贡献者）
- **[架构与设计原理](architecture.md)**：零服务器怎么靠 Cloudflare 免费额度撑起一个多源音乐站？这里讲透统一音源模型、D1 低读行优化、私有 R2 鉴权与跨端同步设计。
- **[歌词工作台原理](lyric-workbench-principles.md)**：深入拆解歌词是如何绑定到具体录音、如何过滤错版、逐字与逐行怎么降级，以及 AI 补译怎样做到省钱又对齐。
- **[播放、跨端接力与离线原理](playback-and-sync.md)**：了解私有音频 Range 流式播放、ReplayGain 响度均衡、跨设备队列接力、幂等听歌统计与缓存对账。
- **[安全模型与凭据隔离](security-and-privacy.md)**：公开说明零公开桶设计、实时会话撤销、链式 PBKDF2 密码哈希、`SETUP_SECRET` 密钥派生隔离与对外请求护栏。
- **[本地开发](local-development.md)**：在本地跑起前端和模拟 Worker，了解代码结构、数据库基线与验证命令。

---

## 更多项目资料

- [项目首页](../README.md) · [1.0.0 首发介绍](../RELEASE-INTRO.md) · [参与贡献](../CONTRIBUTING.md)
- [服务端 HTTP API](../server/API.md) · [歌词 API](../server/api/lyrics.md)
- 其他语言快速入门：[繁體中文](quickstart.zh-Hant.md) · [日本語](quickstart.ja.md) · [한국어](quickstart.ko.md)
