# Phase 8｜監査イベント棚卸し（書込みサービス横断）

調査基準：作業ブランチ codex/phase8-cross-cutting-audit-20261224 のソース。対象は主要な書込みサービス、品質点検、日次ジョブ、外部送信処理。コード上の確認であり、本番データ・実行ログ・実送信結果の監査ではない。

## 判定の読み方

- **記録あり**：対象サービス内に recordAudit 呼出しを確認。
- **集約記録あり**：個別処理ではなく、上位ジョブ等のイベント詳細に件数・要約を含める。
- **要個別確認**：全分岐・例外経路・トランザクション境界まで保証したものではない。

「記録あり」は、すべての分岐・失敗・外部副作用が完全に監査されているという保証ではない。

## 領域別の確認結果

| 領域 | 確認した実装 | コード上で確認できたイベント例 | 判定 |
|---|---|---|---|
| 条件・権利 | conditions/write-service.ts | work.add_part、条件更新・変更・終了等 | 記録あり。全分岐の網羅性は要個別確認 |
| 契約 | agreements/service.ts | agreement.update、agreement.attach_document、agreement.execute、agreement.decline、agreement.renew | 記録あり |
| 発注 | orders/service.ts | order.create、order.update、order.lines_add、order.event、order.event_void、order.issue 等 | 記録あり。外部送付・再送は別途確認 |
| 文書発行 | documents/issue-service.ts | 発行・確定・差替え等 | 記録あり。全ライフサイクルの網羅性は要個別確認 |
| 文書送付・確認 | documents/send-service.ts | document.step_skipped、cloudsign.send、cloudsign.applied、document.confirmed | 記録あり |
| 支払 | payments/service.ts、payments/allocation-service.ts | 支払処理・配賦処理の監査呼出し | 記録あり。会計連携までの全経路は要個別確認 |
| 取引先 | parties/write-service.ts | 作成・更新・名寄せ等 | 記録あり。個人情報を監査詳細へ複製しない設計コメントあり |
| 作品 | works/write-service.ts | work.create、統合・素材関連等 | 記録あり |
| 案件 | matters/write-service.ts | matter.add_work、matter.remove_work 等 | 記録あり |
| データ品質（人の判断） | ops/repository.ts | quality.resolved、quality.ignored | 記録あり |
| データ品質（自動処理） | ops/quality-scan.ts、jobs/daily.ts | 品質課題をupsert・自動解消。件数はjob.daily詳細に含む | 集約記録あり。課題単位の個別イベントなし |
| 設定 | ops/repository.ts | settings.save | 記録あり |

## Q8-01｜品質スキャンの自動状態更新

scanWorkParts 自体は recordAudit を呼ばない。しかし DailyJob.run は品質スキャンの結果（opened / resolved）を job.daily の監査詳細に含めて記録する。daily.test.ts にも job.daily の記録を確認するテストがある。

したがって「自動処理の監査イベントなし」は「品質スキャン専用の個別イベントなし」と読むのが正確である。日次ジョブの集約イベントは存在する。一方、個別課題IDごとに、どのスキャンで検出・再検出・自動解消されたかを audit_events から直接追跡できる設計ではない。

実行経路は routes.ts の POST /jobs/daily（admin）と GET /jobs/daily/preview から確認できる。Cloud Scheduler から呼ぶ想定のコメントもある。ジョブ全体は actor: system の job.daily を記録するため、ジョブ実行主体は集約レベルでは表現されている。

品質スキャンのトランザクションは job.daily の監査記録より前に別トランザクションで確定する。後続の集約監査が失敗した場合、品質課題の更新だけが残る可能性がある。個別課題単位の追跡が必要か、ジョブ単位の集約記録で十分かを業務要件として決める。

## Q8-02｜外部送信の冪等性・監査記録

DispatchService.dispatch は送信前に audit_events を idempotency_key で検索し、既存記録があれば送信を止める。送信成功後に gmail.send 等を監査記録し、キーも保存する。テストは同一内容の逐次再送抑止、キーの内容依存性、外部IDの保持を確認している。

ただし、次の境界が残る。

- 送信前の存在確認と外部送信の間に、キーをDB上で予約・確保する処理はない。並行する同一リクエストは双方が「未送信」と判断し得る。
- 外部送信成功後の監査記録保存に失敗した場合、例外をログに出して sent: true を返す。DBに冪等キーが残らないため、同じ要求の再試行で再送され得る。
- 外部送信はDBトランザクションに含められないため、DBだけで完全な原子性を保証できない。外部サービス側の冪等キー対応、送信状態の照合、outbox / pending 状態等を含めた別設計が必要。

現状のテストは通常の逐次再試行を保護するが、並行実行・送信後の記録失敗を保証するものではない。外部送信の状態遷移・復旧手順まで設計する必要があり、今回の棚卸しだけでコード変更しない。

受信Webhookは異なる。receiveWebhook は外部IDからキーを作り、監査INSERT（ON CONFLICT DO NOTHING）と業務反映を同一トランザクションで実行している。送信側と受信側で整合性の強さが異なる。

## Q8-03｜監査と業務更新の同一トランザクション

確認した OpsRepository.resolveIssue / saveSetting、DocumentSendService.recordCloudSign、DispatchService.receiveWebhook 等は、業務更新と監査記録を inTransaction の同一クライアント内で行う構造を確認できる。これは該当メソッドの確認であり、全書込みサービスを網羅した証明ではない。

外部送信 DispatchService.dispatch は送信そのものがトランザクション外であり、記録失敗を捕捉して処理成功扱いにする。通常のDB更新と同じ「監査INSERTが失敗すれば業務更新もrollback」という前提を適用できない。

## Q8-04｜GETプレビューが日次ジョブの副作用を実行する

routes.ts の GET /jobs/daily/preview は「洗い出しだけ見る（通知しない）」というコメントだが、内部で dailyJob.run() を直接呼ぶ。DailyJob.run は通知オプションがない場合でも、予定改訂の適用、地位承継の適用、品質課題のupsert・自動解消、PDFの整理、案件のsettlement、job.daily 監査記録を実行する。

したがって、このGETは読み取り専用プレビューではなく、業務データを変更し得る。HTTPの意味論・キャッシュ・監視ツールからのGET再試行などの観点で注意が必要である。ルートに明示的な requireRole は見当たらないが、router全体の認証・認可ミドルウェアの適用範囲を確認せずに「未認証で実行可能」とは断定しない。

推奨対応：副作用のない純粋なpreview処理を分離するか、実行系をPOSTに限定する。既存の画面利用・Cloud Scheduler設定を調べずにルートを変更しない。将来の受入条件はGETプレビューがDB更新・監査記録を発生させないこと。

## 更新後の優先順位

1. **高**：Q8-04 GETプレビューの副作用。読み取り専用と誤認される経路を是正する設計が必要。
2. **高**：Q8-02 外部送信の並行重複・送信後の監査記録失敗。復旧可能な送信状態管理を設計する。
3. **中**：Q8-01 品質スキャンの個別課題追跡。ジョブ集約監査で業務要件を満たすか判断する。
4. **中**：Q8-03 主要書込みサービス全体のトランザクション境界・例外経路の網羅確認。

## 既存の監査・点検機能との関係

- core/audit.ts：audit_events への共通書込み。INSERTのみ、冪等キー重複時は何もしない。
- ops/repository.ts：監査イベントの検索、品質課題の人による解消・無視、設定変更。
- monitoring/audit-report.ts：取適法の支払期日等の集計と監査レポート。
- monitoring/repository.ts：作品・権利の横断的な監視。
- ops/quality-scan.ts：機械的な疑義検出。名前による推定を含むため、人の確認を前提とする。

## 次の実装ゲート

1. 各サービスの recordAudit 呼出しについて、イベント名・対象・詳細・冪等キー・同一トランザクション性を確認する。
2. GETプレビューの副作用を分離する設計と既存利用箇所を確認する。
3. 外部送信の並行競合・送信後の記録失敗に対する復旧方式を設計する。
4. その後に限り、追加イベント・テストを小さな単位で実装する。

## 安全境界

DBスキーマ、既存テーブル・列、テンプレート本文、field_schema、Handlebars変数、Backlog設定、本番設定は変更しない。Q8-04対応では、DailyJob.preview と GET /jobs/daily/preview のアプリケーションコードを変更した。DBスキーマ、テンプレート本文、field_schema、Backlog設定、Cloud Scheduler設定、本番DB、外部サービスへの実送信、デプロイは変更していない。


## Q8-04 実装状況（2026-12-24）

- DailyJob.preview() を追加。DailyJob.run() の更新系処理を通らず、collect() の参照クエリだけで点検結果を返す。
- GET /jobs/daily/preview は preview() を呼び、admin / legal ロールを必須にした。アプリ全体の authenticate ミドルウェアも適用される。
- 画面側の App.tsx、OpsWorkspace.tsx、AuditReport.tsx、FlowMonitorWorkspace.tsx では当該GETの呼出しを確認できなかった。利用中の画面呼出しを置き換える変更はしていない。
- Cloud Scheduler向けの内部経路 POST /internal/jobs/daily は従来どおり DailyJob.run() を呼ぶ。定期実行の動作を変えない。
- DailyJob.preview() が監査INSERT・PDF削除・更新系SQLを行わないことを確認するユニットテストを追加。実行環境にソース一式がなく、テスト・typecheckは未実行のため、検証待ち。
- Cloud Scheduler自体の設定はリポジトリ内で確認できず、実環境のジョブ設定は変更・検証していない。


## Q8-02 詳細調査結果（2026-12-24）

### 追加で確認したスキーマ・アダプタ
- `infra/v3/001_schema.sql`：`v3.audit_events.idempotency_key` は UNIQUE。監査テーブルは追記専用の共通ログとして定義される。
- `apps/legalbridge-v3/src/server/integrations/dispatch-service.ts`：送信前SELECT → 外部send → 送信後recordAuditの順。送信後のrecordAudit例外はcatchされ、sent:trueを返す。
- `apps/legalbridge-v3/src/server/integrations/adapters.ts`：共通DispatchAdapterはsend(request)を返すが、全providerで共通の冪等キー送信・確定失敗分類・結果照合APIを提供する契約ではない。
- V3の確認対象に専用outbox／dispatch状態テーブルは見当たらない。
- `notifications.sendMail` はメール送信前にmail_sent_atをclaimし、失敗時にclaimを戻す別実装。送信後の結果不明を扱う共通outboxではなく、送信処理と状態更新の間のクラッシュ／例外時の照合も別途必要。

### 結論
Q8-02の問題は監査イベントの単純な不足ではなく、外部副作用とDB永続化の間に原子性がないこと、および送信前claimが存在しないこと。現行の追記専用audit_eventsだけでは、claim・送信中・確定失敗・結果不明・照合済みの状態遷移を十分に管理できない。送信要求を管理する専用outboxと照合・手動再試行の運用設計が必要。

### 今回の対応
DB変更が未承認のため、実装変更は行わず、設計要件と受入条件を docs/phase8-cross-cutting-audit.md に追記した。既存送信の挙動を一部だけ変えて再送不能・誤った送信済み表示を作る暫定対応は避けた。


## Q8-02 実装反映（2026-12-24）

- `infra/v3/292_dispatch_outbox.sql` を追加し、`catchup_schema.sql` に組み込んだ。ランタイム権限は `003_grants.sql` でDELETE/TRUNCATEを禁止。
- DispatchServiceは送信前に一意なoutbox行をINSERTしてclaimする。既存audit_eventsの冪等キーとの互換照合も維持。
- 送信成功時はoutbox状態更新と `gmail.send` 等の監査イベントを同一トランザクションで確定する。
- 送信例外や送信後のDB確定失敗は `unknown` にし、自動再送しない。DB停止で状態更新できなければ `sending` が残るが、こちらも再送を止める。
- admin/legal向けのGET `/dispatch/outbox/unresolved` と、外部側照合後のPOST `/dispatch/outbox/:id/resolve` を追加。未送信確認後の `retryable` だけ、同一fingerprintの再試行を許す。
- outboxには本文・添付バイナリを保存せず、照合用の宛先・件名・本文ハッシュ・添付メタデータ・fingerprintを保存する。
- 外部API自体の冪等キー対応は未確認・未実装。providerの明確な拒否分類も共通化していないため、送信例外は保守的にunknownとする。
- 並行要求、結果不明、監査確定失敗、手動照合・再試行、本文非保存のテストを追加。実行・typecheckは未実施。
- DBマイグレーションは作成・catchupへの組込みまで。実DB適用・Cloud Build・Cloud Run・外部実送信なし。

- sending中の行はclaimから15分未満では解消できない。15分経過は送信終了の保証ではないため、担当者は処理の終了と外部側履歴の両方を確認してから解消する。


## Q8-02 実装・運用UIの更新（2026-12-24）

上記の「Q8-02｜外部送信の冪等性・監査記録」は実装前の調査記録。後続実装の正は以下。

- 専用 `dispatch_outbox` に送信前claim、fingerprint、状態、外部ID、照合結果を保持する実装を追加。
- 送信成功時はoutbox状態更新と監査イベントを同一トランザクションで確定。sending / unknownは自動再送しない。
- 外部側で未送信と確認した場合のみnot_sentでretryableへ移し、同一fingerprintの再試行を許可。
- 点検・監視ハブの「送信照合」UIからsending / unknownを確認し、admin / legalが外部履歴・理由・外部IDを記録して手動照合できる。read-only環境では書込み不可。
- テストは追加済みだが、GitHub Actions jobはstep情報なしでfailureとなり、ログも取得できなかった。テスト・typecheckは未実行または実行結果不明であり、合格とは扱わない。
- DBマイグレーションの作成まで。実DB適用・外部送信・Cloud Runデプロイは未実施。
