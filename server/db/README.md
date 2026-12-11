# 数据库目录用途

FlareTune 1.0.0 的实例库迁移按 `migrations-flaretune/` 文件编号执行。

- `0001_baseline.sql` 建立新实例结构。初始化使用按编号从同一目录生成的 Worker SQL。
- `0002_browse_read_indexes.sql` 新增曲库语种和入库时间索引。
- `0003_sync_revisions.sql` 为现有 1.0.0 实例增加曲库和个人资料库修订跟踪，保留现有记录。
- `0004_track_loudness.sql` 为曲目增加可空的 ReplayGain 增益和峰值列，回填已有测量值，并让曲库修订跟踪这两个字段的更改。
- `0005_playback_checkpoint.sql` 增加每个账号的最近播放队列检查点，供已登录的同一账号跨端接续。

已有实例先核对结构和迁移记录，备份后仅执行缺少的增量。先启用包含 `RETURNING` 写入确认的兼容 Worker，再启用 `0003` 的触发器。D1 的 `meta.changes` 会包含触发器写入，旧 Worker 直接回退可能将已成功的曲目、歌单和音源写入误报为冲突。回退先选择已验证的兼容版本，恢复旧 Worker 时先按该次部署的复核方案处理触发器。
