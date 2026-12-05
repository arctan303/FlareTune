# FlareTune 文档

[简体中文](README.md) · [English](README.en.md)

FlareTune 是自建的个人音乐服务。管理员部署一个实例，成员通过 Web 或 Android 访问该实例的曲库和功能。

## 快速开始

- **我想搭建自己的音乐站**。从[部署与初始化](deployment.md)开始，了解 Cloudflare 免费额度、资源绑定、首次创建管理员和备份恢复。部署完成后，按[曲库上传与删除](administration.md#曲库上传与删除)加入第一批歌曲。
- **我已有实例地址**。从[第一次登录和播放](using-flaretune.md#第一次登录和播放)开始，也可以[下载 Android 客户端](https://github.com/arctan303/FlareTune-Client/releases)。客户端介绍见 [FlareTune Client](https://github.com/arctan303/FlareTune-Client)。

## 使用指南

- [使用 FlareTune](using-flaretune.md)涵盖多源搜索、跨来源歌单、播放器、个人资料库和设置。
- [使用歌词工作台](lyric-workbench.md)介绍搜索与预览候选、更换歌词、调校时间轴和清除歌词。

## 管理与维护

- [管理与维护](administration.md)涵盖曲库上传、成员账号、外部音源与系统设置。[备份与恢复](deployment.md#备份与恢复)说明要保存和恢复哪些数据。
- [歌词源配置](lyric-sources.md)涵盖自定义来源、快速测试、接口格式与限流处理。
- [Google 登录](google-login.md)、[Subsonic 客户端](subsonic.md)和[小爱音箱](xiaomi-speaker.md)有各自的配置指南。

## 工作原理

- [歌词工作台如何选择歌词](lyric-workbench-principles.md)解释录音匹配、逐行和逐字时间轴、译文以及实例内共享。

## 开发与项目资料

- [项目概览](../README.md)与 [1.0.0 首发介绍](../RELEASE-INTRO.md)
- [本地开发](local-development.md)与[参与贡献](../CONTRIBUTING.md)
- [服务端 HTTP API](../server/API.md)与[歌词 API](../server/api/lyrics.md)

其他语言快速入门见 [繁體中文](quickstart.zh-Hant.md)、[日本語](quickstart.ja.md)和[한국어](quickstart.ko.md)。
