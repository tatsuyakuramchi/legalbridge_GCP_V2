# V3 案件台帳：案件とデイリータスクを 1 つにまとめ、台帳への入口にする（設計案）

対象: `apps/legalbridge-v3`（v3 スキーマ）
状態: 段 1〜5 を実装（`infra/v3/271_matter_ledger.sql`〜`274_drop_light_duplicates.sql`、`server/matters/light.ts`・`light-sql.ts`・`ledger-service.ts`、`client/MatterLedger.tsx`）。デイリータスクの画面は案件台帳の詳細にまとめた。実装の記録は §11。
関連: `docs/v3-request-inbox.md`（受付箱 §6・§8・§10）、`docs/core-schema-redesign.md`（案件は制御であって所有ではない）、`docs/v3-outsourcing-orders.md`（発注台帳）、`client/LedgerHub.tsx`

## 0. 呼び名

| 呼び名 | 何を指すか | 実体 |
|---|---|---|
| **案件台帳** | 法務が抱えている仕事の一覧。受付箱から受けた依頼はすべてここに 1 行で載る。中身を進めるときはここから作品台帳・発注台帳を開く | 画面（`matters` の一覧と詳細） |
| **案件** | 案件台帳の 1 行。依頼を受けてから終わるまでの 1 件 | `v3.matters` の 1 行 |
| 軽微な案件／通常の案件 | 案件の大きさ。旧デイリータスクは軽微な案件になる | `matters.scale`（`light`／`full`） |
| 作業 | 案件の中のチェックリスト | `v3.tasks` |
| 作品台帳・発注台帳 | 中身の正本（権利・条件・許諾料／発注の欄・版・期限） | `works`＋`conditions`／`orders` |

「デイリータスク」という呼び名は無くす（軽微な案件と呼ぶ）。

## 1. なぜ変えるか

いまの案件（`v3.matters`）は、性質の違う 2 つの役割を兼ねている。

| 役割 | 中身 | いまの持ち主 |
|---|---|---|
| A. 仕事を追う単位 | 依頼から完了まで追う。担当・期日・状態、依頼者への連絡（Slack スレッド・DM、工程の通知）、やり取りの記録、メールの振り分け、Drive フォルダ、Backlog 課題、稟議の対象 | 案件とデイリータスク（`tasks`）の 2 本立て |
| B. 中身のまとまり | 条件・束・実績・支払・取引・グラフ・案件グリッド・案件内の重複検査 | 案件の画面。実体はすでに台帳の側 |

B はもう台帳が持っている。

- 発注台帳（`v3.orders`）は独自の状態・明細・欄・出来事・版を持ち、案件の工程も台帳から導いている（`docs/v3-outsourcing-orders.md`）。
- 作品台帳（`works`＋条件）は、権利の上限を案件をまたいで計算する。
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

> **依頼 → 案件台帳 → 作品台帳・発注台帳。** 案件台帳は「誰が・いつまでに・どこまで進めたか・依頼者に何を伝えたか」だけを持つ。中身は 2 つの台帳に置く。

1. **案件とデイリータスクを、案件台帳の 1 行（案件）にまとめる。** 大きさは案件の属性（`scale`：軽微／通常）で表す。軽微と通常の切り替えは列を書き換えるだけで、行は移さない。
2. **案件は中身を持たない。** 案件の詳細から中身のタブ（台帳・束・条件・実績・支払・取引・グラフ）を外す。代わりに「関係する台帳」（作品台帳・発注台帳）へのリンクと、台帳から導いた工程を出す。
3. **`tasks` は案件の中の作業（チェックリスト）に戻す。** `matter_id` はまた必須にする。

物理的な表は `v3.matters` を使い続ける。`matter_id` は約 60 ファイルで参照されている。メールの振り分け、やり取りの記録、Slack スレッド、Drive、稟議、番号がすべて `matters` を前提にしているので、表を作り直すより `matters` に軽微な案件を入れる方が変更が小さい。

```
依頼 ─▶ 受付箱（振り分けだけ）
          ├─ 受け付ける ─▶ 案件台帳（1 行 = 案件。matters。scale = light | full）
          │                  ├─ 作業（tasks。チェックリスト）
          │                  ├─ やり取り（matter_communications）
          │                  └─ 関係する台帳（matter_links で参照）
          │                         ├─ 作品台帳（works ＋ conditions）… ほかの案件とも共有
          │                         ├─ 発注台帳（orders）
          │                         └─ 単発の条件・文書
          └─ 保留／重複／対象外
```

## 3. 作品台帳と発注台帳は 1 つの表にしない

案件台帳は、2 つの台帳を 1 つにまとめた表ではない。2 つを開く入口である。2 つの台帳は軸と寿命が違い、関係は多対多なので、1 つの表にはできない。

| | 作品台帳 | 発注台帳 |
|---|---|---|
| 軸 | 作品 1 つ | 相手先 1 社との 1 回の発注 |
| 中身 | 権利・許諾の上限・原作と派生の関係・版・クレジット・許諾料と分配 | 欄の値・未定事項・経過・発行した版（発注書は台帳の写し） |
| 寿命 | 作品が続くかぎり | 発注から支払まで |
| 相手先 | 何社も（取得・許諾・制作委託） | 1 社 |

- 1 つの作品に、何本もの発注と許諾がぶら下がる（挿絵の制作委託 3 人分、繁体字許諾、グッズ許諾…）。
- 1 本の発注の中で、作品が明細ごとに違うことがある（明細 → 条件 → 作品）。作品の無い業務委託もある。

作品を軸に 1 つにすると、1 本の発注が複数の台帳に割れ、「発注書は 1 台帳の写し」が成り立たない。発注を軸にすると、作品ごとの許諾の上限や許諾料が台帳をまたがないと出せない。これは `core-schema-redesign.md` が「案件は所有しない」と決めた理由と同じである。

## 4. 決めること（案）

| # | 決定 |
|---|---|
| U1 | 案件は `v3.matters` の 1 行。デイリータスクも案件の 1 行にする。`scale` に `light`（軽微）か `full`（通常）を入れる |
| U2 | 受付箱の「受け付ける」は、必ず案件を作るか既存の案件に繋ぐ。`handling='direct'` は廃止する。振り分けフォームの「軽微／大きい」は `scale` の初期値になるだけ |
| U3 | 「案件に移す」は「通常にする」（`scale` を `full` に変える）になる。逆向きの「軽微にする」も同じ操作で行う。行も番号も変わらない |
| U4 | 状態は 1 本にする：未着手 `todo`／作業中 `doing`／待ち `waiting`／停滞 `blocked`／完了 `done`／取消 `canceled`。待ちは相手の返事や支払を待っていること、停滞は理由がある詰まり（`blocked_reason` 必須）を表す |
| U5 | 軽微な案件の種別（`purpose`：inspection / royalty / template / other）は `matters.purpose` に移す。通常の案件は空でよい |
| U6 | 繋ぎは `matter_links` に一本化する。`intake_request_links` の条件・文書は `matter_links`（relation=`origin`）に写す。作品台帳は `target_type='work'`、発注台帳は対象の条件（relation=`covers`）と台帳の `orders.matter_id` で繋ぐ（いまと同じ） |
| U7 | 工程は 1 つの関数で導く。①発注台帳が繋がっていれば台帳の工程、②軽微なら purpose の工程（受付→作成→送付→支払予定→支払）、③それ以外は kind・document_style の工程（いまの `flow.ts`）。①が最優先 |
| U8 | 番号は軽微な案件にも `MTR-…` を振る。メールの振り分け（スレッド → 案件番号 → 文書番号 → 発注番号）が軽微な案件にもそのまま効く。依頼番号 `REQ-…` は受付箱の番号として残す |
| U9 | 依頼者への連絡は、案件のスレッド → 依頼の DM スレッド → 依頼者の DM の順に送る。軽微な案件でも、送った記録は `matter_communications` に残す |
| U10 | Drive フォルダと Backlog 課題は、通常の案件だけ自動で作る。軽微な案件では「作る」ボタンで手で作る |
| U11 | 自動完了（T5）は案件に対して行う。支払まで済んだ軽微な案件を `done` にする。通常の案件は人が完了にする（いまと同じ） |
| U12 | 文書の当社担当（T10）は 人が選んだ担当 → 案件の担当 の 2 段にする。作業の担当を見る経路は無くす |
| U13 | `kind`・`document_style` は通常の案件でだけ使う。発注台帳が繋がった案件では表示しない（台帳の `style` が優先） |
| U14 | 親子（`parent_id`）は新規では使わない（既存の親子は表示だけ残す）。まとまりは作品台帳が自然に作る。関連（`matter_relations`）と統合（merge）は残す |

## 5. データ（A-2xx 案）

### 5.1 追加（流しても何も壊れない）

```sql
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS scale text NOT NULL DEFAULT 'full';
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS purpose text;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS done_at timestamptz;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS done_by text;
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS slack_dm_thread_ts text;   -- 依頼の DM スレッドを引き継ぐ
ALTER TABLE v3.matters ADD COLUMN IF NOT EXISTS from_task_id bigint;       -- 移行の印（戻すとき用）
-- CHECK: scale IN ('light','full')
-- CHECK: purpose IS NULL OR purpose IN ('inspection','royalty','template','other')
-- status に todo / doing を足す（open は doing に読み替えて残す → §5.3 で消す）
-- kind は light では 'single' を入れておく（NOT NULL のため）。表示はしない
```

`v_deadlines` は案件と作業だけを見る形に組み直す（デイリータスクの枝を消す）。

### 5.2 移行（1 回だけ。冪等）

1. デイリータスク（`tasks.matter_id IS NULL AND request_id IS NOT NULL`）ごとに、案件を 1 行起こす。
   - `scale='light'`、`purpose`、`title`、`owner_staff_id ← assignee_staff_id`、`due_on ← due_at`、`counterparty_id`・`requester_*` は元の依頼から取る。
   - 状態：todo→todo、doing→doing、blocked→waiting、done→done（`done_at`・`done_by` も写す）。
   - `slack_dm_thread_ts ← intake_requests.slack_thread_ts`、`from_task_id ← tasks.id`。
   - `matter_no` を採番する（`MATTER_NUMBER`）。
2. その `tasks` 行の `matter_id` に新しい案件を入れる。行は案件の中の作業 1 件として残る。
3. `intake_request_links` を `matter_links`（`target_type` は condition / document、relation=`origin`）に写す。
4. 元の依頼は `matter_id` を埋め、`handling='matter'` にする。
5. 既存の案件は `scale='full'`。状態の open は doing に読み替える。

### 5.3 片付け（画面とサーバーが新しい形だけを使うようになってから）

- `tasks.matter_id` を NOT NULL に戻し、`tasks_owner_chk` を外す。`tasks.purpose` を落とす。
- `tasks.request_id` を落とす（案件と依頼は `intake_requests.matter_id` で繋がっている）。
- `intake_requests.handling` の `direct` と `intake_requests_accepted_chk` の緩和を戻す（受付済なら `matter_id` 必須）。
- `intake_request_links` は読み取り専用で 1 リリース残し、その後に落とす。
- `matters.status` の `open` を CHECK から外す。

戻し方：§5.3 の前なら、`from_task_id` のある案件を消して `tasks.matter_id` を空に戻せば、元の形に戻る。

## 6. サーバー

| 場所 | 変更 |
|---|---|
| `intake/request-service.ts` | `accept(mode: "direct")` は `openMatter({ scale: "light", purpose })` を呼ぶ。`connectRequestToMatter` は全経路で共用する |
| `tasks/write-service.ts` | 「案件に移す」（`/tasks/:id/move`）は廃止し、`PATCH /matters/:id { scale }` にする。作業の状態変更は残す |
| `tasks/repository.ts` | デイリータスクの一覧は案件台帳の一覧（`matters`、`scale` で絞る）に移す |
| `matters/repository.ts` | 案件台帳の一覧：札・絞り込み（§7.2）と、各行の「関係する台帳」（作品・発注台帳の番号と状態）をまとめて返す |
| `matters/flow.ts` | `FlowFacts` に `scale`・`purpose`・`orderLedger` を足し、U7 の順で工程を選ぶ。`intake/progress-notice.ts` の purpose の工程はここに移す |
| `matters/flow-notice.ts` ＋ `intake/progress-notice.ts` | 1 本にまとめる。送り先は U9、自動完了は U11 |
| `documents/mail-draft.ts`・`issue-service.ts` | 依頼と作業から取る枝（T9・T10 の task 経路）を消し、案件から取る |
| `matters/write-service.ts` | `openMatter` が `scale`・`purpose` を受ける。light では kind の必須検査と Drive・Backlog の自動作成を飛ばす |
| `matters/grid-service.ts`・`graph-service.ts`・`drift-service.ts`・`contract-band.ts` | 案件台帳の画面からは呼ばない（§7）。作品台帳・発注台帳の画面で使っているものは残す |
| `routes.ts` | `/tasks?tab=…`（デイリー）は `/matters?scale=light&tab=…` に転送する。`/matters/:id/grid` などの中身のルートは、台帳の画面が使う分だけ残す |

## 7. 画面

### 7.1 メニュー

メニューの組み直し（`docs/v3-navigation-reorg.md`）で、案件台帳を「受ける」の見出しの下の項目にする（ホームの次）。作品台帳・発注台帳は「台帳」の見出しの下に、それぞれ項目として並べる。デイリータスクのタブは、段 3 で案件台帳にまとめるまで「案件台帳›軽微な案件」として残す。

古い URL（`#/daily`・`#/matters`）は案件台帳に転送する（`docs/navigation.md` §2「画面と URL は変えない」に合わせる）。`LedgerHub.tsx` の文言は「案件台帳から入り、中身は作品台帳・発注台帳で進める」に改める。

### 7.2 案件台帳の一覧（`DailyTasksWorkspace.tsx` を土台に作る）

- 札：未着手／作業中／待ち／停滞／期限切れ／この 7 日の完了。
- 絞り込み：担当、軽微／通常、種別（purpose）、取引先、作品。
- 列：番号・期日・件名・種別・取引先・担当・状態・工程（いまの段）・**関係する台帳**（作品台帳・発注台帳の番号。押すとその台帳を開く）。

### 7.3 案件の詳細（`MattersWorkspace.tsx` を作り直す）

タブは 10 個から 4 個にする。

| タブ | 中身 |
|---|---|
| 概要 | 工程バー（U7）と次にやること、担当・期日・状態、**関係する台帳**（作品台帳・発注台帳・単発の条件のカード。押すとその台帳を開く。「作品台帳を繋ぐ」「発注台帳を作る」もここ）、関連する案件 |
| 依頼・やり取り | 繋がった依頼の原票、Slack・メール・メモ（いまの communications） |
| 文書 | この案件で作った文書と送付の状態（`documents.matter_id`） |
| 作業 | チェックリスト（`MatterTasks.tsx`） |

外すタブ：台帳・束・条件・実績・支払・取引・グラフ。どれも作品台帳・発注台帳の画面に同じもの（またはより良いもの）がある。

- 「文書を作る」は、デイリータスクの T12 の動線（種別ごとの手順で台帳の画面へ案件を持って行く）を、すべての案件に広げる。画面上の帯は「案件 MTR-… の文書を作っています」とする（`App.tsx` の `taskCtx` → `matterCtx`）。
- 作成フォームは 件名・軽微／通常・種別・担当・期日・相手先・依頼者メールにする。作品・事業区分・制作委託・親・進め方は「通常」のときだけ畳んで出す。

### 7.4 受付箱

振り分けの 2 択（軽微／大きい）は残す。どちらも案件台帳に 1 行を作り、違いは `scale` の初期値だけ。「既存の案件に繋ぐ」は両方で選べる。

## 8. 進め方（段階）

| 段 | 内容 | 利用者から見える変化 |
|---|---|---|
| 1 | §5.1・§5.2 を流す。サーバーは両方の形を読める（デイリーは軽微な案件から読む） | なし |
| 2 | 受付・工程・通知・メール下書き・文書の担当を案件に寄せる（§6） | 軽微な案件にも MTR 番号が付く |
| 3 | 案件台帳の一覧と詳細（§7）。メニューの付け替え、古い URL の転送 | 画面が変わる |
| 4 | §5.3 の片付け（作業は必ず案件の中。§11.2）。使わなくなった分岐を消す | 移行分を通常にすると MTR 番号が付く |
| 5 | 軽微な案件の仕組みを依頼・作業の列から案件に移し、§5.3 の残り（依頼側の列・`intake_request_links`・デイリーの画面）を落とす | 作業の画面が案件台帳の詳細にまとまる |

段 1〜2 は 1 本の PR にまとめ、段 3 と 4 はそれぞれ別の PR にする。各段で `flow.test.ts`・`flow-notice.test.ts`・受付の試験を通す。

## 9. 失うもの・気をつけること

- **MTR 番号が増える。** 検収書や計算書の依頼にも番号が付く。帳票に案件番号が出る文書（`{案件番号}`）は、軽微な案件でもいまの依頼番号ではなく MTR 番号になる。依頼者に見える番号が変わるので告知が要る。
- **案件グリッドと案件内の重複検査が無くなる。** 作品台帳の「条件ごと」と条件の重複検査（`conditions/duplicates.ts`）で代わりにする。案件単位でしか見つからない重複があるかは、段 3 の前に確かめる。
- **案件単位の書き出し（settled export・documents.zip）は文書タブに残す。** 条件単位の書き出しは台帳側に寄せる。
- **親子は新しく作れなくなる。** 「プロジェクト → 作品案件 → 補助の業務案件」の使い方をしている案件の件数を、移行前に数える。
- **工程の通知が 2 本から 1 本になる。** 冪等キー（`flow-notice:<案件>:<節目>`）が変わらないよう、軽微な案件の既存の通知記録は新しい案件 ID に読み替えて写す。

## 10. 未決事項（実装の前に決める）

1. **軽微な案件に MTR 番号を振るか（U8）。** 振らない場合は、メールの振り分けに依頼番号の枝が別に要る。
2. **親子をやめてよいか（U14）。** 使われていれば、関連（`matter_relations`）への置き換えを §5.2 に足す。
3. **`kind`・`document_style` をどこまで残すか（U13）。** 発注台帳の無い作品・その他の案件では、まだ工程の導出に要る。台帳に移すのは別の設計にする。

## 11. 実装の記録

### 11.1 段 1〜3

決めたこと（§10 の仮の答え）:

- **MTR 番号**：移行で作る軽微な案件は番号なし（`matter_no` NULL）。一覧は依頼番号を出す。受付箱から新しく受けた軽微な案件には MTR を振る。
- **親子**：触らない（作る画面を出さないだけ）。従来の案件の画面には残る。
- **`kind`**：残す。軽微な案件は依頼の種別（`purpose`）から決める（検収書・計算書 → `outsourcing`、他 → `single`）。

| 段 | 入れたもの |
|---|---|
| 1 | `271_matter_ledger.sql`：`matters` に `scale`・`purpose`・`done_at`・`done_by`・`from_task_id`。状態に `todo`（未着手）を足す。案件に属さないデイリータスク 1 件ごとに軽微な案件を 1 件立て、タスクと依頼を繋ぐ。冪等。戻しは `271_matter_ledger_rollback.sql` |
| 2 | 受付箱の「その場で済ませる」は軽微な案件を立てる（`ensureLightMatter`）。作業と案件の状態は双方向に写す（`syncLightFromTask`／`syncTaskFromLight`）。デイリーの抽出は `dailyTaskSql`（案件なし、または軽微な案件）。工程の通知（`flow-notice`）は通常の案件だけ。「案件へ移す」は軽微な案件を通常に格上げ（新規）か、既存の案件へ統合する。`PATCH /matters/:id/scale` |
| 3 | `GET /matter-ledger`（状態・大きさ・担当・語で絞る、件数つき）、`/matter-ledger/stages`、`/matter-ledger/:id`。画面は `MatterLedger.tsx`：状態のカード・大きさ・担当・検索、工程の段、関係する台帳。詳細は 概要／依頼・やり取り／文書／作業 の 4 タブ。条件・実績・支払・統合・Drive は「詳しい画面」（従来の `MattersWorkspace`）に残す |

本番に流す順：`271_matter_ledger.sql` → アプリの配備。271 を流したあと古いアプリのままだと、デイリーの一覧が空に見える（古い抽出は案件に繋がったタスクを除くため）。271 とアプリの配備は続けて行う。新しいアプリは `scale` 列が無ければ従来どおり動く（`hasScale`）。

### 11.2 段 4（片付け）

入れたもの：

- `272_tasks_in_matters.sql`：`tasks.matter_id` を NOT NULL にし、`tasks_owner_chk` を外す。`tasks_daily_idx`（`matter_id IS NULL` の部分索引）を `tasks_request_status_idx`（依頼から起こした作業）に替える。案件に入っていない作業が残っていれば止まる（そのときは 271 をもう一度流す）。戻しは `272_tasks_in_matters_rollback.sql`（271 を戻す前に流す）。
- `004_amend.sql`（A-064）：catchup で 272 の後にもう一度流れるので、`tasks_request_status_idx` があれば `matter_id` の NOT NULL を外さず、`tasks_owner_chk`・`tasks_daily_idx` も作らない。`004_amend_studio.sql` は作り直した。
- 受付箱の「軽微」：軽微な案件を先に立て、作業はその案件の中に作る（`ensureLightMatter` は依頼から引く）。
- 271 の前の環境のための分岐（`hasScale`）を消した。デイリーの抽出（`dailyTaskSql`）は「依頼の作業で、軽微な案件に入っているもの」だけ。
- 「案件に移す」（`/tasks/:id/move`）：作業は必ず軽微な案件に入っているので、新規は「その案件を通常にする」、既存は「移した先に統合する」だけになった。案件を新しく立てる枝を消した。移行で起こした番号の無い案件は、通常にするときに MTR 番号を振る（`PATCH /matters/:id/scale` も同じ）。

本番に流す順：アプリの配備 → `272_tasks_in_matters.sql`（catchup にも入っている）。新しいアプリは 271 が当たっていれば 272 の前後どちらでも動く。古いアプリは受付で作業を先に（案件なしで）作るので、272 の後では「軽微」の受付が失敗する。272 を先に流さないこと。

§5.3 のうち、やらなかったこと（段 5 に回す。どうしたかは §11.3）：

| 項目 | やらない理由 |
|---|---|
| `tasks.request_id`・`tasks.purpose` を落とす | 軽微な案件の仕組み（依頼の種別・依頼に繋いだ条件と文書・依頼者への DM・進み具合・作業テーブルの文脈）がこの 2 列で動いている。サーバーの 19 ファイルが読む。落とすには、これらを `matters.purpose` と `intake_requests.matter_id` から引くように書き換えるのが先 |
| `intake_requests.handling = 'direct'` と `intake_requests_accepted_chk` の緩和を戻す | `direct` は「デイリーの仕組みで進める依頼」の印としてまだ使っている（約 50 か所）。受付済みの依頼は 272 の後はすべて `matter_id` を持つので、CHECK を締めるのは `handling` をやめるのと同時にする |
| `intake_request_links` を読み取り専用にして落とす | 依頼に繋いだ条件・文書の正本のまま（12 ファイル）。`matter_links` に移すのが先 |
| `matters.status` の `open` を CHECK から外す | 実装で `open` を「作業中」として残すことにした（§0・段 1）。外さない |
| デイリーの画面（`DailyTasksWorkspace.tsx`）を消す | 案件台帳の「軽微な案件の作業」タブと「作業の画面で開く」の行き先。条件・回・文書・返信を扱う画面は、まだ案件台帳の詳細に無い |

### 11.3 段 5（二重に持っていたものを落とす）

軽微な案件は「依頼・種別・扱い」を案件と作業・依頼の両方に持っていた。案件の側だけにした。

| 前 | 後 |
|---|---|
| `tasks.request_id`（作業の元の依頼） | `matters.origin_request_id`（この案件を起こした依頼。一意）＋ `tasks.task_type = 'request'`（依頼の作業の印） |
| `tasks.purpose`（依頼の種別） | `matters.purpose` |
| `intake_requests.handling`（direct / matter） | 案件の `scale` から導く：受付済で、案件が軽微なら direct、通常なら matter（`light-sql.ts` の `handlingSql`）。受付済の CHECK は「案件がある」だけ（`intake_requests_accepted_matter_chk`） |
| 案件台帳の「軽微な案件の作業」タブ（`DailyTasksWorkspace` の一覧） | 案件台帳の詳細の「作業」タブに、依頼の作業（状態・期日・メモ・依頼の条件・回・文書・返信・案件に移す）をそのまま出す（`DailyTaskDetail`）。軽微な案件は開くと「作業」タブから。ホームの札「軽微な案件」・旧 `#/daily` の URL は案件台帳（軽微で絞る／その作業の案件）へ。ほかの画面から作業への飛び先は `GET /tasks/:id/matter` で案件を引いて開く |

SQL の部品は `server/matters/light-sql.ts`（import を持たない）にまとめた：`dailyTaskSql`（軽微な案件の依頼の作業）・`lightRequestSql`（軽微な案件の依頼）・`handlingSql`・`requestTaskJoin`（依頼 → 案件 → 依頼の作業）。

**やらなかったこと**：`intake_request_links`（依頼に繋いだ条件・文書）は `matter_links` に移さない。依頼の原票の繋ぎとして残す。`matter_links` に入れると軽微な案件も条件の持ち主に見え、文書を作るときの案件の引き当て（`issue-service` の `matterOfConditions`）が 2 件になって文書の文脈が変わる。軽微な案件の条件・文書は、案件の `origin_request_id` から依頼を引いて読む。

入れたもの：

- `273_matter_origin_request.sql`：`matters.origin_request_id`（一意の部分索引）。`tasks.request_id` から `task_type='request'` と `origin_request_id` を、`tasks.purpose` から `matters.purpose` を埋める。冪等。戻しは `273_matter_origin_request_rollback.sql`（274 の前だけ）。
- `274_drop_light_duplicates.sql`：`tasks.request_id`・`tasks.purpose`・`intake_requests.handling` と、それに付いた CHECK・索引（`tasks_request_uidx`・`tasks_purpose_chk`・`intake_requests_handling_chk`・`intake_requests_direct_idx`）を落とす。`v_deadlines` の作業の行は案件の元の依頼から依頼番号を引く。`tasks_request_status_idx`（272 の印）は `request_id` の部分索引だったので列と一緒に消える。`task_type = 'request'` で張り直す。戻せない。
- `004_amend.sql`：catchup で 274 の後にもう一度流れるので、`intake_requests_accepted_matter_chk` があれば A-058 の `handling` と A-064 の `request_id`・`purpose`（列・CHECK・索引・移行の INSERT）を作り直さない。`v_deadlines` は `matters.origin_request_id` を見る（列だけ先に足す）。確かめの件数も 274 の後の形にした。`271`（移行の INSERT・UPDATE）は `tasks.request_id` があるときだけ流す。`272` の索引は `task_type = 'request'` で張る（`request_id` で張った古いものは張り替える）。

本番に流す順：`273_matter_origin_request.sql` → アプリの配備（段 5）→ `274_drop_light_duplicates.sql`。新しいアプリは 273 が当たっていれば 274 の前後どちらでも動く。古いアプリは落とす列を読むので、274 を先に流さないこと。

- 273 は catchup_schema.sql に入っている。デプロイ（Cloud Build の migrate。配備の前）とローカルの `ops upgrade` で流れる。
- 274 は catchup にも deploy-migrations.txt にも入れない。migrate はアプリの配備より前に走るので、入れると古いアプリが動いている間に列が消える。段 5 のアプリが出てから手で流す。次の段でアプリが古い列を一切読まないことが確かになったら、catchup に入れてよい。
- 271 以前の作りから catchup ＋ 274 ＋ catchup を流して、軽微な案件が元の依頼を持ち、`matter_id` が NOT NULL のままであることを確かめた。

## 12. 案件の完了は台帳から決まる

案件は人が「完了」を押すものではなく、関係する台帳の支払と契約から決まる（`server/matters/settlement-service.ts`）。見るのは**案件に繋いだ条件**だけ（案件の繋ぎ・依頼の繋ぎ・案件の発注台帳の行。改訂の系列は今の版で見る）。作品に付いたほかの案件の条件は見ない。

| 単位 | 支払完了 | 継続 | 進行中（未了） |
|---|---|---|---|
| 条件 1 本 | 払い切り・完了扱い・過去分（`conditions/settlement.ts` の `isSettled`） | 回が続く支払で、契約を締結済み | それ以外 |
| 発注台帳・作品台帳 | 案件の条件がすべて支払完了 | 支払完了と継続だけ（継続が 1 本以上） | 未了が 1 本でもある |
| 案件 | 台帳がすべて支払完了 | 台帳が支払完了か継続（「完了・継続」） | 未了がある。条件が 1 本も無ければ判定しない（人が完了にする） |

- **回が続く支払**：決済の型が「期間で決まる」「回数無制限」。型が空なら 料率・定期課金・額の決まらない単価。「一回きり」「回数固定」は払い切って終わる。
- **契約の締結**：条件の合意（`agreements`）が締結済みか、条件が載った発注台帳を発行済み（基本契約なし＝発注書の約款で取引する発注も、発注書の発行で締結とみなす）。
- **いつ完了にするか**：日次の点検（`jobs/daily.ts`）と、支払を「支払済み」にしたとき（`payments/service.ts` の `markPaid`。失敗しても支払の記録は残す）。今すぐ見直すなら `POST /matter-ledger/settle`（`ids` を渡せばその案件だけ）。
- **完了にする案件**：通常の案件で、完了・中止・停滞でなく、子の案件が開いていないもの。済んでいても開けておきたい案件は、理由を書いて「停滞」にする。軽微な案件は依頼の工程で完了する（今まで通り）。
- **戻す**：この仕組みが完了にした案件（`done_by = system:matter-settlement`）に未了の条件が増えたら、作業中に戻す。人が完了にした案件は戻さない。
- **発注台帳**：案件の発注台帳（`orders.matter_id`）は、案件の条件がすべて支払完了なら「支払まで済み（closed）」にし、未了に戻れば発行済みに戻す。継続の台帳は発行済みのまま（回は支払文書処理で回す）。
- **人が完了にするとき**：台帳から支払完了・継続と決まっていれば、付帯する契約が生きていても完了にできる（以前は契約が終わるまで止めていた）。決まっていなければ今まで通り。
- **記録**：`matters.settlement`（275。`paid`／`continuing`。人が完了にした案件は、台帳から決まっていればその根拠、決まっていなければ空）。操作記録は `matter.settle`・`matter.unsettle`・`order.settle`・`order.unsettle`。
- **画面**：案件台帳に「継続」の札（完了・継続の案件。期間で区切らない）。行の状態は「完了・継続」。詳細の概要に「完了の条件」（決着と、未了の条件と理由）、関係する台帳に台帳ごとの決着。工程の「継続」は、台帳から決まっていれば済。

本番に流す順：`275_matter_settlement.sql`（列を足すだけ。catchup にも入っている。デプロイの migrate で流れる）→ アプリの配備。配備した日の日次の点検で、すでに支払が済んでいる案件がまとめて完了になる（`matter.settle` の操作記録で追える）。先に `POST /matter-ledger/settle` を流して確かめてもよい。


## 13. 案件の段階と支払の札

§12 の「完了・継続」は、締結した後の案件が「終わったのか続いているのか」読めなかった。締結の後は **取引中** と呼び、支払は札で見張る。継続の支払がある案件は契約期間が終わってから完了にする。段階も札も保存しない（記録から導く。`server/matters/phase.ts`・`server/matters/money-watch.ts`）。

| 段階 | いつ | 一覧 |
|---|---|---|
| 受付 | 状態が未着手で、締結に向けた動きがまだ | 要対応 |
| 準備中 | 担当が動いている。条件・文書を作っている | 要対応 |
| 締結待ち | 締結していない条件があり、文書を決定した（送った）か、条件の合意が交渉中 | 要対応 |
| 取引中 | 案件の条件がすべて締結済み（または支払完了） | 取引中。下の札が出たら要対応にも |
| 完了 | 状態が完了（台帳から決まるか、人が完了にした） | 完了（この 30 日） |
| 中止 | 状態が取消 | 中止（この 30 日） |

- 待ち・停滞は段階ではなく**印**（状態 `waiting`・`blocked`）。取引中でも停滞なら要対応に出す。
- 軽微な案件は締結が無いので 受付 → 準備中 → 完了。
- 段階は手で変えない。状態（未着手・作業中・待ち・停滞・完了）は今まで通り人が変えられる。
- 案件の期日は法務の作業（締結まで）の期日。取引中になったら役目を終えたので、一覧に出さず、期限切れにも今日やることにも出さない（お金は札で見る）。取引中でない案件の期日切れは今まで通り赤で出す。

**支払の札**（取引中の案件。案件に繋いだ条件の系列に割り当てた支払と、条件の実績から）

| 札 | 付く条件 | 要対応 |
|---|---|---|
| 支払の期日超過 | 立てた・承認済みの支払で、期日が今日より前 | 戻す（今日やることには支払の期限として出る） |
| 検収済み・未払 | 実績の額が、支払に割り当てた額（取消を除く）を上回る | 戻す（今日やることにも出す。`DeskService` の `money`） |
| 今月の支払 | 未払の支払で、期日が今日から月末まで | 戻さない |
| 次の回 | 未払の支払で、いちばん近い期日 | 戻さない |

支払を済みにするのはお金の画面。案件台帳は見るだけで、札の理由（どの支払か・いつ検収したか）と「お金の画面で開く」を出す。

**完了の条件の変更（§12 を置き換える）**

- 条件 1 本に **期間終了** を足す：回が続く支払で締結済み、契約期間が終わり（条件の期間。自動更新を数える。条件に期間が無ければ合意の満了・解除、自動更新しない合意の満了日）、未払の支払も検収済み・未払も残っていない。
- 回が続く支払は額で「払い切り」にしない（定額は 1 回分の額なので、1 回払っただけで済にしない）。済むのは人が閉じたとき（完了扱い・過去分）か期間終了。
- 台帳・案件：未了が 1 本でも → 進行中、継続が混じる → 継続（案件は**取引中のまま**）、期間終了が混じる → 期間終了、すべて払い切り → 支払完了。案件は **支払完了か期間終了で完了**。
- 案件の発注台帳は、支払完了か期間終了で「支払まで済み（closed）」。
- 人が完了にするとき、付帯する契約が生きていても完了にできるのは支払完了・期間終了のときだけ（継続では止める）。
- `matters.settlement` は `paid`／`ended`（276）。`continuing` は CHECK に残す（275 の頃の名残）。

**画面**：案件台帳の札は 要対応（開いたときの既定）・取引中・完了・中止。行は 段階・印・支払の札・札の理由（取引中で札が無ければ空）。詳細は段階の帯、取引中なら「お金の見張り」（期日超過・検収済み・未払・今月の支払・支払済み、支払の一覧）、「完了になる条件」。API の `status` は `attention`・`trading`・`done`・`canceled` を足した（`todo`〜`late`・`continuing` も受ける。`continuing` は取引中と同じ）。

本番に流す順：`276_matter_trading.sql`（CHECK を広げ、275 の頃に台帳の点検が「完了・継続」にした案件を作業中に戻す＝取引中になる。人が完了にした案件は触らない。catchup にも入っている。デプロイの migrate で流れる）→ アプリの配備。276 を先に流しても古いアプリは動く（`continuing` を CHECK に残したので、配備までの間に古い点検がまた「完了・継続」にしても落ちない。その場合は配備後の日次の点検で取引中に戻る）。
