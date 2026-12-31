# FlareTune クイックスタート

[日本語](quickstart.ja.md) · [English](../README.en.md) · [简体中文](../README.md)

FlareTune は Cloudflare 上で動作する**パーソナル・ストリーミングメディアハブ**です。Workers がサーバーと Web プレーヤーを提供し、D1 にメタデータ、プライベート R2 に音声とジャケットを保存するため、VPS の運用は不要です。アップロードした楽曲と管理者が有効化した外部音源（YouTube Music など）をひとつのライブラリに統合し、Web や [Windows / Android クライアント](https://github.com/arctan303/FlareTune-Client/releases)から同じインスタンス URL にログインして再生できます。

1. Cloudflare アカウントを用意して R2 を有効化し、[Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/arctan303/FlareTune) から独立したリソースを作成・バインドします。
2. 32 文字以上のランダムな `SETUP_SECRET` を設定し、安全に保管します。
3. デプロイ先の URL を開き、シークレットを検証して最初の管理者アカウントを作成します。
4. Web で「設定 → サイト管理 → ライブラリ管理」を開き、「曲をアップロード」から利用権のある楽曲を追加します。外部音源は「サービスと音源 → ライブラリの音源」で連携できます。

R2 Standard には月間 10 GB-month の無料枠がありますが、アカウント全体の利用量やリクエスト数、オプション機能によっては料金が発生する場合があります。詳しくは[デプロイと料金（英語）](https://flaretune.arcinks.com/en/docs/deployment/)を参照してください。初回セットアップには空の D1 データベースを使用します。

詳細ガイド（英語）：[利用ガイド](https://flaretune.arcinks.com/en/docs/using-flaretune/) · [デプロイ](https://flaretune.arcinks.com/en/docs/deployment/) · [管理](https://flaretune.arcinks.com/en/docs/administration/) · [サードパーティクライアント](https://flaretune.arcinks.com/en/docs/subsonic/)
