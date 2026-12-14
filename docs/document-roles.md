# 文書の役割（何のための文書か）

外部文書（取込文書）や番号だけ取った文書に「役割」を付ける。種別（覚書・念書・通知書…）は文書の**形**で番号の頭を決める。役割はその**中身**で、「終了のための覚書」「未払金を清算する覚書」のように、台帳のどこを動かす根拠かを表す。

- 1 通に複数の役割を付けられる（「合意解約及び清算に関する覚書」は 終了＋清算）。
- 反映（台帳に当てる）は**既存の口を呼ぶ**。同じことを 2 か所から書けるようにすると、片方の規則だけ通って壊れるため、新しい書き方は作らない。
- 登録しただけでは反映しない。解除などは戻せない（番号も戻らない）ので、**プレビュー → 確定** を挟む。

## 役割

| 役割 | 例 | 反映先（既存の口） |
|---|---|---|
| `termination` 終了 | 合意解約書・解除の覚書 | `AgreementService.terminate`（契約全体／選んだ条件。解除合意 `-T01` ができる） |
| `non_renewal` 不更新 | 更新しない旨の通知 | `AgreementService.decline` |
| `term_change` 期間変更 | 延長・合意更新の覚書 | 範囲「契約」→ `AgreementService.renew`／範囲「条件だけ」→ `ConditionWriteService.renewTerm` |
| `settlement` 清算 | 下の 3 つの型 | 下を参照 |
| `amendment` 条件変更 | 料率・金額・範囲の変更 | 自動では反映しない（料率変更の文書などへの導線） |
| `succession` 地位承継 | 契約上の地位の移転 | `/agreements/:id/successions` への導線 |
| `confirmation` 確認 | 解釈・事実の確認 | 記録だけ |
| `other` その他 | — | 記録だけ |

## 清算の 3 つの型（`params.settlement.mode`）

| 型 | 例 | 契約・条件 | 反映でやること |
|---|---|---|---|
| `final` 最終清算 | 合意解約に伴う清算・債権債務なしの確認 | 終わる | 清算金を立て、清算済みの線を引き、条件を完了扱い |
| `interim` 中間清算 | 「9月末までの使用料を○円で確定。以降は従来どおり」 | **続く** | 基準日までを清算済みにし、清算金を立てる。条件は生かす |
| `arrears` 未払金の清算 | 溜まった未払を一括で払う・減額・免除・相殺 | 続くことも終わることも | 未払の支払を整理し直す |

### 決めたこと（2026-12-11）

1. **中間清算で、基準日までの未払の支払は「別に払う」**。清算金に含めず、既存の支払はそのまま残す（取り消さない）。プレビューでは、基準日までの未払を「別に払うもの」として並べて見せる。
2. **基準日より前の実績を後から入れたときは警告だけ**（止めない）。後から届く売上報告があるため。入れた実績には「清算後の追加」と印を付ける（備考の頭に「［清算後の追加］」）。
3. **相殺（受取と支払の差額だけ立てる）は第 3 段階に入れる**。

### 中間清算（interim）の反映（3b・済）
`documents/role-apply.ts`（集めて書く）と `documents/settle.ts`（組み立て。純粋な計算）。

1. **対象の条件**：未払金の清算と同じ（役割の `conditionIds` → 文書に繋いだ条件 → 当てる契約の有効な条件）。改訂の旧版を指していても、いま有効な版に寄せる。実績・予定は改訂の全版から集める。
2. **基準日**：`params.settlement.throughOn`（無ければ役割の日付）。基準日までの実績を 3 つに分ける：
   - 支払済み … 触らない
   - 未払（支払が立っている）… **清算金に含めず別に払う**（決めたこと 1）。支払はそのまま
   - 支払の無い実績 … まだ請求していない分。清算金はこれの代わり
3. **清算金**（税抜。税込は断る。税は条件の税区分で計算するため）を、支払の無い実績の比で条件に按分する（どの条件にも無ければ最初の条件）。按分した額と支払の無い実績の差を、基準日付けの `adjustment` の実績で入れる（メモ「<文書番号>「<件名>」による中間清算（清算金と台帳の差）」）。
4. **清算金の支払**：支払の無い実績と調整をまとめて `PaymentService.createFromEvents` で 1 本（税・源泉・期日は実績から支払を立てる口と同じ。役割に期日があればそれ）。メモに「…の清算金」。清算金 0（債権債務なし）なら支払は立てず、調整で打ち消すだけ。
5. **清算済みの線**：条件ごとに `condition_settlements` に 1 行（按分した額・調整の実績・清算金の支払）。
6. 条件は変えない（有効・期間・料率そのまま）。基準日より後は従来どおり。
7. 断るとき：日付・清算金が空、税込、有効でない・閉じた条件、もう基準日以降まで清算済み、清算金があるのに通貨・向き・相手先の違う条件が混ざる（支払が 1 本なので）、役割の向き・通貨が条件と逆。

### 未払金の清算（arrears）の反映（3a・済）
`documents/role-apply.ts`（集めて書く）と `documents/arrears.ts`（組み立て。純粋な計算）。

1. **対象の条件**：役割の `conditionIds` → 文書に繋いだ条件 → 当てる契約（と子の個別契約）の有効な条件。改訂の全版（`series_id`）を含める。
2. **未払**：その条件に割り当てた `planned`・`approved` の支払（`FOR UPDATE`）と、支払の無い有効な実績。実績は「実績から支払を立てる口」（`createFromEvents`）を SAVEPOINT で試しに走らせて戻し、税・源泉・期日を得る（同じ計算を二重に持たない）。立てられない実績は「免除」しか選べない。
3. **1 件ずつの扱い**（反映の画面で選ぶ。役割の `items` に入れておけば既定になる）：
   - 払う … 支払はそのまま（清算金の期日を入れれば `amend` で揃える）。実績だけなら支払を立てる
   - 減額 … `cancel` → 払う額で `createWithAllocations`。税・源泉・割当は元の比で按分
   - 免除 … `cancel`（理由「<文書番号>「<件名>」による清算（免除）」）。実績は取り消さない
   - まとめる … 相手先・通貨・向きごとに 1 本。期日は清算金の期日、無ければ最も遅いもの
   - 相殺 … 相手先・通貨ごとに、受取と支払の小さいほうで相殺
4. **相殺の書き方**：割当に負の額を入れると条件ごとの支払済み額（`conditions/settlement.ts`）・経理の明細が狂うので、**割当は正の額だけ**。小さい側は全額を、大きい側は相殺ぶんを、清算日付けで支払済み（`markPaid`、メモ「…による相殺（受取 X と支払 Y を Z で相殺）」）にし、差額だけ未払で残す。清算日が先の日付なら断る（支払日を先にできないため）。片方しか無ければ相殺せず警告。源泉の入った支払を相殺で決済したら、納付を経理で確かめるよう警告。
5. **照合**：役割の清算金（`amount`・`direction`）と、振り込む・受け取る差額（相殺で決済したものは除く）が合わなければ確定させない。`amountBasis` で税抜（既定）か税込（源泉を引く前）かを選ぶ。通貨が混ざれば照合できないので断る。清算金が空なら照合せず警告。
6. **触れない支払**：承認済み（振込の手配が進んでいるかもしれない）・対象外の条件にも割り当てた・割当の合計が額と合わない支払は「払う」だけ（まとめる・相殺も不可）。
7. 免除した実績は支払の無いまま残る（警告）。条件を閉じるなら最終清算（3b）で。
8. `applied_ref` = `{ mode: 'arrears', settleOn, merge, offset, items, canceled, kept, created, totals }`。監査は支払の口がそれぞれ（`payment.cancel`・`payment.create`・`payment.paid`・`payment.amend`）と `document.role_apply`。

### 最終清算（final）の反映（3b・済）
中間清算と同じに処理してから、条件を `ConditionWriteService.close` で完了扱いにする（理由「<文書番号>「<件名>」による最終清算（<清算日>）」。取り消しは条件の画面の「完了扱いを取り消す」）。

- `closed_kind` は使わない（空＝完了扱い）。最終清算で閉じたことは清算済みの線（`mode = 'final'`）と閉じた理由に残るので、`conditions_closed_kind_chk` を広げる変更（全画面の札の見直し）はしなかった。
- 同じ文書に未反映の「終了」があれば断る（「先に終了を反映してから」）。解除（終了日・先の予定の取り消し）と清算を 1 回でまとめるより、順に下見して確かめられるほうを選んだ。
- 条件の終了日が清算日より後なら警告（期間を終えるのは「終了」の役割）。清算日より後の実績は閉じても残る（警告）。

### 清算済みの線（3b・済）
`infra/v3/270_condition_settlements.sql`（`catchup_schema.sql` に入っている。戻すときは `270_condition_settlements_rollback.sql`）。

```
v3.condition_settlements (
  id, condition_id, through_on, mode ('interim' | 'final'),
  document_id, document_no, adjustment_event_id, payment_id, amount,
  note, created_at, created_by, canceled_at, canceled_by, cancel_reason
)
```

条件の線は、改訂の全版の取り消していない行の最も新しい `through_on`（`conditions/settled-line.ts`）。270 を流していない DB では線は無く、どこも従来どおり（中間・最終清算の反映だけ「270 を先に流してください」と断る）。

| 場所 | 変えたこと |
|---|---|
| 支払文書処理（`closing/service.ts`：条件の回・月の表・こぼれ） | 線より前で支払の立っていない回・実績は「清算済み（<文書番号>・<日付>まで）」で畳む（済みの段に入れ、遅れを数えない）。清算金の支払に入った回も畳む。未払の支払がある回は畳まない（別に払う）。こぼれ（締め日超過・予定の無い実績）からは外す。条件の回の表に `settledLine` |
| 実績の登録（`event-service.ts`・回の記録 `schedule-service.ts`） | 線より前の日付は止めずに、備考の頭に「［清算後の追加］」を付け、`warning` を返す（画面は警告を出す）。監査に `afterSettlement` |
| 「清算後の追加」の実績 | 畳まない・未払金の清算の未払に数える・次の中間／最終清算の「支払の無い実績」に入れて警告（清算金に入っていない追加かもしれないため、人が片付ける） |
| 未払金の清算（`role-apply.ts`） | 線より前の支払の無い実績は未払に数えない（覚書で片付いている） |
| 納期アラート（`jobs/delivery-alert.ts`） | 線より前の納期は知らせない |
| 文書の発行の下見（`issue-service.ts` の preview）・計算書の試算（`/statement-documents/preview`・`/conditions/:id/royalty-preview`） | 載せる実績が線より前で、清算金で片付けた分（支払の無かった実績・清算金の支払に入った実績）なら警告（止めない。二重請求の確認）。清算の前から自分の支払があった実績（別に払う分）は言わない。「清算後の追加」は別の言葉で。下見の `warnings`／`settledWarnings` |
| 条件の進み具合（条件の一覧・詳細・取引管理の表） | `settlement.settledThrough`（`withSettledLines` が一覧を引いた後で足す。270 の無い DB でも一覧の SQL は変わらない）。札に「・9/30まで清算済み」（閉じた条件には添えない） |

### 清算の取り消し（3b・済）
`DocumentRoleApplyService.cancelPreview`／`cancel`。文書の画面の反映済みの 1 行の「清算を取り消す」から（中間・最終清算だけ。未払金の清算で作り直した支払は支払の画面で直す）。

1. 下見で 戻るもの（条件ごとの線・調整の実績・完了扱い・清算金の支払）と断る理由を見せ、理由を入れて確定する。
2. 確定（1 トランザクション）：清算金の支払を `cancel` → 調整の実績を `void` → その文書の線に `canceled_at`・`canceled_by`・`cancel_reason` → 最終清算で閉じた条件（閉じた理由がその文書の最終清算のもの）を `reopen` → 役割を未反映に戻す（`applied_at` などを空に。前の `applied_ref` は監査 `document.role_cancel` に残す）。覚書の内容を直してもう一度反映できる。
3. 断るとき：反映していない、未払金の清算、清算金の支払が支払済み（先に支払の画面で外す）、同じ条件に後の清算がある（後のものから順に）。
4. 別の理由で閉じている条件は開け直さない（警告）。

## 対象の条件（複数の条件にまたがる覚書）

役割の欄の「対象の条件」で、反映する条件を選ぶ（`params.conditionIds`）。出すのは、清算（いつも）と、終了・期間変更で範囲が「選んだ条件だけ」のとき。

- 候補は `GET /document-roles/conditions`。当てる契約（選んだ契約 → 文書の契約 → 文書に繋いだ条件の契約。補助文書・解除合意は親へ上がる）と子の個別契約の**有効な条件**に、文書に繋いだ条件を足したもの。文書に繋いだ条件には札「文書に繋いだ条件」。
- 文書の画面の「直す」は `documentId` で、登録・番号取りの前は `agreementId`・`conditionIds`（登録元の契約・条件）で聞く。契約にも条件にも繋がっていなければ候補は無い（選ばずに既定で反映する）。
- **選ばなければ既定**：文書に繋いだ条件。清算はそれも無ければ当てる契約の有効な条件すべて。終了・期間変更（選んだ条件だけ）はそれも無ければ反映のときに断る。
- 条件の詳細から登録した覚書でも、同じ契約のほかの条件を選べる（「5 本のうち 3 本だけ清算する」など）。
- 反映の下見は選んだ条件だけを並べる。清算金は選んだ条件の支払の無い実績の比で按分する。

## 反映（第 2 段階：終了・不更新・期間変更）

`documents/role-apply.ts`（`DocumentRoleApplyService`）。文書の画面の「「<役割>」を台帳に反映する」から。

- **下見と確定は同じ処理**。下見は最後まで走らせて ROLLBACK する（`bundle-service.ts` の試算と同じ作り）。断る言葉も結果の行も確定と同じになる。
- 既存の口（`terminate`・`decline`・`renew`・`renewTerm`）は自分でトランザクションを張るので、`PinnedDatabase` で 1 本の接続に乗せる。反映の印（`applied_at`・`applied_ref`）と同じトランザクションに入り、途中で断られたら何も残らない。
- 文書と役割の行は `FOR UPDATE`。2 人が同時に押しても 1 回しか当たらない。
- 監査は既存の口がそれぞれ残し（`agreement.terminate` など）、加えて `document.role_apply` を残す。

### 当てる契約
1. 画面で選び直した契約（候補から、または「ほかの契約を探す」）
2. 文書の契約（`documents.agreement_id`）
3. 文書に繋いだ条件の契約（1 本に決まるときだけ）

補助文書（個別契約・覚書 `-S`）・解除合意（`-T`）・文書だけの契約に付いていれば、親の基本契約・単体契約へ上がる。2 本以上に分かれたら勝手に選ばず「どの契約に当てるかを選んでください」と断る。期間変更で範囲が「条件だけ」のときは契約は要らない。

### 役割ごと
| 役割 | 要るもの | すること |
|---|---|---|
| 終了 | 終了日。範囲が「条件だけ」なら条件（役割の `conditionIds`、無ければ文書に繋いだ条件） | `terminate`。解除合意 `-T01` を立て（`source_url` は文書のファイル）、条件の終了日を解除日にし、解除日より後の実績の無い予定を取り消す。契約全体なら契約を「解除」に。理由は「<文書番号>「<件名>」（終了）に基づく」 |
| 不更新 | 決めた日 | `decline`。いまの期間は満了まで有効。自動更新でない契約・解除済み・不更新済みは警告 |
| 期間変更（契約） | 変更日・新しい終了日 | `renew`（合意による更新）。文書がその契約の補助文書として登録されていれば `ref_agreement_id` に入れる。条件の終了日は変えない |
| 期間変更（条件だけ） | 新しい終了日 | 条件ごとに `renewTerm`。支払が立っている条件は改訂（新版）で伸ばす。自動更新の条件・いまより前の日付は `renewTerm` が断る |

### 断るとき
- 決定済みでない文書（番号だけ取った下書きは、ファイルを付けて決定済みにしてから）・無効にした文書
- 反映済みの役割（反映の取り消しは無い。解除そのものに取り消しが無いため）
- 条件変更・地位承継・確認・その他（記録だけ）
- 要る日付が入っていない、当てる契約が決まらない、既存の口が断った（その言葉のまま出す）

### 反映待ち
一覧の「役割の反映待ち」（`rolePending=1`）は、台帳に反映する役割（終了・不更新・期間変更・清算）で未反映のものを持つ文書。記録だけの役割は数えない。バッジは 反映済み＝塗り、未反映＝枠（「・未反映」）、記録だけ＝灰色の枠。

## データ

`infra/v3/269_document_roles.sql`（`catchup_schema.sql` に入っている。戻すときは `269_document_roles_rollback.sql`）

```
v3.document_roles (
  document_id, role,               -- PRIMARY KEY (document_id, role)
  effective_on date,               -- 終了日・決めた日・変更日・基準日
  params jsonb,                    -- termination {scope, conditionIds} / term_change {newEnd}
                                   -- settlement {settlement: {mode, throughOn, amount, amountBasis, currency,
                                   --                          direction, dueOn, items, merge, offset}, conditionIds}
  note, applied_at, applied_by, applied_ref jsonb, created_at, created_by
)
```

- 269 を流していない環境でもアプリは動く（読むと空。役割を付けるときだけ「269 を先に流してください」と断る。取込はファイルを預ける前に断る）。
- 番号の頭は種別のまま（覚書は MOU）。役割で番号は変えない。
- 反映済み（`applied_at` あり）の役割は外せない・中身を変えられない（備考だけ書き足せる）。

## API

| | |
|---|---|
| `POST /documents/import?roles=<JSON>` | 登録と一緒に役割を付ける（ファイルを生で受けるので、付随する値はクエリ） |
| `POST /documents/reserve` `{ roles: [...] }` | 番号取りと一緒に役割を付ける |
| `GET /document-roles/conditions?documentId=` または `?agreementId=&conditionIds=1,2` | 対象の条件の候補 `{ agreements, conditions: [{ id, conditionNo, name, status, termEnd, agreementNo, linked }] }` |
| `GET /documents/:id/roles` | `{ ready, roles }`（ready は 269 があるか） |
| `PUT /documents/:id/roles` `{ roles: [...] }` | 入れ替え（渡したものが全部） |
| `GET /documents?role=<role>&rolePending=1` | 役割で絞る／未反映だけ。一覧の各行に `roles`（バッジ） |
| `GET /documents/import-status` | 役割と清算の型の定義（`roles`・`settlementModes`）も返す |
| `POST /documents/:id/roles/:role/preview` `{ agreementId?, settlement? }` | 反映の下見（走らせて戻す）。`{ target, candidates, lines, warnings, result, refused, arrears?, settle? }` |
| `POST /documents/:id/roles/:role/apply` `{ agreementId?, settlement? }` | 反映の確定。断るときは 400 で下見と同じ言葉 |
| `POST /documents/:id/roles/settlement/cancel-preview` | 中間・最終清算の取り消しの下見。形は反映の下見と同じ |
| `POST /documents/:id/roles/settlement/cancel` `{ reason }` | 取り消しの確定。断るときは 400 で下見と同じ言葉 |

`settle`（中間・最終清算）は `{ mode, throughOn, amount, paymentDirection, currency, lines: [{ conditionId, label, recorded, paid, unpaid, unbilled, openSchedules, laterEvents, share, adjustment }], totals }`。

`settlement`（未払金の清算だけ）＝ `{ items: [{ paymentId | eventId, action: pay/reduce/waive, amount? }], merge, offset, dueOn }`。役割に入れた値より先に効く。`arrears` は `{ rows, cancel, keep, create, totals, options }`。

役割の検査は `documents/roles.ts`（`normalizeRoles`）。台帳は `documents/role-store.ts`。

## 画面

- 取込文書の登録・番号を先に取る（`DocumentImport.tsx`）：「役割」のチェック（複数）。種別が覚書・念書・通知書・合意書なら開いた状態で出す。選んだ役割ごとに値の欄（終了日と範囲／新しい終了日／清算の型・基準日・清算金・向き・期日）。
- 文書の詳細（`DocumentDetail.tsx`）：役割のバッジ（未反映は枠だけ、反映済みは塗り）と「付ける／直す」。未払金の清算は反映の画面で未払 1 件ずつの扱い・まとめる・相殺・清算金の期日を選び、「この扱いで下見し直す」で確かめてから確定する（選び直した後は下見し直すまで確定できない）。中間・最終清算は条件ごとの 実績・支払済み・未払（別に払う）・支払なし・清算金・調整・畳む予定 の表を見てから確定する。
- 実績の入力（条件明細・支払文書処理・業務委託の実績）：清算済みの線より前の日付なら、保存後に警告を出す。
- 文書の一覧（`DocumentsWorkspace.tsx`）：種別の横に役割のバッジ。「役割で絞る」。

## 進め方

1. **第 1 段階：記録と表示**（済）… 表・登録／番号取りでの指定・文書の画面で直す・バッジ・絞り込み
2. **第 2 段階：終了・不更新・期間変更の反映**（済）… 下見と確定・当てる契約の選び直し・反映待ちの一覧
3. 第 3 段階：清算の反映
   - 3a 未払金の清算（既存の支払の口の組み合わせ。相殺を含む）（済）
   - 3b 中間清算・最終清算（`condition_settlements` と、各画面が清算済みの線を見る）（済）
