<p align="center">
  <img src="client/public/favicon.svg" alt="FlareTune" width="112" height="112">
</p>

<h1 align="center">FlareTune</h1>

<p align="center">
  <strong>部署一次，把自己的曲库和外部音源汇成你的私人流媒体服务。</strong>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="guide/quickstart.zh-Hant.md">繁體中文</a> · <a href="guide/quickstart.ja.md">日本語</a> · <a href="guide/quickstart.ko.md">한국어</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-F38020" alt="Runs on Cloudflare Workers">
  <a href="https://github.com/arctan303/FlareTune-Client/releases"><img src="https://img.shields.io/badge/client-Android-3DDC84" alt="Android client"></a>
</p>

FlareTune 是运行在 Cloudflare 上的**个人流媒体服务中心**。服务端、账号、曲库和 Web 播放器部署在 Workers 上，元信息存放在 D1，音频和封面存放在私有 R2，不需要一台常开的服务器。你上传的音乐与管理员启用的外部音源会进入同一套曲库：在 Web 或 Android 上登录同一个实例地址，就能搜索、收藏、排歌单和播放。

**[部署自己的实例](#部署自己的实例)** · [获取 Android 客户端](https://github.com/arctan303/FlareTune-Client/releases) · [使用指南](guide/using-flaretune.md) · [更新日志](CHANGELOG.md)

> **1.0.0 是全新安装。** 新版使用新的架构和空库，不提供从旧版本的迁移。已有实例的部署者请准备新的 Worker、D1、私有 R2 和 YouTube KV。 [部署与初始化](guide/deployment.md#首次安装)

## 一切皆源

```mermaid
flowchart LR
  local["本站曲库（私有 R2）"] --> hub
  yt["YouTube Music"] --> hub
  more["后续更多音源"] -.-> hub
  hub["FlareTune 服务中心<br/>统一曲库 · 账号与权限 · 歌词"] --> web["Web 播放器"]
  hub --> android["Android 客户端"]
```

- **统一的资料库**：每个音源的歌曲、歌手和专辑都会整理成同一种格式，各有稳定的 ID。搜索时可以同时查多个来源，某个来源出错也不影响其他来源的结果。
- **跨来源歌单**：本站上传的曲目和外部音源的曲目可以放进同一个歌单，Web 和 Android 都按顺序播放。专辑和歌手可以固定到个人资料库。
- **来源断开也不丢东西**：外部音源暂时不可用时，已经入库的曲目、收藏、歌单顺序和歌词仍会保留，播放时会提示具体原因；来源恢复后原条目可以接着播放。
- **一次绑定，全站可用**：外部音源由管理员在 Web 统一绑定和启停，实例内的成员共享使用，切换无需重新部署。

## 日常听歌

- **两个客户端，一个实例**：Web 播放器和服务端一起部署；[Android 客户端](https://github.com/arctan303/FlareTune-Client)填写实例的 HTTPS 地址后登录，支持后台和锁屏播控以及离线下载。两端各自保留播放队列，收藏和歌单在两端共享。
- **认真做的播放器**：播放队列、循环和随机、桌面与手机全屏布局，以及逐行/逐字同步歌词。支持哪些音频格式取决于播放端，服务端不做转码。
- **歌词工作台**：从播放器打开当前曲目，联网查词、预览候选、自动挑选最合适的版本；可选用 AI 补全译文，也能手动校准时间轴。同一录音的歌词全站共用。
- **每个人有自己的空间**：管理员可以创建多个账号，收藏、个人歌单和收听统计都按账号分开保存。
- **从自己的文件开始**：管理员在 Web 上小批量上传音乐，逐项查看结果，失败的文件可以单独重试。

还有这些可选功能：[Google 登录](guide/google-login.md)、[Subsonic 客户端](guide/subsonic.md)、[小米音箱](guide/xiaomi-speaker.md)、[歌词来源](guide/lyric-sources.md)、五种界面语言、浅色/深色主题。

## 部署自己的实例

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

1. 准备 Cloudflare 账号并开通 R2，在向导中创建或绑定 Worker、空的 D1 数据库和私有 R2 存储桶。
2. 设置一个至少 32 个字符的随机 `SETUP_SECRET`，并妥善保存。
3. 部署完成后打开网址，验证密钥，创建第一个管理员，然后上传音乐，按需启用外部音源。

Cloudflare R2 Standard 每月有 **10 GB-month 免费存储额度**，适合起步做一个小型私人曲库；Workers、D1 和存储操作也各有免费额度，FlareTune 针对 Cloudflare 免费版的用量做了优化。能否一直零费用，取决于账号的总用量、请求量和启用的可选服务，详见[免费额度与费用](guide/deployment.md#免费额度与费用)。

首次初始化在应用内完成，不需要手动运行数据库迁移。完整步骤、手动部署、备份和升级见[部署指南](guide/deployment.md)。全新 Cloudflare 账号的向导以平台当时的实际提示为准。

## 使用边界

- FlareTune 不提供任何音乐资源。本站曲库只用来收听和整理你有权使用的音频。
- YouTube Music 等外部音源属于可选功能，需要管理员自行绑定，使用时请遵守对应平台的服务条款。FlareTune 不保证外部来源一直可用。
- Google 登录、AI 译文以及第三方歌词和图片来源都是可选的外部服务，可能有各自的费用或可用性限制。不配置它们也能正常听歌。

## 文档与贡献

| 入口 | 内容 |
| --- | --- |
| [使用指南](guide/using-flaretune.md) | 播放、歌单、歌词、语言与外观 |
| [管理与维护](guide/administration.md) | 曲库、账号、外部音源与实例配置 |
| [部署与初始化](guide/deployment.md) | 安装、免费额度、密钥、备份与升级 |
| [Android 客户端](https://github.com/arctan303/FlareTune-Client) | 安装包、连接实例与本地构建 |
| [本地开发](guide/local-development.md) | React/Vite/Workers 开发与验证 |
| [全部文档](guide/README.md) | 用户、管理员和客户端文档索引 |
| [参与贡献](CONTRIBUTING.md) | 代码、翻译、设计、测试与问题反馈 |

FlareTune 源自我的个人音乐播放器「乐境」，经过一年多的迭代后，作为独立开源项目继续发展。欢迎通过 [GitHub Issues](https://github.com/arctan303/FlareTune/issues) 反馈可复现的问题，也欢迎参与代码、设计、翻译和文档贡献。

代码与原创文档采用 [MIT](LICENSE) 许可；协议 MD5 实现保留 [Apache-2.0](licenses/legacy-flaretune-Apache-2.0.txt) 许可。第三方歌曲、照片和品牌素材按[各自许可](ASSETS.md)使用，MIT 不覆盖这些内容。
