# 部署与初始化

[简体中文](deployment.md) · [English](deployment.en.md)

> **首次安装使用空 D1。** 为实例准备 Worker、空 D1、私有 R2 和 YouTube KV，部署后在 Web 中完成初始化。

## 免费额度与费用

FlareTune 的核心只需 Workers、D1 和私有 R2，无需 VPS，并针对 Cloudflare Free 免费额度做了优化。以下为 Cloudflare 公开免费额度参考（按账号汇总，同账号其他应用也会占用）：

| 服务 | 免费范围与边界 |
| --- | --- |
| [R2 Standard](https://developers.cloudflare.com/r2/pricing/) | 每月 10 GB-month、100 万 Class A、1000 万 Class B 操作；直接 R2 出网不收流量费。存储按月内每天峰值的平均计算，封面和歌词也占空间；超额收费，Infrequent Access 不适用这些免费额度 |
| [Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) | 动态请求每天 10 万次、每次 10 ms CPU 限制；大批上传等任务仍可能触及限制 |
| [D1 Free](https://developers.cloudflare.com/d1/platform/pricing/) | 每天读取 500 万行、写入 10 万行，账号合计 5 GB 存储；单库另有限制 |
| [Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) | 静态资源请求免费；私有音频需要鉴权并经过 Worker，不能算作免费静态请求 |

“免费起步”取决于你的实际用量。开通 R2 需完成 Cloudflare 订阅与结算流程，账号可能需要绑定支付方式；免费额度不是消费上限，请自行关注用量并设置告警。AI 模型、自定义域名及其他外部服务可能单独产生费用。

## 部署方式

仓库根目录的 `wrangler.toml` 声明了 Worker、静态资源、D1、私有 R2，以及内置 YouTube Music 所需的 `YTM_KV` 和同 Worker 的 `YTM_MEDIA_RUNTIME`（首次部署 `ytm-media-v1` 迁移时由 Cloudflare 创建 SQLite Durable Object）。使用自定义 Wrangler 配置时请保留这些绑定和迁移。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

根 `wrangler.toml` 的默认资源名及空 ID 供部署者在自己的账号中配置。新实例使用空 D1，首次初始化由应用内自动建立数据库结构，无需手工运行 `wrangler d1 migrations apply`。如需本地命令行部署，可在核对账号和资源归属后运行 `npm run deploy`。参考：[Cloudflare 资源配置](https://developers.cloudflare.com/workers/wrangler/configuration/)。

## 首次安装

1. 从公开仓库发起 Cloudflare 部署，在自己的账号中创建并绑定 Worker、空 D1、私有 R2、YouTube KV 与静态资源。部署时填写至少 32 个字符的高熵 `SETUP_SECRET`（参考 `.dev.vars.example`）。
2. 部署完成后打开实例网址，进入初始化向导。先验证 `SETUP_SECRET`（此步不写入 D1，验证凭证仅保留在当前页面内存，10 分钟后失效）。
3. 创建首个管理员用户名和至少 8 个字符的密码。提交后应用会在 D1 事务中建立 1.0.0 空库结构并创建初始管理员；完成后即可登录，上传音乐或按需在「设置 → 功能设置 → 外部音源」启用外部音源。

`SETUP_SECRET` 不是日常登录密码。它同时作为派生加密根材料，用于加密 AI 模型密钥、可选 Google Client Secret、用户开启的 Subsonic 密码副本及小米音箱授权。轮换 `SETUP_SECRET` 后需重新录入相关密钥并重新开启 Subsonic / 绑定小米账号；该密钥不能用来重置管理员账号。Google 登录配置见[接入指南](google-login.md)。

## 备份与恢复

1. 记录当前代码版本、资源绑定及 `SETUP_SECRET`，暂停上传与写入，在同一时间窗口备份数据库与媒体。
2. 按 [D1 导入/导出](https://developers.cloudflare.com/d1/best-practices/import-export-data/)导出完整 SQL，例如 `npx wrangler d1 export YOUR_DATABASE --remote --output=backup.sql`。备份文件包含账号与配置，切勿放入公开仓库。
3. 通过 [R2 S3 兼容接口](https://developers.cloudflare.com/r2/api/s3/api/)复制桶内全部对象，保留原对象键、内容和类型（包括音频、歌词、封面与 `users/` 私人图片）。仅有 D1 备份无法恢复音频文件。
4. 先在独立的空 D1 与私有 R2 上演练恢复：导入 SQL、还原 R2 对象，用同一代码版本和原 `SETUP_SECRET` 部署到新绑定。恢复已有数据库后直接登录，不要重新走首次初始化；核对收藏、歌单、播放、歌词和私人图片后再切换流量。

本项目不提供一键整库备份或跨 D1/R2 原子快照，请结合自身需要定期演练。
