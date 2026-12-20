# 参与贡献

[简体中文](CONTRIBUTING.md) · [English](CONTRIBUTING.en.md)

感谢帮助完善 FlareTune。欢迎一起推进 1.0.0 统一多源架构、Web 与 Android 双端体验、歌词工作台、第三方播放器兼容和五语界面校对。

## 适合参与的方向

- 在自己的隔离实例中验证新空库部署、网页小批量上传、外部音源搜索/播放与断源恢复，反馈可复现的问题。
- 在不同浏览器与设备上测试播放器、歌词工作台、跨来源歌单和无障碍体验。
- 研究 [Subsonic／OpenSubsonic API](https://opensubsonic.netlify.app/docs/) 的基础接口，并用音流等客户端做互通测试；FlareTune 已提供该兼容接口，支持范围见[第三方客户端指南](https://flaretune.arcinks.com/docs/subsonic/)。
- 校对五种语言的界面及公开文档，整理术语、翻译和遗漏；歌曲语言分类与界面国际化是两项不同工作。
- 改进服务端性能（Cloudflare Workers/D1/R2 免费额度优化）、歌词匹配算法与中英文使用文档。

参与代码开发可阅读[本地开发指南](https://flaretune.arcinks.com/docs/local-development/)（Windows PowerShell 使用 `npm.cmd`）；验证新功能时建议先使用自己的隔离实例与少量可重建的样本。

客户端接入与宿主后端开发请阅读[宿主 HTTP 接口文档](server/API.md)。Android 原生客户端源码位于 [FlareTune-Client](https://github.com/arctan303/FlareTune-Client)。

## 提交问题和修改

日常小改直接在 `dev` 完成；`main` 禁止直接开发提交，仅接收通过验收的合并。特殊任务支线完成并入 `dev`、验证且无遗漏后删除，不长期保留已用完的分支或工作树。

反馈时请说明操作系统、Node.js 版本、浏览器、操作步骤、预期结果与实际结果。只提交复现所需的脱敏日志；不要公开账号密码、会话 Cookie、Cloudflare/R2 密钥、个人音乐文件或他人数据。

`main` 保留已验收、面向使用者部署的版本；`dev` 汇集日常开发和开发 Worker 验证中的改动。功能分支从 `dev` 创建，经测试和 Pull Request 合入 `dev`；准备新版本时，再把通过验收的 `dev` 变更经 Pull Request 合入 `main`。提交前运行与你修改相关的测试与构建。

Git 分支不会自动创建或绑定 Cloudflare D1/R2。开发 Worker 必须使用独立的开发资源与私有 Wrangler 配置；不要把个人资源 ID、初始化密钥或生产绑定提交到仓库。详见[本地开发指南](https://flaretune.arcinks.com/docs/local-development/)。开发计划和验收记录保留在维护者的内部工作仓库，不属于公开用户文档。

根目录 `/docs/` 是被 Git 忽略的内部工作资料。请勿强制添加该目录，也不要移除 `.gitignore` 中的排除规则；公开用户文档统一在 [FlareTune-WebSite](https://github.com/arctan303/FlareTune-WebSite) 维护。

## 界面翻译

界面支持简体中文、English、繁體中文、日本語和 한국어。英文回退目录位于 `client/src/i18n/en.js`，其余语言位于 `client/src/i18n/locales/`。新增文案时同步所有目录，保留 `{p0}` 等插值占位符；有复数形式的语言使用 `one` / `other`。运行 `npm run verify:i18n`，并检查窄屏、加载失败重试与实际上下文。欢迎母语使用者校对。

## 版本与验证

面向 `main` 的 Pull Request 运行只读验证，已发布版本见 [Releases](https://github.com/arctan303/FlareTune/releases)。维护者内部发布操作不属于贡献者指南。
