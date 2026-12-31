<p align="center">
  <img src="guide/images/flaretune-logo-rounded.svg" alt="FlareTune" width="88" height="88">
</p>

<h1 align="center">FlareTune</h1>

<p align="center">
  <strong>音乐，回到你手里。</strong><br>
  把自己的曲库与外部音源，变成一座私人流媒体音乐站——Web、Windows 与 Android 原生体验，一键部署于 Cloudflare 边缘网络。
</p>

<p align="center">
  <a href="https://flaretune.arcinks.com/"><strong>访问官网</strong></a> ·
  <a href="#快速部署">快速部署</a> ·
  <a href="https://flaretune.arcinks.com/docs/">在线文档</a> ·
  <a href="https://github.com/arctan303/FlareTune-Client">官方客户端</a>
</p>

<p align="center">
  <a href="https://github.com/arctan303/FlareTune/releases"><img src="https://img.shields.io/github/v/release/arctan303/FlareTune?style=flat-square&color=111113" alt="Latest Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-111113?style=flat-square" alt="MIT License"></a>
  <a href="https://flaretune.arcinks.com/"><img src="https://img.shields.io/badge/runtime-Cloudflare%20Workers-f38020?style=flat-square" alt="Cloudflare Workers"></a>
  <a href="https://github.com/arctan303/FlareTune-Client/releases"><img src="https://img.shields.io/badge/Windows-10%2F11-0078d4?style=flat-square" alt="Windows Desktop Client"></a>
  <a href="https://github.com/arctan303/FlareTune-Client/releases"><img src="https://img.shields.io/badge/Android-6.0%2B-3ddc84?style=flat-square" alt="Android Client"></a>
</p>

<p align="center">
  简体中文 · <a href="README.en.md">English</a> · <a href="guide/quickstart.zh-Hant.md">繁體中文</a> · <a href="guide/quickstart.ja.md">日本語</a> · <a href="guide/quickstart.ko.md">한국어</a>
</p>

<br>

<p align="center">
  <a href="https://flaretune.arcinks.com/">
    <img src="guide/images/readme-web-player-zh.jpg" alt="FlareTune 全屏播放与逐字歌词" width="880">
  </a>
</p>

<p align="center">
  <a href="https://flaretune.arcinks.com/">
    <img src="guide/images/readme-web-home-zh.jpg" alt="FlareTune 曲库主页" width="880">
  </a>
</p>

<p align="center">
  <sub>更多网页、桌面、平板与手机跨屏交互预览，请访问 <a href="https://flaretune.arcinks.com/">flaretune.arcinks.com</a></sub>
</p>

---

## 为什么是 FlareTune

- **多源曲库，合而为一。** 同时搜索私有 R2 曲库与管理员按需开启的第三方音源（首发内置 YouTube Music），混排进同一张歌单，并支持跨源歌手合并与写真补全。
- **跨屏原生与续听接力。** Web 专注曲库管理与轻量听歌，官方 [Windows 与 Android 客户端](https://github.com/arctan303/FlareTune-Client) 专注深度听歌、原生音频/后台播控与桌面悬浮歌词。同一账号在多端同步收藏、歌单、历史与播放队列——桌前暂停，出门续听。
- **逐字歌词与歌词工作台。** 原生流体封面氛围与逐行/逐字同步。内置歌词工作台可检索多源候选、校准时间轴，并按需接入你自己的 AI 模型补全双语翻译。
- **边缘无服务器架构。** Workers 承载服务端与 Web 播放器，D1 管理曲库索引，私有 R2 存放音频与封面，针对 Cloudflare 免费额度深度优化读取路径，无需维护 VPS 或容器。
- **数据主权与开放生态。** 全部数据存于你自己的 Cloudflare 账号。支持多成员隔离、可选自建 [Google 登录](https://flaretune.arcinks.com/docs/google-login/) 与 [Subsonic 第三方客户端](https://flaretune.arcinks.com/docs/subsonic/)，提供五种界面语言与明暗主题。

| 维度 | 传统自建音乐服务器 | FlareTune |
| --- | --- | --- |
| **运行与运维** | 租用 VPS，维护 Docker、证书与反向代理 | Cloudflare Workers 边缘运行，一键部署零运维 |
| **存储与流量** | 受限于主机带宽与磁盘扩容 | 私有 R2 存储，免费额度含 10 GB 且免流出流量费 |
| **曲库范围** | 通常仅限本地已下载音频 | 自有 R2 曲库与第三方音源统一搜索、混合歌单 |

## 快速部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

点击上方按钮后，Cloudflare 会按仓库配置自动为你创建并绑定 Worker、空 D1 数据库与私有 R2 存储桶：

1. **开启 R2 并一键部署**：确保 Cloudflare 账号已开通 R2，部署时设置一串至少 32 位的随机 `SETUP_SECRET`。
2. **初始化管理员**：打开生成的站点地址（支持直接使用 `*.workers.dev` 或绑定自定义域名），验证密钥并创建第一位管理员。
3. **开始听歌**：在「设置 → 站点管理 → 曲库管理」上传自有音乐，或在「服务与来源 → 曲库来源」按需启用外部音源，并使用 [Windows / Android 客户端](https://github.com/arctan303/FlareTune-Client/releases) 连接。

> 详细步骤与用量参考见 [部署指南](https://flaretune.arcinks.com/docs/deployment/) 与 [免费额度与费用](https://flaretune.arcinks.com/docs/deployment/#免费额度与费用)。

## 生态与文档

- **官网与在线文档**：[flaretune.arcinks.com](https://flaretune.arcinks.com/) · [文档总览](https://flaretune.arcinks.com/docs/) · [使用指南](https://flaretune.arcinks.com/docs/using-flaretune/) · [实例管理](https://flaretune.arcinks.com/docs/administration/) · [歌词来源](https://flaretune.arcinks.com/docs/lyric-sources/) · [本地开发](https://flaretune.arcinks.com/docs/local-development/)
- **官方客户端**：[FlareTune-Client（Android / Windows 已发布）](https://github.com/arctan303/FlareTune-Client) · iOS 欢迎社区参与
- **本地管理工具**：[FlareTune-Manager（Windows / macOS / Linux）](https://github.com/arctan303/FlareTune-Manager) · 批量入库、本机响度与 AI 批处理、D1 备份与存储巡检（[使用文档](https://flaretune.arcinks.com/docs/manager/)）
- **参与贡献**：欢迎阅读 [贡献指南](CONTRIBUTING.md) 或通过 [Issues](https://github.com/arctan303/FlareTune/issues) 反馈问题；各端提供简体中文、English、繁體中文、日本語、한국어界面，欢迎母语者提交翻译润色 PR。

## 许可协议

原创代码和文档采用 [MIT](LICENSE) 协议。协议 MD5 实现保留 [Apache-2.0](licenses/legacy-flaretune-Apache-2.0.txt)，第三方内容与品牌素材见 [ASSETS.md](ASSETS.md)。
