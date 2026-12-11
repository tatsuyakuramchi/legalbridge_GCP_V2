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
| `term_change` 期間変更 | 延長・合意更新の覚書 | `AgreementService.renew`／条件だけなら `ConditionWriteService.renewTerm` |
| `settlement` 清算 | 下の 3 つの型 | 下を参照 |
| `amendment` 条件変更 | 料率・金額・範囲の変更 | 自動では反映しない（料率変更の文書などへの導線） |
| `succession` 地位承継 | 契約上の地位の移転 | `/agreements/:id/successions` への導線 |
| `confirmation` 確認 | 解釈・事実の確認 | 記録だけ |
| `other` その他 | — | 記録だけ |

## 清算の 3 つの型（`params.settlement.mode`）

| 型 | 例 | 契約・条件 | 反映でやること |
|---|---|---|---|
| `final` 最終清算 | 合意解約に伴う清算・債権債務なしの確認 | 終わる | 清算金を立て、条件を完了扱い（`closed_kind = 'settled'`） |
| `interim` 中間清算 | 「9月末までの使用料を○円で確定。以降は従来どおり」 | **続く** | 基準日までを清算済みにし、清算金を立てる。条件は生かす |
| `arrears` 未払金の清算 | 溜まった未払を一括で払う・減額・免除・相殺 | 続くことも終わることも | 未払の支払を整理し直す |

### 決めたこと（2026-12-11）

1. **中間清算で、基準日までの未払の支払は「別に払う」**。清算金に含めず、既存の支払はそのまま残す（取り消さない）。プレビューでは、基準日までの未払を「別に払うもの」として並べて見せる。
2. **基準日より前の実績を後から入れたときは警告だけ**（止めない）。後から届く売上報告があるため。入れた実績には「清算後の追加」と印を付ける。
3. **相殺（受取と支払の差額だけ立てる）は第 3 段階に入れる**。

### 中間清算（interim）の反映
1. プレビュー：選んだ条件の基準日までの 実績合計・支払済み・未払（別に払う）・実績の無い予定、台帳上の残りと覚書の清算金の差額。
2. 確定（1 トランザクション）：
   - 差額があれば基準日付けで `adjustment` の実績を 1 本（メモに文書番号）
   - 清算金の支払を立てる（`PaymentService.createFromEvents`。受け取る側なら入金予定）
   - 基準日までの未払の支払は触らない（決めたこと 1）
   - `condition_settlements` に 1 行（清算済みの線）
3. 条件は変えない（active・期間・料率そのまま）。基準日より後は従来どおり。

### 未払金の清算（arrears）の反映
1. プレビュー：選んだ条件（または取引先）の未払（`planned`・`approved` の支払と、支払の無い実績）。
2. 1 件ずつ扱いを選ぶ：
   - 払う … `amend` で期日だけ変える
   - 減額して払う … `cancel` → 同じ実績への割当で `create`（`amend` は金額を直せない）
   - 免除・放棄 … `cancel`（理由「<文書番号>により免除」）
   - まとめる … 選んだものを `cancel` → 1 本の支払を各実績へ割り当て直す（`payment_allocations` は 1 件を複数に分けられる）
   - 相殺 … 受取・支払の両方を取り消して差額だけ向きの合う側に 1 本
3. 合計が覚書の金額と合わないと確定できない（警告でなく止める）。
4. 実績は取り消さない。払うと決めた額だけが変わる。免除した残額は完了扱いの理由として残す（最終清算と併用なら条件を閉じる）。

### 最終清算（final）の反映
中間清算と同じに処理してから、条件を `close` で完了扱い（`closed_kind = 'settled'`）。`termination` も付いていれば、解除 → 清算 の順に 1 回の反映で行う。

### 清算済みの線（第 3 段階で足す）
`condition_settlements`（条件・基準日・型・文書・調整実績・金額・取消）。条件の線は `active` な行の最も新しい `through_on`。線を見る場所：

| 場所 | 変えること |
|---|---|
| 支払文書処理（`closing/service.ts`・`state.ts`） | 線より前の回は「清算済み（<文書番号>）」で畳む |
| 実績の登録（`event-service.ts`） | 線より前の日付は警告（止めない）。「清算後の追加」の印 |
| 計算書・検収書の発行 | 線より前の期間なら警告（二重請求の防止） |
| 条件の進み具合（`settlement.ts`） | 料率の条件に「<日付>まで清算済み」 |
| デイリー・期限一覧 | 線より前の予定は催促しない |

## データ

`infra/v3/269_document_roles.sql`（`catchup_schema.sql` に入っている。戻すときは `269_document_roles_rollback.sql`）

```
v3.document_roles (
  document_id, role,               -- PRIMARY KEY (document_id, role)
  effective_on date,               -- 終了日・決めた日・変更日・基準日
  params jsonb,                    -- termination {scope, conditionIds} / term_change {newEnd}
                                   -- settlement {settlement: {mode, throughOn, amount, currency, direction, dueOn,
                                   --                          items, merge, offset}, conditionIds}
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
| `GET /documents/:id/roles` | `{ ready, roles }`（ready は 269 があるか） |
| `PUT /documents/:id/roles` `{ roles: [...] }` | 入れ替え（渡したものが全部） |
| `GET /documents?role=<role>&rolePending=1` | 役割で絞る／未反映だけ。一覧の各行に `roles`（バッジ） |
| `GET /documents/import-status` | 役割と清算の型の定義（`roles`・`settlementModes`）も返す |
| （第 2・3 段階）`POST /documents/:id/roles/:role/preview`・`/apply` | 反映のプレビューと確定 |

役割の検査は `documents/roles.ts`（`normalizeRoles`）。台帳は `documents/role-store.ts`。

## 画面

- 取込文書の登録・番号を先に取る（`DocumentImport.tsx`）：「役割」のチェック（複数）。種別が覚書・念書・通知書・合意書なら開いた状態で出す。選んだ役割ごとに値の欄（終了日と範囲／新しい終了日／清算の型・基準日・清算金・向き・期日）。
- 文書の詳細（`DocumentDetail.tsx`）：役割のバッジ（未反映は枠だけ、反映済みは塗り）と「付ける／直す」。
- 文書の一覧（`DocumentsWorkspace.tsx`）：種別の横に役割のバッジ。「役割で絞る」。

## 進め方

1. **第 1 段階：記録と表示**（この変更）… 表・登録／番号取りでの指定・文書の画面で直す・バッジ・絞り込み
2. 第 2 段階：終了・不更新・期間変更の反映（既存の口を呼ぶだけ）
3. 第 3 段階：清算の反映
   - 3a 未払金の清算（既存の支払の口の組み合わせ。相殺を含む）
   - 3b 中間清算・最終清算（`condition_settlements` と、各画面が清算済みの線を見る）
