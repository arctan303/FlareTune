# 本地开发

[简体中文](local-development.md) · [English](local-development.en.md)

欢迎参与 FlareTune 开发！本地开发完全基于 Wrangler 的模拟环境运行（自动模拟 D1、R2 和 KV），**不需要**连接云端 Cloudflare 账号，也不会影响任何线上数据。

> Windows PowerShell 用户如遇到脚本执行策略限制，将下文的 `npm` 替换为 `npm.cmd` 即可。

---

## 一、环境准备与启动

### 前置条件
- **Node.js 22.18+**（22.x）或 **24.11+**，以及配套的 `npm`。

### 1. 安装依赖并准备本地密钥

在仓库根目录执行：

```bash
npm ci
cp .dev.vars.example server/.dev.vars
```

打开 `server/.dev.vars`，为 `SETUP_SECRET` 填入一串你自己生成的随机字符串（至少 32 位）。该文件已被 `.gitignore` 忽略，请勿提交到仓库。

> 本地 D1 保持空库即可，**不需要**提前执行任何 Wrangler 数据库迁移命令。

### 2. 启动本地 Worker 与前端

打开两个终端窗口，分别启动后端 Worker 和前端开发服务器：

```bash
# 终端 1：启动本地模拟 Worker（默认 http://127.0.0.1:8789）
npm run dev:worker
```

```bash
# 终端 2：启动前端 Vite 服务（默认 http://127.0.0.1:3000）
npm run dev
```

打开浏览器访问 `http://127.0.0.1:3000`，会看到首次初始化向导：
1. 输入你在 `server/.dev.vars` 里填的 `SETUP_SECRET`；
2. 设置本地管理员用户名和密码；
3. 提交后应用会自动在本地模拟 D1 里建立完整表结构，随后即可正常登录开发。

### 3. 常用开发环境变量

前端默认把 `/api`、`/auth`、`/media` 和 `/rest` 代理到本地的 `http://127.0.0.1:8789`。如果你想改端口，或者只开发前端、连到你自己部署的云端开发 Worker，可以通过环境变量覆盖：

- `FLARETUNE_DEV_CLIENT_PORT`：修改前端开发端口（默认 `3000`，端口被占用时会报错而非静默换端口）。
- `FLARETUNE_DEV_WORKER_ORIGIN`：将前端请求代理到你自己管理的其他开发 Worker 地址。

---

## 二、代码目录导览

如果你刚接触仓库，可以先看看 [架构与设计原理](architecture.md)，再对照下表快速定位代码：

| 目录或文件 | 负责什么 |
| --- | --- |
| `client/src/instance/`、`client/src/app.jsx` | 实例初始化门禁、登录态与应用主框架 |
| `client/src/components/`、`hooks/`、`store/`、`services/` | 页面组件、播放器状态管理与 API 封装 |
| `client/src/i18n/`、`client/src/styles/` | 五语界面词典与浅色/深色主题样式 |
| `server/src/flaretune.js` | Worker 统一入口：分发 `/rest`（Subsonic）、`/media`（媒体）、`/api` 与 `/auth`（业务）及静态资源 |
| `server/src/instance/`、`auth/`、`routes/` | 实例初始化、账号会话鉴权与各业务路由 |
| `server/src/sources/` | 统一 `SourceProvider` 实现（本地 R2 源、内置 YouTube Music 源等） |
| `server/src/services/`、`subsonic/` | 歌词工作台、AI 网关、媒体鉴权与 Subsonic 协议层 |
| `server/db/migrations-flaretune/` | 按编号排列的数据库迁移 SQL；新实例结构由它们生成（详见 [数据库说明](../server/db/README.md)） |
| `tooling/` | 本地预览、产物校验、i18n 检查与发布辅助脚本 |

本地 `dev:worker` 的模拟 D1/R2 数据保存在 `worker/.wrangler/state`；如果想彻底重置本地数据，删掉该目录再重启 `dev:worker` 即可回到全新空库状态。

---

## 三、修改数据库结构时要注意什么？

新实例的首次初始化统一读取由 `server/db/migrations-flaretune/` 生成的 `server/src/instance/baseline.generated.js`。如果你改动了表结构，需要同步更新：
1. `server/db/migrations-flaretune/` 下对应编号的迁移 SQL；
2. 重新生成的基线模块与空库初始化测试。

已有实例按[数据库说明](../server/db/README.md)核对结构和迁移记录，再补齐缺少的增量。

`db:migrations:list:local` 和 `db:migrations:apply:local` 仅作低层调试使用，不会替代应用自身的初始化与版本控制流程。

---

## 四、测试与构建验证

提交代码或发 PR 前，可以按改动范围运行对应的检查命令：

```bash
# 运行发布核心测试集（Web、原生 Worker、工具脚本等）
npm run test:release

# 运行仓库全部 Node 测试
npm test

# 构建前端并校验 Worker 静态资源
npm run build

# 校验五语词典完整性与公开文档相对链接
npm run verify:i18n

# 校验构建产物的 CSS
npm run verify:dist-css

# Worker 干跑打包检查（不触发线上部署）
npm run verify:worker

# 构建并在隔离环境中跑一遍本地 Worker HTTP 冒烟测试
npm run verify:worker:preview
```

### 常用小技巧
- **只跑单个测试文件**：`node --experimental-sqlite --test <测试文件路径>`（若测试间共享状态，可加上 `--test-concurrency=1`）。
- **整站本地产物预览**：运行 `npm run preview:worker` 会在独立状态目录 `server/.wrangler/state-preview` 启动一套带示例数据的整站预览（默认 `http://127.0.0.1:8790`），不碰你的 `dev:worker` 数据。
- **修改界面文案或文档后**：务必跑一次 `npm run verify:i18n`，确认没有漏翻或失效链接。

---

## 五、分支协作约定

- 日常开发与 PR 面向 `dev` 分支，验证稳定后再合入 `main`。
- 不要把你自己的 Cloudflare 资源 ID、`SETUP_SECRET` 或私有 `wrangler.toml` 绑定提交到仓库；在 Cloudflare 上使用分支 Preview 时，也请在自己的账号里单独配置预览用的 D1/R2 绑定（参考 [Cloudflare Previews 配置](https://developers.cloudflare.com/workers/previews/configuration/)）。

更多贡献规范请见 [参与贡献](../CONTRIBUTING.md)。
