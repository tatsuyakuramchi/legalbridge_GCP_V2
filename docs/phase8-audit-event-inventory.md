# Phase 8｜監査イベント棚卸し（書込みサービス横断）

調査基準：作業ブランチ `codex/phase8-cross-cutting-audit-20261224` のソース。対象は主要な書込みサービスと品質点検処理。これはコード上の呼出し確認であり、本番データや実行ログの監査ではない。

## 判定の読み方

- **記録あり**：対象サービス内に `recordAudit` 呼出しを確認。
- **自動処理は未記録**：人の操作イベントは記録されるが、スキャナ等の自動状態更新には監査イベントがないことを確認。
- **要個別確認**：複雑な処理や別サービスへの委譲があり、全経路・例外経路・トランザクション境界まで保証したものではない。

「記録あり」は、すべての分岐・失敗・外部副作用が完全に監査されているという保証ではない。

## 領域別の確認結果

| 領域 | 確認した実装 | コード上で確認できたイベント例 | 判定 |
|---|---|---|---|
| 条件・権利 | `conditions/write-service.ts` | `work.add_part`、条件更新・変更・終了等の複数イベント | 記録あり。全分岐の網羅性は要個別確認 |
| 契約 | `agreements/service.ts` | `agreement.update`、`agreement.attach_document`、`agreement.execute`、`agreement.decline`、`agreement.renew` | 記録あり |
| 発注 | `orders/service.ts` | `order.create`、`order.update`、`order.lines_add`、`order.event`、`order.event_void`、`order.issue` 等 | 記録あり。外部送付・再送の経路は別途確認 |
| 文書発行 | `documents/issue-service.ts` | 発行・確定・差替え等の監査呼出し | 記録あり。全ライフサイクルの網羅性は要個別確認 |
| 文書送付・確認 | `documents/send-service.ts` | `document.step_skipped`、`cloudsign.send`、`cloudsign.applied`、`document.confirmed` | 記録あり |
| 支払 | `payments/service.ts`、`payments/allocation-service.ts` | 支払処理・配賦処理に `recordAudit` 呼出し | 記録あり。支払確定から会計連携までの全経路は要個別確認 |
| 取引先 | `parties/write-service.ts` | 作成・更新・名寄せ等の複数イベント | 記録あり。個人情報を監査詳細へ複製しない設計コメントあり |
| 作品 | `works/write-service.ts` | `work.create`、統合・素材関連等のイベント | 記録あり |
| 案件 | `matters/write-service.ts` | `matter.add_work`、`matter.remove_work` 等 | 記録あり |
| データ品質（人の判断） | `ops/repository.ts` | `quality.resolved`、`quality.ignored` | 記録あり |
| データ品質（自動検出・自動解消） | `ops/quality-scan.ts` | `data_quality_issues` への upsert、解消済み更新 | **自動処理の監査イベントなし** |
| 設定 | `ops/repository.ts` | `settings.save` | 記録あり |

## 優先して扱う確認事項

### Q8-01｜品質スキャンの自動状態更新

`scanWorkParts` は、検出した行を `data_quality_issues` に upsert し、今回の検出結果に含まれない open の行を `resolved` に更新する。一方、監査イベントは人が `OpsRepository.resolveIssue` で resolved / ignored を選んだ場合に記録される。

このため、スキャンによる自動検出・再検出・自動解消と、人が判断した解消・無視の区別が監査イベントだけでは追いにくい。

ただし、現行スキャンは `Queryable` を受け取り、明示的な actor を持たない。ここへ便宜的なユーザー名や架空の担当者を付けて記録してはならない。また、スキャンは複数行を一括更新するため、1行ごとのイベントを追加する前に、トランザクション境界、実行主体（system/job）、再実行時の冪等キー、イベント量、失敗時の整合性を確認する必要がある。

**次段階の推奨**：まず実行主体を正しく表現できるジョブ実行コンテキストが既存にあるかを調査する。存在しなければ設計課題として残し、actor を捏造してイベントを追加しない。自動解消は人の判断による resolved と明確に区別する。

### Q8-02｜監査イベントの冪等キー運用

`recordAudit` は `idempotency_key` の重複時に INSERT を抑止する共通関数だが、各呼出し元がキーを渡しているか、キーがイベントの一意性を正しく表すかは別問題である。主要サービス全体でキーの付与方針と再試行時の挙動を確認する。

### Q8-03｜トランザクション境界と外部副作用

監査記録と業務データ更新が同一トランザクションに含まれるか、メール・CloudSign・Drive等の外部副作用の前後で失敗した場合にどのイベントが残るかは、サービスごとに確認する。外部送信の成功をDB内の監査記録だけで断定しない。

## 既存の監査・点検機能との関係

- `core/audit.ts`：監査イベント共通書込み。INSERTのみ、冪等キー重複時は何もしない。
- `ops/repository.ts`：監査イベントの検索、品質課題の人による解消・無視、設定変更。
- `monitoring/audit-report.ts`：取適法の支払期日等の集計と、品質課題・監査イベントを含むレポートデータ。
- `monitoring/repository.ts`：作品・権利の横断的な監視。
- `ops/quality-scan.ts`：機械的な疑義検出。名前による推定を含むため、人の確認を前提とする。

## 次の実装ゲート

1. 各サービスの `recordAudit` 呼出しについて、イベント名・対象・詳細・冪等キー・同一トランザクション性を確認する。
2. Q8-01 のジョブ実行主体を特定し、自動検出・自動解消の監査方式を決める。
3. 外部送信の結果記録と再試行の関係を確認する。
4. その後に限り、追加イベント・テストを小さな単位で実装する。

## 安全境界

DBスキーマ、既存テーブル・列、テンプレート本文、`field_schema`、Handlebars変数、Backlog設定、本番設定は変更しない。今回の棚卸しではアプリケーションコードの挙動を変更しない。
