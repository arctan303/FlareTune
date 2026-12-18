# 部署与初始化

[简体中文](deployment.md) · [English](deployment.en.md)

FlareTune 完整运行在 Cloudflare 上，不需要购买 VPS，也不用自己维护数据库服务器。如果你已经有一个 Cloudflare 账号，通常十几分钟就能搭好自己的音乐站。

> **开始前只需要准备两样东西：**
> 1. 一个已开通 **R2** 的 Cloudflare 账号（开通 R2 时 Cloudflare 会要求绑定支付方式，但在免费额度内不会扣费）。
> 2. 一串至少 32 位的随机字符，作为你的 `SETUP_SECRET`（初始化与加密密钥，下面会说明怎么用）。

---

## 免费额度与费用

FlareTune 针对 Cloudflare 的免费套餐做了大量查询和缓存优化，个人或三五好友日常听歌，基本都能落在免费额度里。

以下是 Cloudflare 公开的免费额度参考（注意：额度是按**整个 Cloudflare 账号**汇总计算的，同账号下的其他项目也会共用）：

| Cloudflare 服务 | 在 FlareTune 里的作用 | 免费额度参考 | 实用提醒 |
| --- | --- | --- | --- |
| **[R2 Standard](https://developers.cloudflare.com/r2/pricing/)** | 存放你上传的音频、封面、歌词和头像 | 每月 10 GB 存储、100 万次写入（Class A）、1,000 万次读取（Class B），**免流量费** | 封面和歌词也会占少量空间；Infrequent Access 存储类不享受这些免费额度 |
| **[Workers Free](https://developers.cloudflare.com/workers/platform/pricing/)** | 负责网站后端逻辑与音频鉴权 | 每天 10 万次动态请求，单次 10 ms CPU | 日常听歌很充裕；如果一次性大批量上传曲库，建议分批进行 |
| **[D1 Free](https://developers.cloudflare.com/d1/platform/pricing/)** | 存放账号、曲库索引、歌单和配置 | 每天读 500 万行、写 10 万行，总容量 5 GB | FlareTune 专门做过低读行优化，正常浏览消耗极低 |
| **[Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)** | 托管网页前端代码与图标 | 免费不限请求 | 私有音频文件需要验证身份并经过 Worker，计入 Workers 请求 |

> **关于费用提醒**
> Cloudflare 的免费额度不是“封顶保护”，超出后会按量计费。建议在 Cloudflare 控制台开启用量告警，心里更有底。如果你另外接入了 AI 歌词翻译模型或购买了自定义域名，那部分费用由对应服务商单独结算。

---

## 一键部署到 Cloudflare

最省心的方式是直接点击下方按钮，把 FlareTune 部署到你自己的 Cloudflare 账号里：

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune)

点击后，Cloudflare 会按仓库里的 `wrangler.toml` 自动为你创建并绑定所有需要的资源，你不需要手动改代码，也不需要提前建数据库表：

- **Worker 与静态前端**：托管网页和 API。
- **空 D1 数据库**：首次打开网页时，初始化向导会自动建表。
- **私有 R2 存储桶**：存放你的音乐和图片（**请保持私有，不要开启公开访问**）。
- **KV（`YTM_KV`）与 Durable Object（`YTM_MEDIA_RUNTIME`）**：供内置 YouTube Music 音源按需使用。如果你暂时不打算开外部音源，保留默认绑定即可，不会额外产生干扰。

### 填写 `SETUP_SECRET`

部署过程中，Cloudflare 会让你填写环境变量 `SETUP_SECRET`。请用密码管理器或终端生成一串**至少 32 位的高强度随机字符串**（例如 `openssl rand -hex 32`），不要用自己的常用密码，也千万**不要丢失**它。

> **为什么 `SETUP_SECRET` 这么重要？**
> 它不是你的日常登录密码，而是站点的“总保险箱钥匙”：
> 1. **首次认领站点**：防止别人在你刚部署完还没初始化时抢先注册管理员。
> 2. **加密敏感配置**：后台填写的 AI 模型 API Key、Google 登录密钥和 Subsonic 密码副本，都是靠它加密后存进数据库的。
>
> 如果日后更换了 `SETUP_SECRET`，之前加密保存的这些外部密钥和授权需要重新录入或重新绑定。另外，它**不能**用来找回忘记的管理员密码。

### 如果你更习惯命令行部署

你也可以把仓库克隆到本地，在确认 `wrangler.toml` 绑定的是自己账号的资源后，直接运行 `npm run deploy`。具体配置项可参考 [Cloudflare Wrangler 文档](https://developers.cloudflare.com/workers/wrangler/configuration/)。

> 请确保给新实例绑定的是**全新的空 D1 数据库**，无需手动执行任何 `wrangler d1 migrations apply` 命令。

---

## 首次打开与初始化

部署完成后，在浏览器里打开你的站点地址（可以是 `*.workers.dev`，也可以绑定你自己的域名），页面会自动进入初始化向导：

1. **验证 `SETUP_SECRET`**
   填入你刚才部署时设置的 `SETUP_SECRET`。这一步只在当前浏览器页面里临时验证（10 分钟内有效），验证通过后才会进入下一步。
2. **创建第一位管理员**
   输入你想使用的管理员用户名和密码（至少 8 位）。点击提交后，FlareTune 会在单个 D1 事务里建好当前全部数据表，并创建你的管理员账号。
3. **开始听歌！**
   初始化完成后直接登录即可。接下来你可以：
   - 打开「设置 → 站点管理 → 曲库管理」。在「全部」或「本地」选择「上传歌曲」，[上传第一批本地音乐](administration.md#上传第一批歌曲)。
   - 要使用 YouTube Music，点「曲库管理」右上角的「来源配置」，或打开「设置 → 站点管理 → 服务与来源 → 曲库来源」。
   - 如需使用 Google 登录，由管理员为实例设置[自建登录](google-login.md)，各成员再绑定已有账号。

---

## 备份与恢复

FlareTune 的数据分布在两个地方，缺一不可：
- **D1 数据库**：存着账号、歌单、收藏、播放记录、曲库索引和站点设置。
- **私有 R2 存储桶**：存着音频文件、封面、歌词文件，以及用户的头像和歌单封面（位于 `users/` 目录下）。

只备份 D1 找不回歌曲文件，只备份 R2 会丢失歌单和账号。建议定期把两边一起备一份：

### 怎么备份

1. **记下基础信息**：记录当前部署的版本号、绑定的资源名，以及你的 `SETUP_SECRET`。备份前先暂停上传歌曲，避免两边数据对不上。
2. **导出 D1 数据库**：使用 Wrangler 导出完整 SQL（参考 [Cloudflare D1 导出指南](https://developers.cloudflare.com/d1/best-practices/import-export-data/)）：
   ```bash
   npx wrangler d1 export YOUR_DATABASE --remote --output=backup.sql
   ```
   > `backup.sql` 里包含账号信息和站点配置，请妥善保存在私密位置，**切勿提交到公开仓库**。
3. **同步 R2 桶里的全部文件**：通过 [R2 的 S3 兼容接口](https://developers.cloudflare.com/r2/api/s3/api/)（比如用 `rclone` 或 AWS CLI）把桶内所有对象完整复制出来，保持原有的路径、文件名和文件类型不变。

### 怎么恢复

建议先在一套全新的空 D1 和空 R2 上演练一遍，确认无误再切换域名：

1. 把 `backup.sql` 导入新的空 D1，再把备份好的 R2 文件按原路径传回新的私有 R2 桶。
2. 用相同的代码版本和**原来的 `SETUP_SECRET`** 部署到这套新资源（换了 `SETUP_SECRET` 会导致原本加密的外部密钥无法解密）。
3. 打开站点直接用原账号登录——**不要**再去走首次初始化流程。登录后抽查一下歌单、收藏、播放、歌词和头像是否都正常，确认没问题就可以正式切换流量了。
