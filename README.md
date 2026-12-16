<p align="center">
  <img src="guide/images/flaretune-logo-rounded.svg" alt="FlareTune 图标" width="96" height="96">
</p>

<h1 align="center">FlareTune</h1>

<p align="center">
  <strong>把自己的曲库和外部音源放进同一个播放器。</strong><br>
  Stream your music library and external sources in one player.
</p>

<p align="center">
  <strong><a href="#快速部署">部署自己的实例</a></strong> · <a href="guide/using-flaretune.md">使用指南</a> · <a href="https://github.com/arctan303/FlareTune-Client/releases">Android 下载</a> · <a href="RELEASE-INTRO.md">1.0.0 首发介绍</a>
</p>

<p align="center">
  简体中文 · <a href="README.en.md">English</a> · <a href="guide/quickstart.zh-Hant.md">繁體中文</a> · <a href="guide/quickstart.ja.md">日本語</a> · <a href="guide/quickstart.ko.md">한국어</a>
</p>

FlareTune 是运行在 Cloudflare 上的个人音乐服务。服务端和 Web 播放器一起部署，D1 保存曲库资料，私有 R2 存放你上传的音频和封面。

## 多音源，一个曲库

```mermaid
flowchart LR
    files["自己的音乐"] --> library["FlareTune 曲库"]
    sources["外部音源"] --> library
    library --> web["Web 播放器"]
    library --> android["Android 客户端"]
```

- **搜索与整理。** 同时搜索本站曲库和已启用的外部音源，把不同来源的歌曲加入同一张歌单，也可以固定专辑和歌手。音源暂时断开时，已保存的条目和歌词会保留。
- **Web 和 Android。** 同一实例账号同步收藏、混合歌单与收听历史，并在设备间接续最近的播放队列。可在歌单内按来源筛选和搜索歌曲。Android 支持后台播放、锁屏控制、歌词缓存和断网续播。
- **同步歌词。** 支持逐行和逐字显示。歌词工作台可查词、预览候选、校准时间轴，并按需使用 AI 补译。
- **实例管理。** 在 Web 小批量上传音乐并按文件重试，管理成员账号，按需为全站启用外部音源。首发支持 YouTube Music。

可选接入 [Google 登录](guide/google-login.md)和 [Subsonic 客户端](guide/subsonic.md)。Web 支持五种界面语言和浅色、深色主题。

## 快速部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

1. 在 Cloudflare 开通 R2，按[部署指南](guide/deployment.md)准备 Worker、空 D1、私有 R2 与所需的 YouTube Music 资源绑定。
2. 设置至少 32 个字符的随机 `SETUP_SECRET`。打开实例网址，在 Web 初始化数据库并创建第一个管理员。
3. 打开「设置 → 站点管理 → 曲库管理」。点「上传歌曲」添加本地音频，或在「来源配置」中接入外部音源（位于「服务与来源 → 曲库来源」）。

曲库存放你有权使用的音乐。外部服务的条款、可用性和费用因提供方而异。Cloudflare 用量见[免费额度与费用](guide/deployment.md#免费额度与费用)。

## 文档与参与

[管理实例](guide/administration.md) · [配置歌词来源](guide/lyric-sources.md) · [本地开发](guide/local-development.md) · [文档索引](guide/README.md)

FlareTune 源自个人音乐播放器「乐境」，现作为独立开源项目维护。欢迎阅读[贡献指南](CONTRIBUTING.md)，或在 [GitHub Issues](https://github.com/arctan303/FlareTune/issues) 反馈可复现的问题。

原创代码和文档采用 [MIT](LICENSE)。协议 MD5 实现保留 [Apache-2.0](licenses/legacy-flaretune-Apache-2.0.txt)，第三方内容和品牌素材见[素材许可](ASSETS.md)。
