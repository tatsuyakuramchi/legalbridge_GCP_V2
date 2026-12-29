# 棚卸し：いまの表・画面・ひな形を 4 つの台帳に仕分ける

状態: 検討の材料。2026-12-29
関連: `docs/v4-role-split-concept.md`（法務と事業部を分ける設計案）
出どころ: `infra/gcp/sql`・`infra/v3` の `CREATE TABLE` と `REFERENCES`（v3 の表 77）、`apps/legalbridge-v3/src/client/nav.ts`、`infra/v3/templates`。
列が空でよいか・実際に何件入っているかは見ていない（本番のデータはここから見えない）。

## 1. 表の仕分け（v3 の 77 表）

| 置き場所 | 表の数 | 表 |
|---|---|---|
| **取引先台帳** | 10 | `parties`・`party_contacts`・`party_bank_accounts`・`party_shareholdings`・`officers`・`officer_roles`・`staff`・`event_stores`・`event_store_judges`・`event_judge_settings` |
| **契約台帳（文書）** | 19 | 契約：`agreements`・`agreement_versions`・`agreement_successions`・`term_events`・`intl_license_terms`・`intl_license_works` ／ 文書：`documents`・`document_pdfs`・`document_roles`・`document_parties`・`document_conditions`・`document_batches`・`document_sequences`・`document_templates`・`document_template_versions`・`pub_collected_list_versions` ／ 稟議：`ringi`・`ringi_links`・`ringi_related_party` |
| **作品台帳** | 6 | `works`・`work_credits`・`work_editions`・`work_lineage`・`work_parts`・`ebook_work_codes` |
| **発注台帳** | 5 | `orders`・`order_lines`・`order_fields`・`order_events`・`order_mail_candidates` |
| 条件（明細） | 12 | `conditions`・`condition_scopes`・`condition_schedules`・`condition_shares`・`condition_fee_covers`・`condition_events`・`condition_settlements`・`condition_series_options`・`production_plans`・`out_release_reports`・`pub_lump_installments`・`periodic_line_settings` |
| お金 | 6 | `statements`・`statement_lines`・`payments`・`payment_allocations`・`royalty_expected_lines`・`royalty_round_skips` |
| 流れ（案件・依頼） | 10 | `matters`・`matter_links`・`matter_relations`・`matter_communications`・`tasks`・`intake_requests`・`intake_request_links`・`requester_uploads`・`notifications`・`notification_reads` |
| 共通・手入れ | 9 | `audit_events`・`data_quality_issues`・`dispatch_outbox`・`settings`・`snippets`・`text_snippets`・`condition_holder_190_*`（控え 3 表） |

4 つの台帳に素直に入るのは 40 表。残り 37 表のうち、置き場所を決める必要があるのは **条件（12）・お金（6）・流れ（10）** の 28 表。

置き場所に迷うもの：`staff`（社内の担当者。取引先ではない）、`event_*`（店舗イベントの審判。取引先の付属か別か）、
`document_templates`（ひな形。台帳ではなく設定）、`ringi`（契約の付属か、独立か）。

## 2. 表のつながり（どの表がどの台帳を指すか）

```
取引先 ◀── 契約 ◀── 条件 ──▶ 作品
   ▲         ▲        ▲
   │         │        └── 発注の明細（order_lines）──▶ 発注 ──▶ 契約・取引先・案件
   │         └── 文書 ──▶ 発注・案件
   └── 計算書・支払（お金）──▶ 条件
```

- **中心は「条件」**。`conditions` は 契約・取引先・作品 の 3 つを指し、発注とは `order_lines` でつながる。
  `conditions` を指す表は 16（明細の付属・計算書・支払の割り当て・発注の明細・文書との対応など）。お金はすべて条件にぶら下がる。
- **文書は 3 つを指す**。`documents` は 契約・発注・案件 を指す。契約と発注の両方に繋がる文書（発注書など）がありうる。
- **発注は 4 つを指す**。`orders` は 取引先・契約・文書・案件。基本契約の下の発注もあれば、契約の無い発注もある。
- **案件は 取引先・作品 を指す**。契約・発注・文書は、相手の側から案件を指す（`documents`・`orders`・`matter_links`）。
- **取引先はどこも指さない**（根）。**作品もどこも指さない**（根）。

読み取れること：4 つの台帳は「入口」で、台帳どうしを結んでいるのは条件である。
台帳を 4 つにしても、**条件をどの台帳の中で見せ・直すか**を決めないと、いまの「条件明細」の画面が 5 つ目の台帳として残る。

## 3. 画面の仕分け（いまのメニュー 9 項目・44 タブ）

| 置き場所 | いまのタブ |
|---|---|
| 取引先台帳 | 取引先ごと・取引先・取引先⇔基本契約（整理する） |
| 契約台帳（文書） | 契約・稟議・文書を作る・文書の一覧・まとめて作る・作品ごとの契約・まとめて送る・ひな形 |
| 作品台帳 | 作品台帳・権利処理マッピング |
| 発注台帳 | 発注台帳・発注書を CSV で |
| 条件（明細） | 取引条件の詳細・条件の点検 |
| お金 | 今月の締め・支払文書・入金・支払・残高・過去分を入れる・書き出す・金額の取り残し |
| 流れ | 業務マップ・受付箱・案件台帳・フロー監視 |
| 共通・手入れ | 横断点検・期限・データ品質・関連当事者・監査レポート・監査記録・送信照合・まとめて登録・更新・一括修正・片づけ・定型文・計算書の表示・外部連携・設定 |

「取引先⇔基本契約」「作品ごとの契約」「権利処理マッピング」は、2 つの台帳をまたいで見る画面（取引先×契約、作品×契約、作品×条件）。
4 台帳にすると、これらは台帳の中の「別の切り口」になる。

## 4. ひな形の仕分け（`infra/v3/templates` の 36 ファイル）

| 置き場所 | ひな形 |
|---|---|
| 契約台帳 | ライセンス（基本契約・個別条件書 v4/v5・変更合意・不更新通知・解除・再許諾の通知）、出版（条件書 v5・別紙・共著・収録・収録の条件書）、国際（基本・追補）、業務委託の基本契約、スポット条件書（国内・国際）、二次利用、報酬の変更 |
| 発注台帳 | 発注書（v3・r7、国際 v3・r7）、検収書（v2、国際）、業務完了通知 |
| お金 | 支払報告書、国際ライセンスの請求書 |
| 作品台帳 | 権利マトリクスの報告書 |

## 5. 同期の仕分け

| 向き | もの | 台帳 |
|---|---|---|
| DB → 一覧 | 取引先・契約・条件・作品・標準の範囲 | 取引先・契約・（条件）・作品 |
| 台帳 → DB | 売買基本契約 | 契約 |
| 台帳 → DB | ライセンス | 契約＋条件 |
| 台帳 → DB | 企画の発注書 | 発注＋条件 |

一覧の「条件」シートだけが、4 つの台帳のどれにも当たらない。ライセンスと発注書の取り込みは、どちらも条件を一緒に作る。

## 6. 新しい構造を決めるときの論点

1. **条件の持ち主**。案 A：契約の明細と発注の明細に分ける（条件は必ずどちらかの下。作品台帳は作品から引いて見せる）。
   案 B：条件を 5 つ目として残す（いまの形。台帳は 4 ＋ 条件）。案 A は見た目が 4 つに収まるが、契約の下にも発注の下にもある条件
   （基本契約の下の発注）をどちらで直すかを決める必要がある。
2. **お金の持ち主**。計算書・支払は条件にぶら下がる。月次の締めは契約と発注をまたぐので、台帳の中ではなく横断の画面として残すのが自然。
   事業部に見せるのは状態と日付だけ（`LB支払`）。
3. **契約と文書を 1 つにするか**。1 つにするなら「契約 1 行の下に書面（版・訂正版・通知書）」。契約に繋がらない文書（検収書・計算書・
   契約の無い発注書）は、発注かお金の側に置く決まりが要る。
4. **発注と契約の重なり**。発注書は「文書」でもあり、基本契約の下の「個別契約」でもある。発注台帳を独立させるなら、
   契約台帳には基本契約だけを出し、個別の発注は発注台帳で見る、と線を引く。
5. **案件**。台帳にするか、流れ（依頼から完了まで）として台帳の外に置くか。
6. **情報の制御の単位**。台帳ごとに「事業部に出す列」「作成ツールが書く列」「法務だけが直す列」を決める。取引先の振込先・個人の住所、
   契約の料率、作品の権利関係が、出す・出さないの分かれ目になる。
7. **表は変えるか**。画面と同期の決まりだけを 4 台帳にそろえる（表はそのまま）か、条件の親を 1 つに絞るなど表も変えるか。
