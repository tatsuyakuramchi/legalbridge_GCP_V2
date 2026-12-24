# V3 Phase 1 — 業務マップ・ナビゲーション
## 目的
作品・発注・取引先を利用者の主入口とし、横断業務（権利、金銭、文書、期限）および取込・書出しに直接移動する。詳細画面は既存の実装を再利用する。

## 対応する既存画面
| ホームの入口 | view / sub | 実装 |
|---|---|---|
| 作品台帳 | works | WorksWorkspace |
| 発注台帳 | orders | OrdersWorkspace |
| 取引先・契約 | desk | DeskHome (desk) |
| 権利処理マッピング | rights-overview（新しい画面名のみ） | 既存 RightsMatrixOverview、既存 API |
| 支払・金銭管理 | closing | ClosingWorkspace |
| 文書作成 | workbench | WorkbenchWorkspace |
| 期限・点検 | ops/deadlines | OpsWorkspace |
| 一括登録・更新 | ops/imports | BulkRegister / CsvImport |
| エクスポート | ops/exports | AccountingExport 等 |
| 外部連携 | ops/integrations | OpsWorkspace |
| GAS連携設定 | ops/settings（adminのみ） | 既存 GAS 各台帳の設定フォーム |

新しい権利処理マッピングから作品を選択すると `#/works/<id>?tab=matrix` に移動する。旧作品台帳内の「地域×言語の一覧」入口も残す。
既存 hash URL、API、DB、認証、発注・文書・支払の業務処理、GAS連携・採番・送付、作業台・旧ホーム盤面は変更しない。ホームの新規カードは API を取得せず、既存の「今日やること」の実データをそのまま利用する。

## 確認
- `npm run typecheck:v3`
- `npm run test:v3:ci`
- `npm run build:v3`
- 実環境で各入口、ブラウザの戻る・進む、権利マップの作品選択、admin/legal/requester、読み取り専用表示、狭い画面幅を確認。
- GAS連携設定・一括登録・会計出力は従来画面に遷移する。同期を実際に実行する前に検証環境と検証用スプレッドシートを用意する。

## 後続作業（業務ロジック変更になるため別途）
- 取込・書出しジョブの障害時の原子性、再実行・処理履歴。
- 読取専用と定期実行の外部書込み制御。
- GASの多通貨・課税区分の取込範囲、実データでの回帰テスト。
