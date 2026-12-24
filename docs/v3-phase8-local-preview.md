# Phase 8 ローカル検証（Phase 1〜8 統合版）

Phase 8 は監査・横断点検を中心にした改修です。最新 main の送信照合・外部送信 outbox・日次ジョブ・CI 設定も維持しています。本番向けの Dockerfile.v3 をそのまま利用し、検証専用 Compose では新しいローカル PostgreSQL、専用ボリューム、模擬データだけを使います。既存の本番・予備系の Compose、データベース、認証キー、外部連携に変更を加えません。

## 1. コードを取得

既存リポジトリを保持したまま、別の作業フォルダを作ります（Git コマンドは PowerShell / bash 共通）。

```sh
git fetch origin
git worktree add --track -b phase8-local ../legalbridge-phase8 origin/codex/phase8-cross-audit-20261224
cd ../legalbridge-phase8/infra/local
```

PowerShell:

```powershell
Copy-Item .env.phase8.example .env.phase8
notepad .env.phase8
```

macOS / Linux: `cp .env.phase8.example .env.phase8` でコピーし、エディタで開きます。

2つのパスワード欄には本番とは異なる長い英数字の値を設定してください。最初は `PHASE8_READ_ONLY=true` のままとします。公開ポートは PC 自身の `127.0.0.1:18080` のみで、認証を省略した管理者検証用です。社内外への公開はしないでください。

## 2. 初回起動

以下はすべて `infra/local` で実行します。既存環境の `.env` をコピーせず、必ず専用 Compose とプロジェクト名を指定します。

```sh
docker compose -p legalbridge-phase8 --env-file .env.phase8 -f docker-compose.phase8.yml up -d db
docker compose -p legalbridge-phase8 --env-file .env.phase8 -f docker-compose.phase8.yml run --rm ops fresh
docker compose -p legalbridge-phase8 --env-file .env.phase8 -f docker-compose.phase8.yml run --rm ops upgrade
docker compose -p legalbridge-phase8 --env-file .env.phase8 -f docker-compose.phase8.yml up -d --build app
```

**注意:** `ops fresh` は接続した DB の public と v3 スキーマを削除して模擬データから再作成します。初回の新規専用 DB だけで実行し、既存 DB や通常の Compose では絶対に実行しないでください。途中のコマンドでエラーが出た場合は停止し、原因を確認してから次へ進みます。

ブラウザで http://127.0.0.1:18080/ を開きます。監査・設定の「横断点検」（http://127.0.0.1:18080/#/ops/overview）を確認してください。

```sh
docker compose -p legalbridge-phase8 --env-file .env.phase8 -f docker-compose.phase8.yml ps
docker compose -p legalbridge-phase8 --env-file .env.phase8 -f docker-compose.phase8.yml logs --tail=100 app
```

## 3. 確認項目

- ホーム・作品・権利・発注・支払・取引先/契約・文書・横断点検の遷移。
- 各点検の取得成功/失敗/取得上限、権利未確認、支払・期日・品質・監査ログの絞り込み、詳細への遷移。
- 点検レポートの期間と通貨の表示、CSV の末尾の通貨列。通貨の異なる金額は合算しない。
- 送信照合は法務・管理者のみ閲覧可。実送信を行わず、空の outbox と読み取り専用時の制御を確認。
- 発行内容の確認画面への遷移。読み取り専用の状態では変更を行わない。
- 書き込みテストが必要な場合は専用の模擬 DB であることを確認し、`.env.phase8` の `PHASE8_READ_ONLY=false` に変更し、下のコマンドで app を再作成する。終了後は true に戻す。
- 権限テストは `PHASE8_USER_ROLE=requester` にして同様に再作成。終了後は admin に戻す。

```sh
docker compose -p legalbridge-phase8 --env-file .env.phase8 -f docker-compose.phase8.yml up -d --force-recreate app
```

実際の Google Sheets / GAS、Gmail、Drive、Backlog、Slack、CloudSign と接続する試験はこの隔離構成では行いません。実データ移行・実連携は、必要な権限と管理された検証データを別途用意して確認してください。通常の GAS やインポート/エクスポートの処理は Phase 8 で変更していません。

## 4. 2回目以降・停止

同じ検証 DB を保持する場合は fresh を実行しません。

```sh
git pull --ff-only
docker compose -p legalbridge-phase8 --env-file .env.phase8 -f docker-compose.phase8.yml up -d --build app
docker compose -p legalbridge-phase8 --env-file .env.phase8 -f docker-compose.phase8.yml down
```

`down` は専用コンテナを停止します。ボリュームを消す `down -v` は不要です。

## 検証済みの範囲と残課題

- 最新 main 取込後の V3 自動テスト 3,091 件成功、V3 ビルド・クライアント TypeScript 型チェック成功。
- ビルド済み UI をモック API でブラウザ確認（PC/390px、独立した API 障害、権利未確認、支払フィルタ、監査ログ、レポート、発行確認、送信照合、権限・読み取り専用）。
- 本改修は追加の DB スキーマ変更なし。最新 main の outbox テーブル（292）は初回 fresh / upgrade で作成します。監査用 CSV 3種では通貨列を末尾に追加。
- 点検は取得範囲内の結果。上限・エラーを表示し、0 件は全 DB の安全を意味しない。監査レポートの CSV は同期間で再取得する。
- この開発環境では Docker エンジンが利用できないため、この専用 Compose による PostgreSQL 実機起動と実データによる照合は未実行。初回ローカル起動時にご確認ください。
