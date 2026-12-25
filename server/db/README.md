# 数据库目录用途

全新 `v1.1.0` 实例按 `migrations-flaretune/0001_baseline.sql` 生成并执行内置 SQL（`schema_version = 2`）。从 `v1.0.4`（`schema_version = 1`）跨代升级的现有实例，请使用内置升级通道或 FlareTune Manager，勿直接对旧库重复执行新基线。

## 目录结构

- `migrations-flaretune/0001_baseline.sql`：`v1.1.0` 全新实例压平基线（含总歌手 `artist_groups` / `artist_group_members` / `artist_groups_fts`、独立无外键 `lyric_records`、内置 `youtube` / `kugou` 音源扩展、局部外源曲库索引 `idx_tracks_cataloged_external_browse`、`0014` 歌手写真同步触发器；已移除旧版 `csrf_token`、`offline_device_proofs`、`member_play_event_ranges`、`xiaomi` 及废弃触发器）。运行 `node tooling/build/generate-migration-bundle.mjs` 会将其编译至 `server/src/instance/baseline.generated.js`。
- `upgrades/1.0.4-to-1.1.0.sql`：`1.0.4 → 1.1.0` 跨代升级的 SQL 参考说明。由于 SQLite / D1 中 `ALTER TABLE ... DROP COLUMN` 不可重复执行且部分步骤需要按当前表结构探测，**生产升级应通过新版 Worker 内置的幂等升级接口执行**，而非裸跑该参考脚本。

## 从 `v1.0.4` 升级至 `v1.1.0`

`v1.1.0` Worker 检测到 `ft_instance.schema_version < 2` 或存在未迁完的 `1.0.4` 结构（如缺少 `artist_groups` 表或 `account_sessions` 仍有 `csrf_token` 列）时，会自动进入 `upgrade_required` 状态：拦截所有业务与登录请求并返回 `503 UPGRADE_REQUIRED`，仅开放状态检查与受 `SETUP_SECRET` 保护的升级接口。

### 推荐方式：FlareTune Manager 一键升级

使用 **FlareTune Manager `v1.1.0`** 的升级向导：

1. 自动核对目标发布包 `manifest.json`、远端版本与 Cloudflare 绑定；
2. 强制导出本地 FTS5 兼容 D1 `.sql` 备份；
3. 自动将老版 R2 歌手写真无损搬迁至固定路径并更新为 `'current'`；
4. 上传预构建 Worker / Wasm / `dist/` Assets 并保留全部现有绑定；
5. 携带 `SETUP_SECRET` 按序调用 `GET /api/instance/upgrade/status` 与 `POST /api/instance/upgrade/step` 完成 5 步幂等迁移并验活。

### 备用方式：网页升级入口（无 CLI / 无 Manager）

1. 先通过 Wrangler 或 Manager 备份现有 D1 数据库；
2. 部署 `v1.1.0` 服务端；
3. 打开站点首页，系统将自动展示「数据库需要升级」界面，输入 `SETUP_SECRET` 按步执行：
   - `schema_and_groups`：补齐 `kugou` 扩展、清理 `xiaomi` 与废弃表/触发器、重建无外键 `lyric_records`、建立 `artist_groups` 并迁移 `catalog.artistLinks`、重建歌手写真同步触发器与外源分页索引；
   - `backfill_media_refs`：从 `instance_settings` 回填 `accounts.avatar_ref` 与 `member_playlists.cover_ref` 并清理旧 slot/image/draft 键；
   - `clear_unmigrated_legacy_photos`：仅重置尚未搬迁至 `'current'` 的旧版歌手写真字段，使其后续按需自动重抓（已由 Manager 搬迁的 `'current'` 记录原样保留）；
   - `drop_csrf_column`：先查 `PRAGMA table_info(account_sessions)`，仅在列存在时删除 `csrf_token`；
   - `finalize_version`：核对全部结构与关键表行数，原子将 `ft_instance.schema_version` 更新为 `2` 并恢复 `ready`。
