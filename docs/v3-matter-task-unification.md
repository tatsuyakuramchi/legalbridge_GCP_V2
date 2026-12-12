# V3 案件とデイリータスクを「対応」1 つにまとめる（設計案）

対象: `apps/legalbridge-v3`（v3 スキーマ）
状態: 設計案（未実装）。§9 の未決事項を決めてから A-2xx として番号を振る。
関連: `docs/v3-request-inbox.md`（受付箱 §6・§8・§10）、`docs/core-schema-redesign.md`（案件は制御であって所有ではない）、`docs/v3-outsourcing-orders.md`（発注台帳）、`client/LedgerHub.tsx`

## 1. なぜ変えるか

いまの案件（`v3.matters`）は、性質の違う 2 つの役割を兼ねている。

| 役割 | 中身 | いまの持ち主 |
|---|---|---|
| A. 対応の単位 | 依頼から完了まで追う。担当・期日・状態、依頼者への連絡（Slack スレッド・DM、工程の通知）、やり取りの記録、メールの振り分け、Drive フォルダ、Backlog 課題、稟議の対象 | 案件／デイリータスク（`tasks`）の 2 本立て |
| B. 中身のまとまり | 条件・束・実績・支払・取引・グラフ・案件グリッド・案件内の重複検査 | 案件の画面。実体はすでに台帳の側 |

B はもう台帳が持っている。

- 発注台帳（`v3.orders`）は独自の状態・明細・欄・出来事・版を持ち、案件の工程も台帳から導いている（`docs/v3-outsourcing-orders.md`）。
- 作品台帳（`works` ＋条件）は、権利の上限を案件をまたいで計算する。
- `conditions`・`agreements`・`payments`・`works` には、もともと `matter_id` が無い（`matter_links` で参照するだけ）。
- `LedgerHub.tsx` の方針：「作業（タスク・案件）は入口で、中身は台帳で進める」。

一方 A は、案件とデイリータスクに分かれている。この 2 つの違いは「大きいか軽微か」だけなのに、表・状態・連絡の経路・番号・画面がすべて別になっている。

| | 案件 | デイリータスク |
|---|---|---|
| 表 | `matters` | `tasks`（`matter_id` 空、`request_id` あり） |
| 状態 | open / waiting / blocked / done / canceled | todo / doing / blocked(=待ち) / done |
| 依頼との繋ぎ | `intake_requests.matter_id` | `tasks.request_id`、`handling='direct'` |
| 条件・文書との繋ぎ | `matter_links` | `intake_request_links` |
| 工程 | `matters/flow.ts`（kind・document_style） | `intake/progress-notice.ts`（purpose。受付→作成→送付→支払予定→支払） |
| 番号 | `MTR-…` | 依頼番号 `REQ-…` で代用 |
| 依頼者への連絡 | 案件スレッド → 依頼者 DM | 依頼の DM スレッド（`intake_requests.slack_thread_ts`） |
| 文書の当社担当（T10） | 案件の担当 | 作業の担当（別の経路） |
| 移行 | — | 「案件に移す」で `matter_id` を埋める |

この結果、受付で「案件にするか軽微で受けるか」を迷わされ、どちらを選んでも中身は台帳で進めることになる。案件の意味が見えにくいのはこのためである。

## 2. 方針

> **依頼 → 対応 → 台帳。** 対応は「誰が・いつまでに・どこまで進めたか・依頼者に何を伝えたか」だけを持つ。中身は台帳に置く。

1. **案件とデイリータスクを「対応」1 つにする。** 大きさは対応の属性（`scale`：軽微／通常）で表す。軽微と通常の切り替えは列を書き換えるだけで、行は移さない。
2. **対応は中身を持たない。** 案件画面の中身のタブ（台帳・束・条件・実績・支払・取引・グラフ）は外す。代わりに「関係する台帳」へのリンクと、台帳から導いた工程を出す。
3. **`tasks` は対応の中の作業（チェックリスト）に戻す。** `matter_id` はまた必須にする。

物理的な表は `v3.matters` を使い続ける。`matter_id` は約 60 ファイルで参照されている。メールの振り分け、やり取りの記録、Slack スレッド、Drive、稟議、番号がすべて `matters` を前提にしているので、表を作り直すより `matters` に軽微な対応を入れる方が変更が小さい。画面上の呼び名は §9 で決める。この文書では「対応」と書く。

```
依頼 ─▶ 受付箱（振り分けだけ）
          ├─ 受け付ける ─▶ 対応（matters。scale = light | full）
          │                  ├─ 作業（tasks。チェックリスト）
          │                  ├─ やり取り（matter_communications）
          │                  └─ 関係する台帳へのリンク（matter_links）
          │                         ├─ 発注台帳（orders）
          │                         ├─ 作品台帳（works ＋ conditions）
          │                         └─ 条件・文書（単発のもの）
          └─ 保留／重複／対象外
```

## 3. 決めること（案）

| # | 決定 |
|---|---|
| U1 | 対応は `v3.matters` の 1 行。デイリータスクも対応の 1 行にする。`scale` に `light`（軽微）か `full`（通常）を入れる |
| U2 | 受付箱の「受け付ける」は必ず対応を作るか、既存の対応に繋ぐ。`handling='direct'` は廃止する。振り分けフォームの「軽微／大きい」は `scale` の初期値になるだけ |
| U3 | 「案件に移す」は「通常にする」（`scale` を `full` に変える）になる。逆向きの「軽微にする」も同じ操作で行う。行も番号も変わらない |
| U4 | 状態は 1 本にする：未着手 `todo`／作業中 `doing`／待ち `waiting`／停滞 `blocked`／完了 `done`／取消 `canceled`。待ちは相手の返事や支払を待っていること、停滞は理由がある詰まり（`blocked_reason` 必須）を表す |
| U5 | 軽微な対応の種別（`purpose`：inspection / royalty / template / other）は `matters.purpose` に移す。通常の対応は空でよい |
| U6 | 繋ぎは `matter_links` に一本化する。`intake_request_links` の条件・文書は `matter_links`（relation=`origin`）に写す |
| U7 | 工程は 1 つの関数で導く。①発注台帳が繋がっていれば台帳の工程、②軽微なら purpose の工程（§8.2 の 受付→作成→送付→支払予定→支払）、③それ以外は kind・document_style の工程（いまの `flow.ts`）。①が最優先 |
| U8 | 番号は軽微な対応にも `MTR-…` を振る。メールの振り分け（スレッド → 案件番号 → 文書番号 → 発注番号）が軽微な対応にもそのまま効く。依頼番号 `REQ-…` は受付箱の番号として残す |
| U9 | 依頼者への連絡は、対応のスレッド → 依頼の DM スレッド → 依頼者の DM の順に送る。軽微な対応でも、送った記録は `matter_communications` に残す |
| U10 | Drive フォルダと Backlog 課題は、通常の対応だけ自動で作る。軽微な対応では「作る」ボタンで手で作る |
| U11 | 自動完了（T5）は対応に対して行う。支払まで済んだ軽微な対応を `done` にする。通常の対応は人が完了にする（いまと同じ） |
| U12 | 文書の当社担当（T10）は 人が選んだ担当 → 対応の担当 の 2 段にする。作業の担当を見る経路は無くす |
| U13 | `kind`・`document_style` は通常の対応でだけ使う。発注台帳が繋がった対応では表示しない（台帳の `style` が優先） |
| U14 | 親子（`parent_id`）は新規では使わない（既存の親子は表示だけ残す）。まとまりは台帳が自然に作る。関連（`matter_relations`）と統合（merge）は残す |

## 4. データ（A-2xx 案）

### 4.1 追加（流しても何も壊れない）

```sql
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS scale text NOT NULL DEFAULT 'full';
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS purpose text;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS done_at timestamptz;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS done_by text;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS slack_dm_thread_ts text;   -- 依頼の DM スレッドを引き継ぐ
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS from_task_id bigint;       -- 移行の印（戻すとき用）
-- CHECK: scale IN ('light','full')
-- CHECK: purpose IS NULL OR purpose IN ('inspection','royalty','template','other')
-- status に todo / doing を足す（open は doing に読み替えて残す → §4.3 で消す）
-- kind は light では 'single' を入れておく（NOT NULL のため）。表示はしない
```

`v_deadlines` は対応と作業だけを見る形に組み直す（デイリータスクの枝を消す）。

### 4.2 移行（1 回だけ。冪等）

1. デイリータスク（`tasks.matter_id IS NULL AND request_id IS NOT NULL`）ごとに、対応を 1 行起こす。
   - `scale='light'`、`purpose`、`title`、`owner_staff_id ← assignee_staff_id`、`due_on ← due_at`、`counterparty_id`・`requester_*` は元の依頼から取る。
   - 状態：todo→todo、doing→doing、blocked→waiting、done→done（`done_at`・`done_by` も写す）。
   - `slack_dm_thread_ts ← intake_requests.slack_thread_ts`、`from_task_id ← tasks.id`。
   - `matter_no` を採番する（`MATTER_NUMBER`）。
2. その `tasks` 行の `matter_id` に新しい対応を入れる。行は対応の中の作業 1 件として残る。
3. `intake_request_links` を `matter_links`（`target_type` は condition / document、relation=`origin`）に写す。
4. 元の依頼は `matter_id` を埋め、`handling='matter'` にする。
5. 既存の案件は `scale='full'`。状態の open は doing に読み替える。

### 4.3 片付け（画面とサーバーが新しい形だけを使うようになってから）

- `tasks.matter_id` を NOT NULL に戻し、`tasks_owner_chk` を外す。`tasks.purpose` を落とす。
- `tasks.request_id` を落とす（対応と依頼は `intake_requests.matter_id` で繋がっている）。
- `intake_requests.handling` の `direct` と `intake_requests_accepted_chk` の緩和を戻す（受付済なら `matter_id` 必須）。
- `intake_request_links` は読み取り専用で 1 リリース残し、その後に落とす。
- `matters.status` の `open` を CHECK から外す。

戻し方：§4.3 の前なら、`from_task_id` のある対応を消して `tasks.matter_id` を空に戻せば、元の形に戻る。

## 5. サーバー

| 場所 | 変更 |
|---|---|
| `intake/request-service.ts` | `accept(mode: "direct")` は `openMatter({ scale: "light", purpose })` を呼ぶ。`connectRequestToMatter` は全経路で共用する。作業は「依頼の確認」を 1 件だけ起こす（任意） |
| `tasks/write-service.ts` | 「案件に移す」（`/tasks/:id/move`）は廃止し、`PATCH /matters/:id { scale }` にする。作業の状態変更は残す |
| `tasks/repository.ts` | デイリータスクの一覧は `matters WHERE scale='light'` を読む形に移す（§6 の対応一覧へ） |
| `matters/flow.ts` | `FlowFacts` に `scale`・`purpose`・`orderLedger` を足し、U7 の順で工程を選ぶ。`intake/progress-notice.ts` の purpose の工程はここに移す |
| `matters/flow-notice.ts` ＋ `intake/progress-notice.ts` | 1 本にまとめる。送り先は U9、自動完了は U11 |
| `documents/mail-draft.ts`・`issue-service.ts` | 依頼と作業から取る枝（T9・T10 の task 経路）を消し、対応から取る |
| `matters/write-service.ts` | `openMatter` が `scale`・`purpose` を受ける。light では kind の必須検査と Drive・Backlog の自動作成を飛ばす |
| `matters/grid-service.ts`・`graph-service.ts`・`drift-service.ts`・`contract-band.ts` | 対応の画面からは呼ばない（§6）。台帳側の画面で使っているものは残す |
| `routes.ts` | `/tasks?tab=…`（デイリー）は `/matters?scale=light&tab=…` に転送する。`/matters/:id/grid` などの中身のルートは、台帳の画面が使う分だけ残す |

## 6. 画面

### 6.1 メニュー

| 項目 | 小見出し | タブ |
|---|---|---|
| ホーム | 受付 | 受付箱 ／ **対応**（旧 デイリータスク＋案件の一覧） |
| 作業台 | 台帳 | parties ／ works ／ orders ／ agreements ／ conditions ／ documents ／ ringi（matters を外す） |

古い URL（`#/daily`・`#/matters`）は対応に転送する（`docs/navigation.md` §2「画面と URL は変えない」に合わせる）。

### 6.2 対応の一覧（`DailyTasksWorkspace.tsx` を土台に作る）

- 札：未着手／作業中／待ち／停滞／期限切れ／この 7 日の完了。
- 絞り込み：担当、軽微／通常、種別（purpose）、取引先。
- 列：番号・期日・件名・種別・取引先・担当・状態・工程（いまの段）。

### 6.3 対応の詳細（`MattersWorkspace.tsx` を作り直す）

タブは 10 個から 4 個にする。

| タブ | 中身 |
|---|---|
| 概要 | 工程バー（U7）と次にやること、担当・期日・状態、**関係する台帳**（発注台帳・作品台帳・単発の条件のカード。押すとその台帳を開く）、関連する対応 |
| 依頼・やり取り | 繋がった依頼の原票、Slack・メール・メモ（いまの communications） |
| 文書 | この対応で作った文書と送付の状態（`documents.matter_id`） |
| 作業 | チェックリスト（`MatterTasks.tsx`） |

外すタブ：台帳・束・条件・実績・支払・取引・グラフ。どれも台帳の画面に同じもの（またはより良いもの）がある。

- 「文書を作る」は、デイリータスクの T12 の動線（種別ごとの手順で台帳の画面へ対応を持って行く）を対応全体に広げる。画面上の帯は「対応 MTR-… の文書を作っています」とする（`App.tsx` の `taskCtx` → `matterCtx`）。
- 作成フォームは 件名・軽微／通常・種別・担当・期日・相手先・依頼者メールにする。作品・事業区分・制作委託・親・進め方は「通常」のときだけ畳んで出す。

### 6.4 受付箱

振り分けの 2 択（軽微／大きい）は残す。どちらも対応を作り、違いは `scale` の初期値だけ。「既存の対応に繋ぐ」は両方で選べる。

## 7. 進め方（段階）

| 段 | 内容 | 利用者から見える変化 |
|---|---|---|
| 1 | §4.1・§4.2 を流す。サーバーは両方の形を読める（デイリーは light の対応から読む） | なし |
| 2 | 受付・工程・通知・メール下書き・文書の担当を対応に寄せる（§5） | 軽微にも MTR 番号が付く |
| 3 | 対応の一覧と詳細（§6）。メニューの付け替え、古い URL の転送 | 画面が変わる |
| 4 | §4.3 の片付け。使わなくなったルートとコンポーネントを消す | なし |

段 1〜2 は 1 本の PR にまとめ、段 3 と 4 はそれぞれ別の PR にする。各段で `flow.test.ts`・`flow-notice.test.ts`・受付の試験を通す。

## 8. 失うもの・気をつけること

- **MTR 番号が増える。** 検収書や計算書の依頼にも番号が付く。帳票に案件番号が出る文書（`{案件番号}`）は、軽微な対応でもいまの依頼番号ではなく MTR 番号になる。依頼者に見える番号が変わるので告知が要る。
- **案件グリッドと案件内の重複検査が無くなる。** 作品台帳の「条件ごと」と条件の重複検査（`conditions/duplicates.ts`）で代わりにする。案件単位でしか見つからない重複があるかは、段 3 の前に確かめる。
- **案件単位の書き出し（settled export・documents.zip）は文書タブに残す。** 条件単位の書き出しは台帳側に寄せる。
- **親子は新しく作れなくなる。** 「プロジェクト → 作品案件 → 補助の業務案件」の使い方をしている案件の件数を、移行前に数える。
- **工程の通知が 2 本から 1 本になる。** 冪等キー（`flow-notice:<案件>:<節目>`）が変わらないよう、軽微な対応の既存の通知記録は新しい対応 ID に読み替えて写す。

## 9. 未決事項（実装の前に決める）

1. **画面の呼び名。** 「対応」に変えるか、「案件」のまま意味だけ変えるか。おすすめは「対応」：意味が変わったことが伝わり、台帳との役割の違いが名前で分かる。表名（`matters`）は変えない。
2. **軽微な対応に MTR 番号を振るか（U8）。** 振らない場合は、メールの振り分けに依頼番号の枝が別に要る。
3. **親子をやめてよいか（U14）。** 使われていれば、関連（`matter_relations`）への置き換えを §4.2 に足す。
4. **`kind`・`document_style` をどこまで残すか（U13）。** 発注台帳の無い作品・その他の対応では、まだ工程の導出に要る。台帳に移すのは別の設計にする。
