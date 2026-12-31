# FlareTune 快速開始

[繁體中文](quickstart.zh-Hant.md) · [English](../README.en.md) · [简体中文](../README.md)

FlareTune 是運行在 Cloudflare 上的**個人串流媒體服務中心**。Workers 提供服務端與網頁播放器、D1 保存中繼資料、私人 R2 儲存音訊與封面，不需維護 VPS。你可以把自行上傳的音樂與管理員啟用的外部音源（例如 YouTube Music）整合到同一套曲庫，透過網頁或 [Windows / Android 用戶端](https://github.com/arctan303/FlareTune-Client/releases)登入同一個實例網址即可收聽。

1. 準備 Cloudflare 帳號並開通 R2，點擊 [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune) 建立或綁定獨立資源。
2. 設定並妥善保存至少 32 字元的隨機 `SETUP_SECRET`。
3. 開啟部署網址，驗證密鑰、建立首個管理員帳號並登入。
4. 在網頁開啟「設定 → 站點管理 → 曲庫管理」，選擇「上傳歌曲」加入有權使用的音訊檔案；外部音源在「服務與來源 → 曲庫來源」中設定。

R2 Standard 每月提供 10 GB-month 免費額度；帳號總用量、請求及選用服務仍可能產生費用，請先閱讀[費用與部署說明](https://flaretune.arcinks.com/docs/deployment/)。首次安裝使用空的 D1 資料庫。介面語言可在「設定 → 播放與外觀」選擇「繁體中文」或跟隨瀏覽器。

完整指南：[使用](https://flaretune.arcinks.com/docs/using-flaretune/) · [部署](https://flaretune.arcinks.com/docs/deployment/) · [管理](https://flaretune.arcinks.com/docs/administration/) · [第三方用戶端](https://flaretune.arcinks.com/docs/subsonic/)。其他指南目前提供簡體中文與英文。
