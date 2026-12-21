# 作成ツール（GAS）用の一覧と、ライセンス契約の台帳の取り込み

2026-12-21 の決定：ボードゲームのライセンス契約は、**事業部が作成ツール（GAS）から起票する**。
採番・書面の作成・標準の範囲の判定・クラウドサインへの送信は GAS、アプリは**一覧を書き出し、台帳を読む**。
売買基本契約（`docs/v3-sale-ledger.md`）と業務委託の発注書の作成ツールも、同じ一覧を読む形にそろえる。

```
LegalBridge ──毎朝 書き出す──▶ 一覧（取引先・契約・条件・作品・標準の範囲）
                                   │ 起票で選ぶ（ID が台帳に残る）
事業部 ──起票──▶ GAS：採番・書面・範囲の判定 ──範囲内──▶ クラウドサイン／通知書はメール
                          └─範囲外・解除・条件変更─▶ 法務が承認 ─┘
GAS ──毎朝 7 時台 状態を戻す──▶ 台帳 ──毎朝 8 時台 読む──▶ LegalBridge（締結済の行だけ入れる）
```

実装：

| もの | 場所 |
|---|---|
| 一覧の書き出し | `apps/legalbridge-v3/src/server/integrations/gas-directory.ts` |
| ライセンス台帳の取り込み | `apps/legalbridge-v3/src/server/integrations/license-ledger.ts` |
| スプレッドシートの読み書き | `apps/legalbridge-v3/src/server/integrations/google-sheets.ts` |
| 設定画面 | `apps/legalbridge-v3/src/client/GasLedgerForms.tsx`（監査・設定 › 設定） |
| GAS（ライセンス） | `gas/license/`（台帳のスプレッドシートに付ける） |
| GAS（一覧を読む共通の部品） | `gas/shared/Directory.gs`（3 つのツールに同じものを置く） |

## 1. 一覧の書き出し

設定「作成ツール（GAS）用の一覧」（`settings.gas_directory`）。スプレッドシートを**アプリのサービスアカウントに編集者で共有**する。
シートは丸ごと入れ替える（アプリが正）。定期実行は `POST /internal/jobs/gas-directory-export`、画面の「いま書き出す」はいつでも。

| シート | 中身 |
|---|---|
| 取引先 | 取引先ID・取引先コード・名称・区分・住所・代表者の肩書・代表者・メール（署名者 → 主担当 → 取引先）・担当者・部署・インボイス登録番号・有効な基本契約。**振込先は出さない** |
| 契約 | 下書き・交渉中・締結済の基本契約・単体・個別契約。契約番号・件名・取引先ID・種別・事業・向き・状態・開始日・満了日・自動更新・基本契約の番号 |
| 条件 | ライセンスの有効・予定の条件。条件番号・契約番号・作品・算定方式・料率・最低保証・前払保証・期間・利用区分・再許諾・**事前承諾**（空は「要」） |
| 作品 | 作品ID・作品コード・作品名・状態 |
| 書き出し情報 | 書き出した日時・件数・ライセンスの標準の範囲 |

個人の取引先は住所とメールが載る。設定で外せる（「個人の取引先も書き出す」）。スプレッドシートの共有先は起票する人だけにする。

## 2. ライセンス台帳

設定「ライセンス契約の台帳（GAS）」（`settings.license_ledger`）。読むだけ（閲覧者で共有）。定期実行は `POST /internal/jobs/license-ledger-sync`。

シート「台帳」は 1 行が書面 1 通、シート「条件」は書類番号ごとの条件の行。見出しは `LEDGER_HEADER`・`CONDITION_HEADER`（GAS の `Config.gs` と同じ。
テストが両方を突き合わせる）。列は見出しの名前で読むので、並びは変えてよい。

### 書面の種類と、アプリに入るもの

締結済（通知書は通知済）になる前は、契約の器だけを下書き・交渉中で置く。中身は締結済になったときに 1 回だけ、器と同じトランザクションで入れる。

| 種類（番号） | 法務の確認 | アプリに入るもの |
|---|---|---|
| 個別条件書（ARC-GLT） | 範囲外だけ | 契約（基本契約の下の個別契約。無ければ単体）と条件明細。計算書・支払につながる |
| 延長合意・更新確認（ARC-GLE） | 延長が上限を超えるときだけ | 元の契約と、その条件に「更新」（新しい終了日）。根拠は台帳の書面 |
| 条件変更（ARC-GLA） | 全件（設定で外せる） | 条件明細の改訂（前の版は残る。適用開始日が先なら予定）。新しい終了日があれば更新も |
| 不更新通知（ARC-GLN） | 全件 | 元の契約の自動更新を止める |
| 解除合意（ARC-GLX） | 全件（設定で外せる） | 元の契約（基本契約なら下の個別契約も）を解除にし、条件の終了日を解除日に合わせ、先の予定明細を取り消す |
| 再許諾先・OEM先の追加（ARC-GLS） | 料率がいまの条件と違うときだけ | 通知書／承諾書を契約の下の文書として記録（監査に相手先・地域・言語）。料率が違えば、その相手先だけに効く条件を足す |

### 契約のひな形で決まること

- **更新**：自動更新の契約（基本契約V5 など）は、何もしなければ期間の表が自動で延びる。書面が要るのは、自動更新でない契約を延ばすとき（延長合意）、
  自動更新を止めるとき（不更新通知）、終了日を決め直すとき（更新確認）。
- **再許諾先・OEM先の追加**：条件ごとの「事前承諾」で決まる。**要**の条件は承諾書（クラウドサインで許諾者が承諾）、**不要**の条件は通知書（メールで送付）。
  旧い利用許諾基本契約（第5条）は常に承諾が要るので、条件の事前承諾は空（＝要）のまま。
  GAS は要の条件に通知書を起票させない。取り込みも同じ条件で止める。

### 取り込まない行（理由を返す）

同じ番号の契約がアプリにある（GAS から来たものではない）／取消・却下／取引先ID・作品ID・対象の契約・対象の条件がアプリに無い／
基本契約の相手先が違う／条件の行に料率などが足りない／新しい終了日がいまの満了日より後でない／解除日が無い。

締結済のあとに台帳が変わっても入れ直さない（計算書を出した条件を守る）。ファイルのリンクだけ合わせる。直すときはアプリで。

### 標準の範囲

設定画面で法務が決める（料率の下限・上限、最低保証・前払保証の上限、期間の上限、独占、解除合意・条件変更を全件確認にするか）。
一覧の「書き出し情報」に書き出し、GAS（`Review.gs`）がそこから読む。範囲外の書面は「承認待ち」になり、承認できる人（GAS の `APPROVERS`）が承認すると送れる。

## 3. GAS の置き方（ライセンス）

1. 台帳にするスプレッドシートを作り、拡張機能 › Apps Script に `gas/license/` の 7 ファイルと `gas/shared/Directory.gs` を入れる
2. スクリプトのプロパティ：`LB_DIRECTORY_ID`・`CLOUDSIGN_CLIENT_ID`・`OUTPUT_FOLDER_ID`・`APPROVERS`、書面のひな形 `TEMPLATE_TERMS`・`TEMPLATE_EXTEND`・
   `TEMPLATE_RENEW`・`TEMPLATE_AMEND`・`TEMPLATE_DECLINE`・`TEMPLATE_TERMINATE`・`TEMPLATE_SUB_NOTICE`・`TEMPLATE_SUB_CONSENT`・`TEMPLATE_OEM_NOTICE`・`TEMPLATE_OEM_CONSENT`
3. メニュー「ライセンス契約」›「シートを用意する」「毎朝の取り込みを入れる」
4. ひな形は Google ドキュメント。`{{書類番号}}` `{{相手方の名称}}` のように台帳の見出しを書く。条件は `{{条件一覧}}` か `{{条件1:料率（%）}}`（`Documents.gs`）

## 4. 売買基本契約・発注書のツールを同じ形にする

アプリ側：売買の台帳は、見出しに「取引先ID」の列があればその ID で取引先に当てる（無ければ今までどおり名前・メール）。
GAS 側：`gas/shared/Directory.gs` を置き、相手方の欄を一覧からの選択にして、台帳の「取引先ID」に ID を残す（ファイルの末尾に手順）。

## 5. Cloud Scheduler

```sh
# 一覧の書き出し（毎朝 6 時 30 分。事業部が起票を始める前）
gcloud scheduler jobs create http legalbridge-v3-gas-directory-export \
  --location=$REGION --schedule="30 6 * * *" --time-zone="Asia/Tokyo" \
  --uri="${GW_URL}/internal/jobs/gas-directory-export" --http-method=POST \
  --headers="Content-Type=application/json,x-lb-webhook-token=${TOKEN}" --message-body='{}'

# ライセンス契約の台帳（毎朝 8 時 20 分。GAS が 7 時台にクラウドサインの状態を取り込んだあと）
gcloud scheduler jobs create http legalbridge-v3-license-ledger-sync \
  --location=$REGION --schedule="20 8 * * *" --time-zone="Asia/Tokyo" \
  --uri="${GW_URL}/internal/jobs/license-ledger-sync" --http-method=POST \
  --headers="Content-Type=application/json,x-lb-webhook-token=${TOKEN}" --message-body='{}'
```

口（`infra/v3/gateway/server.mjs`）に 2 つのパスを足したので、口も出し直す。Sheets API をプロジェクトで有効にしておく。

## まだのこと

- 本番の Google Sheets API・クラウドサイン・Apps Script につないでの確認。アプリ側は読み書きの口を差し替えたテストで確かめた。GAS は構文の確認だけで、動かしていない
- クラウドサインの API の呼び方（宛先・ファイルの付け方、状態の番号）は、売買基本契約のツールで動いている呼び方と突き合わせる
- 発注書の作成ツールの台帳の取り込み。台帳の見出しが分かってから（アプリの発注台帳 `v3.orders` に入れるか、契約として入れるかも決める）
- 売買・発注書の GAS への `Directory.gs` の組み込み（GAS のプロジェクト側の作業）
- 書面のひな形（Google ドキュメント）10 種。アプリの HTML のひな形（`infra/v3/templates/individual_license_terms_v5.html`・`sublicense_notice.html`）から起こす
- 再許諾先の追加を、個別条件書の別紙3「再許諾先一覧」に自動で足すこと（いまは契約の下の文書と監査に残す）
