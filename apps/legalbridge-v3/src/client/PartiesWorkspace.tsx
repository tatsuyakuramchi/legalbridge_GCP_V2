import { useEffect, useRef, useState } from "react";
import { useKept } from "./kept.js";
import { ListCount, ListLimit, ListSearch, useDebounced } from "./ListTools.js";
import { PARTY_KIND_LABEL, StatusTag } from "./labels.js";
import { api, ApiError } from "./api.js";
import { Relations, type EntityKind } from "./Relations.js";
import { CreateForm, flag, int, text } from "./CreateForm.js";
import { PartyMerge } from "./PartyMerge.js";
import { PartyBankAccount } from "./PartyBankAccount.js";
import { PartyBusinessPanel, PARTY_PANES, type PartyPane } from "./PartyBusinessPanel.js";
import { useReadOnly } from "./read-only.js";
import { DetailBack, isWideLayout } from "./DetailBack.js";

interface Party {
  id: number; partyCode: string | null; name: string; kind: "corporate" | "individual";
  aliases: string[]; withholding: boolean; status: string; mergedIntoId: number | null;
}
interface PartyDetail extends Party {
  nameKana: string | null; invoiceNo: string | null; corporateNo: string | null;
  /** 書類の頭書き・宛先に出る。欠けていると宛先の無い紙が出る。 */
  address: string | null; phone: string | null; email: string | null;
  /** 代表者（法人）。宛名・署名欄に出す・出さないを選ぶ。個人は null。 */
  representativeTitle: string | null; representativeName: string | null;
  /** 非居住者と租税条約（A-057）。 */
  residency?: "resident" | "non_resident"; residenceCountry?: string | null;
  treatyRatePct?: number | null; treatyDocsReceivedOn?: string | null; treatyNote?: string | null;
  /** 連絡先は 1 行 = 1 人。roles は 主担当／署名者／請求先 の印（複数可）。 */
  contacts: Array<{ id: number; roles: string[]; role: string; name: string | null; email: string | null;
                    phone: string | null; department: string | null }>;
  references: { conditions: number; payments: number; documents: number; matters: number; conditionsViaMerge?: number };
  bankAccount: { bankName: string | null } | null;
}
interface Staff {
  id: number; staffCode: string | null; name: string;
  email: string | null; department: string | null; phone: string | null; status: string;
  /** 英語表記（A-049）。海外版の発注書の From に出る。 */
  nameEn?: string | null; departmentEn?: string | null;
  /** Slack のメンバー ID。案件から Slack で送るときの宛先。 */
  slackUserId?: string | null;
}

const ROLE_LABEL: Record<string, string> = { primary: "主担当", signer: "署名者", billing: "請求先" };

export function PartiesWorkspace(
  { initialId, onOpen, onSelectId, canWrite = true, onRegisterAgreement, onComposeParty }: {
    onComposeParty?: (partyId:number) => void;
    canWrite?: boolean; onRegisterAgreement?: (id: number, name: string) => void;
    initialId?: number;
    /** 選んだ行を親へ知らせる（URL に写す）。 */
    onSelectId?: (id: number | undefined) => void;
    onOpen?: (kind: EntityKind, id: number) => void;
  } = {}
) {
  const readOnly = useReadOnly();
  const writable = canWrite && !readOnly;
  const [pane, setPane] = useKept<PartyPane>("parties.detailPane", "contracts");
  const [keptTab, setTab] = useKept<"parties" | "staff" | "merge">("parties.tab", "parties");
  const tab = !writable && keptTab === "merge" ? "parties" : keptTab;
  useEffect(() => { if (initialId) setTab("parties"); }, [initialId]);
  const [parties, setParties] = useState<Party[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [selected, setSelected] = useState<number | undefined>(initialId);
  useEffect(() => { onSelectId?.(selected); }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps
  const [loadedDetail, setDetail] = useState<PartyDetail | null>(null);
  const detail = loadedDetail?.id === selected ? loadedDetail : null;
  const [detailVersion, setDetailVersion] = useState(0);
  const [detailError,setDetailError] = useState<string|null>(null);
  const [listLoading,setListLoading] = useState(true);
  const listSeq = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  /** 取引先を直しているか。詳細の中で欄に切り替える。 */
  const [editing, setEditing] = useState(false);
  const [keyword, setKeyword] = useKept("parties.keyword", "");
  const [kindFilter, setKindFilter] = useKept<"all" | "corporate" | "individual">("parties.kind", "all");
  const [total, setTotal] = useState<number | null>(null);
  const query = useDebounced(keyword);
  const [addingStaff, setAddingStaff] = useState(false);
  // 在籍していてメールの無い人。退職者は書類に出ないので数えない。
  const noMail = staff.filter((s) => s.status === "active" && !s.email);

  function reload(select?: number) {
    const seq = ++listSeq.current;
    const q = query.trim();
    setListLoading(true); setError(null);
    if (select) { setSelected(select); setDetailVersion(v=>v+1); }
    Promise.all([
      api.get<{ parties: Party[] }>(`/parties${q ? `?q=${encodeURIComponent(q)}` : ""}`),
      api.get<{ staff: Staff[] }>("/staff")
    ]).then(([p, s]) => {
      if (seq !== listSeq.current) return;
      setParties(p.parties); setStaff(s.staff);
      if (!q) setTotal(p.parties.length < 200 ? p.parties.length : null);
      setSelected(prev => prev ?? (isWideLayout() ? p.parties[0]?.id : undefined));
    }).catch((e: ApiError) => { if (seq === listSeq.current) setError(e.message); })
      .finally(() => { if (seq === listSeq.current) setListLoading(false); });
  }
  useEffect(() => { reload(); return () => { listSeq.current++; }; }, [query]);
  useEffect(() => {
    let active = true;
    setEditing(false); setDetail(null); setDetailError(null);
    if (selected) api.get<PartyDetail>(`/parties/${selected}`).then(d => { if(active) setDetail(d); })
      .catch((e: ApiError) => { if(active) setDetailError(e.message); });
    return () => { active = false; };
  }, [selected, detailVersion]);

  const shown = listLoading || error ? [] : parties.filter((p) => kindFilter === "all" || p.kind === kindFilter);

  return (
    <section className={`workspace${selected ? " picked" : ""}`}>
      <header className="workspace-head">
        <h1>取引先・担当</h1>
        <p>屋号・ペンネーム・旧称は別名として1件にまとめる。統合しても参照は付け替えず、統合先を辿って解決する。</p>
      </header>

      {error && <div className="alert">{error} <button className="btn btn-sm" onClick={()=>reload()}>再取得</button></div>}

      <div className="tabs">
        <button aria-selected={tab === "parties"} onClick={() => setTab("parties")}>取引先 {parties.length}</button>
        <button aria-selected={tab === "staff"} onClick={() => setTab("staff")}>担当者 {staff.length}</button>
        {writable && <button aria-selected={tab === "merge"} onClick={() => setTab("merge")}>名寄せ</button>}
        {tab === "parties" && writable && !creating && (
          <button className="btn primary btn-sm" onClick={() => setCreating(true)}>取引先を登録</button>
        )}
      </div>

      {writable && creating && (
        <CreateForm
          title="取引先の登録"
          path="/parties"
          initial={{ kind: "corporate" }}
          fields={[
            { name: "name", label: "名称", required: true, placeholder: "株式会社◯◯" },
            // 会計や旧システムの番号を使いたいことがある。空なら自動採番（PTY-…）。
            { name: "partyCode", label: "取引先コード", placeholder: "空なら自動採番",
              hint: "会計・旧システムの番号を使うなら入れる。他の取引先と重なる番号は登録できない" },
            { name: "kind", label: "区分", type: "select", required: true,
              options: [{ value: "corporate", label: "法人" }, { value: "individual", label: "個人" }],
              hint: "個人は取適法の特定受託事業者として扱い、支払期日を60日で検査する" },
            { name: "nameKana", label: "カナ" },
            { name: "invoiceNo", label: "インボイス登録番号", placeholder: "T1234567890123" },
            { name: "corporateNo", label: "法人番号",
              visibleWhen: (v) => v.kind !== "individual" },
            // 代表者は担当者と別。発注書の宛名や署名欄で「代表取締役 ◯◯」を
            // 出す・出さないがあるので、肩書と氏名を分けて持つ。
            { name: "representativeTitle", label: "代表者の肩書", placeholder: "代表取締役",
              visibleWhen: (v) => v.kind !== "individual" },
            { name: "representativeName", label: "代表者の氏名", placeholder: "青井 蒼",
              visibleWhen: (v) => v.kind !== "individual",
              hint: "発注書・契約書の宛名と署名欄に「肩書 氏名」で出せます。担当者は登録後に連絡先へ" },
            // 法人の窓口。個人は本人が窓口なので聞かない。
            { name: "primaryName", label: "主担当の氏名", placeholder: "担当者名",
              visibleWhen: (v) => v.kind !== "individual" },
            { name: "primaryEmail", label: "主担当のメール", placeholder: "tanto@example.co.jp",
              visibleWhen: (v) => v.kind !== "individual",
              hint: "検収書の【ご連絡先】と送信の宛先。あとから連絡先で人を足せます" },
            { name: "primaryDepartment", label: "主担当の部署", placeholder: "制作部",
              visibleWhen: (v) => v.kind !== "individual" },
            { name: "withholding", label: "源泉徴収の対象", type: "checkbox" },
            // 契約書の頭書きと請求書の宛先に出る。登録時に入れる口が無く、
            // 移行と CSV 取込で入ったきりだった。
            { name: "address", label: "住所", placeholder: "東京都千代田区…",
              hint: "契約書の頭書きと請求書の宛先に出る" },
            { name: "phone", label: "電話", placeholder: "03-0000-0000" },
            { name: "email", label: "メール", placeholder: "info@example.co.jp" },
            { name: "aliases", label: "別名（屋号・ペンネーム・旧称）", type: "textarea",
              hint: "改行で区切る。名寄せの手がかりになる" }
          ]}
          toPayload={(v) => ({
            name: text(v.name), kind: v.kind, nameKana: text(v.nameKana),
            partyCode: text(v.partyCode),
            invoiceNo: text(v.invoiceNo), corporateNo: text(v.corporateNo),
            withholding: flag(v.withholding) ?? false,
            address: text(v.address), phone: text(v.phone), email: text(v.email),
            aliases: String(v.aliases ?? "").split("\n").map((a) => a.trim()).filter(Boolean),
            ...(v.kind !== "individual" ? {
              representativeTitle: text(v.representativeTitle),
              representativeName: text(v.representativeName),
              primaryContact: (text(v.primaryName) || text(v.primaryEmail))
                ? { name: text(v.primaryName), email: text(v.primaryEmail), department: text(v.primaryDepartment) }
                : null
            } : {})
          })}
          retryOnConflict={{ label: "同名でも新規に作る", extra: { allowDuplicate: true } }}
          onDone={(r) => { setCreating(false); reload(r.id); }}
          onCancel={() => setCreating(false)}
        />
      )}

      {tab === "merge" ? (
        <PartyMerge onDone={() => reload()} />
      ) : tab === "staff" ? (
        <div className="panel">
          <div className="panel-hd">
            <h2>担当者</h2>
            <span className="faint">
              検収書の【ご連絡先】と発注書の担当欄に、この部署・氏名・メール・電話が出ます
            </span>
            {writable && <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => setAddingStaff((v) => !v)}>
              {addingStaff ? "追加をやめる" : "＋ 担当者を追加"}</button>}
          </div>
          {writable && addingStaff && <StaffAdd onDone={() => { setAddingStaff(false); reload(); }} onCancel={() => setAddingStaff(false)} />}
          {/* メールの空欄は、検収書が「5営業日以内に下記へ異議を」と書いている
              その連絡先が無いということ。件数で見えるようにする。 */}
          {noMail.length > 0 && (
            <div className="panel-bd">
              <div className="note warn">
                メールが未登録の担当者が {noMail.length} 名います
                （{noMail.slice(0, 3).map((s) => s.name).join("・")}
                {noMail.length > 3 ? " ほか" : ""}）。
                検収書の連絡先が空欄のまま出ます。
              </div>
            </div>
          )}
          <div className="tablewrap">
            <table>
              <thead><tr>
                <th>コード</th><th>氏名</th><th>部門</th><th>メール</th><th>電話</th><th>Slack ID</th>
                <th>英語表記（氏名／部門）</th>
                <th>状態</th><th></th>
              </tr></thead>
              <tbody>
                {staff.map((s) => (
                  <StaffRow key={s.id} row={s} onSaved={reload} writable={writable} />
                ))}
                {!staff.length && <tr><td colSpan={9} className="faint">担当者がいません</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="split">
          <div className="panel md-list">
            <div className="panel-hd">
              <h2>一覧</h2>
              <ListSearch value={keyword} onChange={setKeyword}
                placeholder="名称・カナ・別名" label="取引先を絞り込む" />
            </div>
            <ListCount shown={shown.length} keyword={query} total={total}
                       onClear={() => { setKeyword(""); setKindFilter("all"); }}>
              <span className="filters">
                {(["all", "corporate", "individual"] as const).map((value) => (
                  <button key={value} className="chip" aria-pressed={kindFilter === value}
                          onClick={() => setKindFilter(value)}>
                    {value === "all" ? "すべて" : PARTY_KIND_LABEL[value]}
                  </button>
                ))}
              </span>
            </ListCount>
            <div className="tablewrap">
              <table>
                <thead><tr><th>コード</th><th>名称</th><th>区分</th><th>源泉</th><th>状態</th></tr></thead>
                <tbody>
                  {shown.map((p) => (
                    <tr key={p.id} className={p.id === selected ? "sel" : ""} tabIndex={0}
                        aria-selected={p.id === selected}
                        onClick={() => setSelected(p.id)}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelected(p.id); } }}>
                      <td className="code">{p.partyCode ?? `#${p.id}`}</td>
                      <td className={p.status === "merged" ? "faint" : ""}>{p.name}</td>
                      <td>{PARTY_KIND_LABEL[p.kind] ?? p.kind}</td>
                      <td>{p.withholding ? <span className="tag warn">あり</span> : "—"}</td>
                      <td>{p.status === "merged"
                        ? <span className="tag out">#{p.mergedIntoId} へ統合</span>
                        : <StatusTag kind="party" value={p.status} />}</td>
                    </tr>
                  ))}
                  {!shown.length && (
                    <tr><td colSpan={5} className="faint">
                      {listLoading ? "読み込み中…" : error ? "一覧を取得できませんでした" : query.trim() ? `「${query}」に一致する取引先はありません` : "取引先がありません"}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <ListLimit shown={parties.length} />
          </div>

          <div className="stack md-detail">
            <DetailBack label="取引先" count={shown.length} onBack={() => setSelected(undefined)} />
            {selected && !detail && <div className="panel panel-bd">{detailError ? <div className="alert">{detailError} <button className="btn btn-sm" onClick={()=>setDetailVersion(v=>v+1)}>再取得</button></div> : <span className="faint" role="status">読み込み中…</span>}</div>}
            {detail && (
              <>
                <div className="panel">
                  <div className="panel-hd" style={{flexWrap:"wrap"}}>
                    <h2>{detail.name}</h2>
                    <span className="code faint">{detail.partyCode ?? `#${detail.id}`}</span>
                    <span className="tag">{PARTY_KIND_LABEL[detail.kind] ?? detail.kind}</span>
                    <StatusTag kind="party" value={detail.status} />
                    {writable && detail.status !== "merged" && onComposeParty && <button className="btn btn-sm" onClick={()=>onComposeParty(detail.id)}>文書を作る</button>}
                    {writable && detail.status !== "merged" && onRegisterAgreement && <button className="btn primary btn-sm" onClick={()=>onRegisterAgreement(detail.id,detail.name)}>契約を登録</button>}
                  </div>
                  {detail.status === "merged" ? <div className="panel-bd note">統合元の記録です。{detail.mergedIntoId && <button className="linky" onClick={()=>setSelected(detail.mergedIntoId!)}>統合先へ（#{detail.mergedIntoId}）</button>}</div> :
                    <div className="panel-bd tabs" style={{flexWrap:"wrap"}}>
                      {PARTY_PANES.map(([key,label])=><button key={key} aria-selected={pane===key} onClick={()=>{setPane(key);setEditing(false);}}>{label}</button>)}
                    </div>}
                </div>
                {pane !== "profile" && detail.status !== "merged" ? <PartyBusinessPanel key={`${detail.id}:${pane}`} partyId={detail.id} pane={pane} onOpen={onOpen}/> : <>
                <div className="panel">
                  <div className="panel-hd">
                    <h2>基本情報</h2>
                    {writable && detail.status !== "merged" && !editing && (
                      <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={() => setEditing(true)}>直す</button>
                    )}
                  </div>
                  {writable && editing && detail.status !== "merged" ? (
                    <PartyEdit party={detail}
                      onDone={() => { setEditing(false); reload(detail.id); }}
                      onCancel={() => setEditing(false)} />
                  ) : (
                  <div className="panel-bd">
                    <dl className="dl">
                      <dt>別名</dt>
                      <dd>{detail.aliases.length
                        ? <span className="chips">{detail.aliases.map((a) => <span key={a} className="tag">{a}</span>)}</span>
                        : "—"}</dd>
                      <dt>カナ</dt><dd>{detail.nameKana ?? "—"}</dd>
                      <dt>登録番号</dt><dd className="code">{detail.invoiceNo ?? "—"}</dd>
                      <dt>源泉</dt><dd>{detail.residency === "non_resident"
                        ? `${detail.withholding ? "対象" : "対象外"}（非居住者${detail.residenceCountry ? `・${detail.residenceCountry}` : ""}。`
                          + (detail.treatyRatePct !== null && detail.treatyRatePct !== undefined
                            ? `条約 ${detail.treatyRatePct}%${detail.treatyDocsReceivedOn ? `・書類 ${detail.treatyDocsReceivedOn} 受領` : "・書類未受領"}）`
                            : "国内法 20.42%）")
                        : detail.withholding ? "対象" : detail.kind === "individual" ? "個人のため対象" : "対象外"}</dd>
                      {/* 代表者は宛名・署名欄に出す人。担当者（連絡先）とは別。 */}
                      {detail.kind !== "individual" && (
                        <>
                          <dt>代表者</dt>
                          <dd>{detail.representativeName
                            ? [detail.representativeTitle, detail.representativeName].filter(Boolean).join(" ")
                            : <span className="faint">未登録（宛名は名称だけで出ます）</span>}</dd>
                        </>
                      )}
                      {/* 空欄は薄い「—」ではなく欠けとして見せる。書類に出る項目なので。 */}
                      <dt>住所</dt>
                      <dd>{detail.address ?? <span className="tag out">未登録</span>}</dd>
                      <dt>電話</dt><dd>{detail.phone ?? "—"}</dd>
                      <dt>メール</dt><dd className="faint">{detail.email ?? "—"}</dd>
                      <dt>口座</dt>
                      <dd className="row">
                        <span className="faint">
                          {detail.bankAccount?.bankName ?? "登録なし"}
                        </span>
                        {/* 口座番号と名義はここには出さない。直すときだけ、
                            権限を絞った経路で取りに行く。 */}
                        {writable && detail.status !== "merged" && <PartyBankAccount partyId={detail.id} partyName={detail.name}
                          onSaved={() => reload(detail.id)} />}
                      </dd>
                    </dl>
                  </div>
                  )}
                </div>

                {/* 連絡先。書く口（PUT /parties/:id/contacts）はあったのに、
                    画面は見るだけだった。書類の宛先はここから出る。 */}
                <PartyContacts key={detail.id} party={detail} writable={writable && detail.status !== "merged"} onSaved={() => reload(detail.id)} />

                <div className="panel">
                  <div className="panel-hd"><h2>参照している実体</h2><span className="faint">名寄せの影響範囲</span></div>
                  <div className="panel-bd">
                    <dl className="dl">
                      <dt>条件</dt><dd>{detail.references.conditions}件
                        {(detail.references.conditionsViaMerge ?? 0) > 0 && <span className="faint">（うち {detail.references.conditionsViaMerge} 件は、ここへ統合した相手先の条件）</span>}</dd>
                      <dt>支払</dt><dd>{detail.references.payments}件</dd>
                      <dt>契約参照</dt><dd>{detail.references.documents}件</dd>
                      <dt>案件</dt><dd>{detail.references.matters}件</dd>
                    </dl>
                    <div className="faint" style={{ marginTop: 9 }}>
                      統合しても参照は付け替えません（取り消せるように、条件・支払・契約は統合元を指したまま残します）。
                      統合先の画面・検索・書類では、統合元の分も統合先のものとして出ます。
                    </div>
                  </div>
                </div>

                {/* 相手先からも契約と条件明細へ辿れるようにする。 */}
                <Relations key={detail.id} kind="party" id={detail.id} onOpen={onOpen} />
                </>}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * 自社の担当者を足す。入社・異動で増えた人を登録する（氏名は必須。メールは書類の連絡先に出るので入れておく）。
 */
function StaffAdd({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [v, setV] = useState({ name: "", department: "", email: "", phone: "", slackUserId: "", nameEn: "", departmentEn: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = (key: keyof typeof v, label: string, placeholder?: string, required = false) => (
    <label className="fld"><span>{label}{required && <> <em>必須</em></>}</span>
      <input value={v[key]} placeholder={placeholder} disabled={busy}
             onChange={(e) => setV({ ...v, [key]: e.target.value })} /></label>
  );
  async function save() {
    setBusy(true); setError(null);
    try {
      await api.post("/staff", {
        name: v.name.trim(), department: v.department.trim() || null, email: v.email.trim() || null,
        phone: v.phone.trim() || null, slackUserId: v.slackUserId.trim() || null,
        nameEn: v.nameEn.trim() || null, departmentEn: v.departmentEn.trim() || null
      });
      onDone();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return (
    <div className="panel-bd stack" style={{ gap: 8 }}>
      <b>担当者を追加</b>
      <div className="grid4">
        {field("name", "氏名", "山田 太郎", true)}
        {field("department", "部門", "ボードゲーム事業部")}
        {field("email", "メール", "yamada@example.co.jp")}
        {field("phone", "電話", "03-0000-0000")}
        {field("slackUserId", "Slack ID", "U0123ABCD")}
        {field("nameEn", "氏名（英語）", "Taro Yamada")}
        {field("departmentEn", "部門（英語）", "Board Game Division")}
      </div>
      {!v.email.trim() && <small className="faint">メールが空だと、検収書の【ご連絡先】が空欄のまま出ます（あとから「直す」で入れられます）</small>}
      {error && <div className="alert">{error}</div>}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary" disabled={busy || !v.name.trim()} onClick={() => void save()}>{busy ? "登録しています…" : "登録する"}</button>
        <button className="btn" disabled={busy} onClick={onCancel}>やめる</button>
      </div>
    </div>
  );
}

/**
 * 担当者1行。押したところだけ直せるようにする。
 *
 * 検収書の【ご連絡先】は部署・氏名・メールをそのまま差すので、ここが空だと
 * 「5営業日以内に下記へご連絡ください」と書いてあるのに宛先の無い紙になる。
 * 移行で入れたきり直す経路が無かったので、一覧から直せるようにした。
 */
function StaffRow({ row, onSaved, writable }: { row: Staff; onSaved: () => void; writable:boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(row);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function start() { setDraft(row); setError(null); setEditing(true); }

  async function save() {
    setBusy(true); setError(null);
    try {
      await api.patch(`/staff/${row.id}`, {
        name: draft.name, email: draft.email, department: draft.department,
        phone: draft.phone, status: draft.status,
        nameEn: draft.nameEn ?? null, departmentEn: draft.departmentEn ?? null,
        slackUserId: draft.slackUserId ?? null
      });
      setEditing(false);
      onSaved();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  if (!editing || !writable) {
    return (
      <tr>
        <td className="code">{row.staffCode ?? `#${row.id}`}</td>
        <td>{row.name}</td>
        <td>{row.department ?? "—"}</td>
        {/* 空欄は薄い「—」ではなく、欠けとして見せる。書類に出る項目なので。 */}
        <td className={row.email ? "faint" : ""}>
          {row.email ?? <span className="tag out">未登録</span>}
        </td>
        <td className="faint">{row.phone ?? "—"}</td>
        <td className="faint code">{row.slackUserId ?? "—"}</td>
        {/* 海外版の発注書の From に出る。空なら日本語のまま出る。 */}
        <td className="faint">{[row.nameEn, row.departmentEn].filter(Boolean).join(" ／ ") || "—"}</td>
        <td><StatusTag kind="staff" value={row.status} /></td>
        <td>{writable && <button className="btn btn-sm" onClick={start}>直す</button>}</td>
      </tr>
    );
  }

  const cell = (key: "name" | "email" | "department" | "phone" | "nameEn" | "departmentEn" | "slackUserId", placeholder?: string) => (
    <td>
      <input value={draft[key] ?? ""} placeholder={placeholder} disabled={busy}
             onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </td>
  );

  return (
    <tr className="sel">
      <td className="code">{row.staffCode ?? `#${row.id}`}</td>
      {cell("name")}
      {cell("department", "ボードゲーム事業部")}
      {cell("email", "asai@example.co.jp")}
      {cell("phone", "03-0000-0000")}
      {cell("slackUserId", "U0123ABCD")}
      <td className="stack" style={{ gap: 4 }}>
        <input value={draft.nameEn ?? ""} placeholder="Taro Yamada（氏名・英語）" disabled={busy}
               onChange={(e) => setDraft({ ...draft, nameEn: e.target.value })} />
        <input value={draft.departmentEn ?? ""} placeholder="Overseas Production（部門・英語）" disabled={busy}
               onChange={(e) => setDraft({ ...draft, departmentEn: e.target.value })} />
      </td>
      <td>
        <select value={draft.status} disabled={busy}
                onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
          <option value="active">在籍</option>
          <option value="retired">退職</option>
        </select>
      </td>
      <td className="row">
        <button className="btn btn-sm primary" onClick={() => void save()} disabled={busy}>
          保存
        </button>
        <button className="btn btn-sm" onClick={() => setEditing(false)} disabled={busy}>
          やめる
        </button>
        {error && <span className="faint">{error}</span>}
      </td>
    </tr>
  );
}

/**
 * 取引先を直す欄。
 *
 * 登録する経路はあったのに直す経路が無く、名前の誤りもインボイス番号の欠けも
 * SQL でしか直せなかった。住所・電話・メールに至っては入れる口も無く、移行と
 * CSV 取込で入ったきりだった。契約書の頭書きと請求書の宛先はここから出るので、
 * 直せないままでは誤った紙が出続ける。
 */
function PartyEdit(
  { party, onDone, onCancel }: {
    party: PartyDetail;
    onDone: () => void;
    onCancel: () => void;
  }
) {
  const [v, setV] = useState({
    name: party.name,
    partyCode: party.partyCode ?? "",
    kind: party.kind as string,
    nameKana: party.nameKana ?? "",
    invoiceNo: party.invoiceNo ?? "",
    corporateNo: party.corporateNo ?? "",
    representativeTitle: party.representativeTitle ?? "",
    representativeName: party.representativeName ?? "",
    withholding: party.withholding,
    residency: party.residency ?? "resident",
    residenceCountry: party.residenceCountry ?? "",
    treatyRatePct: party.treatyRatePct === null || party.treatyRatePct === undefined ? "" : String(party.treatyRatePct),
    treatyDocsReceivedOn: party.treatyDocsReceivedOn ?? "",
    treatyNote: party.treatyNote ?? "",
    address: party.address ?? "",
    phone: party.phone ?? "",
    email: party.email ?? "",
    aliases: party.aliases.join("\n"),
    status: party.status
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true); setError(null);
    try {
      await api.patch(`/parties/${party.id}`, {
        name: v.name.trim(), kind: v.kind,
        // コードは変えたときだけ送る（空で送ると「空にできない」と止まる）。
        ...(v.partyCode.trim() !== (party.partyCode ?? "") ? { partyCode: v.partyCode.trim() } : {}),
        // 空文字は「消す」。サーバ側で NULL に落として、書類の空欄判定を効かせる。
        nameKana: v.nameKana, invoiceNo: v.invoiceNo, corporateNo: v.corporateNo,
        // 個人にした場合は代表者を消す（本人が代表なので）。
        representativeTitle: v.kind === "individual" ? "" : v.representativeTitle,
        representativeName: v.kind === "individual" ? "" : v.representativeName,
        withholding: v.withholding,
        residency: v.residency,
        residenceCountry: v.residenceCountry,
        // 空は「条約の税率なし」。0 は 0%（免除）として送る。
        treatyRatePct: v.treatyRatePct.trim() === "" ? null : Number(v.treatyRatePct),
        treatyDocsReceivedOn: v.treatyDocsReceivedOn || null,
        treatyNote: v.treatyNote,
        address: v.address, phone: v.phone, email: v.email,
        aliases: v.aliases.split("\n").map((a) => a.trim()).filter(Boolean),
        status: v.status
      });
      onDone();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const field = (
    key: "name" | "partyCode" | "nameKana" | "invoiceNo" | "corporateNo" | "address" | "phone" | "email"
       | "representativeTitle" | "representativeName",
    label: string, placeholder?: string, hint?: string
  ) => (
    <label className="field">
      <span>{label}</span>
      <span className="stack" style={{ gap: 2 }}>
        <input value={v[key]} placeholder={placeholder} disabled={busy}
               onChange={(e) => setV({ ...v, [key]: e.target.value })} />
        {hint && <small className="faint">{hint}</small>}
      </span>
    </label>
  );

  return (
    <div className="panel-bd stack">
      {error && <div className="alert">{error}</div>}
      <div className="form-grid">
        {field("name", "名称", "株式会社◯◯", "書類の宛名になります。空にはできません")}
        {field("partyCode", "取引先コード", "PTY-2026-00001",
               "会計・旧システムの番号に合わせて直せます。他の取引先と重なる番号は使えません。決定済みの文書は変わりません")}
        <label className="field">
          <span>区分</span>
          <select value={v.kind} disabled={busy}
                  onChange={(e) => setV({ ...v, kind: e.target.value })}>
            <option value="corporate">法人</option>
            <option value="individual">個人</option>
          </select>
        </label>
        {field("nameKana", "カナ")}
        {field("invoiceNo", "インボイス登録番号", "T1234567890123")}
        {v.kind !== "individual" && field("corporateNo", "法人番号")}
        {v.kind !== "individual" && field("representativeTitle", "代表者の肩書", "代表取締役")}
        {v.kind !== "individual" && field("representativeName", "代表者の氏名", "青井 蒼",
               "発注書・契約書の宛名と署名欄に「肩書 氏名」で出せます。担当者は下の連絡先へ")}
        {field("address", "住所", "東京都千代田区…", "契約書の頭書きと請求書の宛先に出ます")}
        {field("phone", "電話", "03-0000-0000")}
        {field("email", "メール", "info@example.co.jp")}
        <label className="field">
          <span>源泉徴収</span>
          <span className="row">
            <input type="checkbox" checked={v.withholding} disabled={busy}
                   onChange={(e) => setV({ ...v, withholding: e.target.checked })} />
            <small className="faint">
              {v.residency === "non_resident"
                ? "非居住者は印を付けたときだけ引きます（著作権の対価など国内源泉所得にあたるとき）"
                : "個人は区分だけで対象になります。法人でも対象なら入れてください"}
            </small>
          </span>
        </label>
        <label className="field">
          <span>居住者・非居住者</span>
          <span className="stack" style={{ gap: 2 }}>
            <select value={v.residency} disabled={busy}
                    onChange={(e) => setV({ ...v, residency: e.target.value as "resident" | "non_resident" })}>
              <option value="resident">居住者（国内）</option>
              <option value="non_resident">非居住者（海外）</option>
            </select>
            <small className="faint">非居住者の源泉は国内法 20.42%。租税条約の書類が支払日までにあれば条約の税率</small>
          </span>
        </label>
        {v.residency === "non_resident" && (
          <>
            <label className="field">
              <span>居住国</span>
              <input value={v.residenceCountry} placeholder="United States" disabled={busy}
                     onChange={(e) => setV({ ...v, residenceCountry: e.target.value })} />
            </label>
            <label className="field">
              <span>租税条約の税率（%）</span>
              <span className="stack" style={{ gap: 2 }}>
                <input value={v.treatyRatePct} placeholder="10（免除なら 0）" inputMode="decimal" disabled={busy}
                       onChange={(e) => setV({ ...v, treatyRatePct: e.target.value })} />
                <small className="faint">空なら条約を使わない（20.42%）</small>
              </span>
            </label>
            <label className="field">
              <span>条約の書類を受け取った日</span>
              <span className="stack" style={{ gap: 2 }}>
                <input type="date" value={v.treatyDocsReceivedOn} disabled={busy}
                       onChange={(e) => setV({ ...v, treatyDocsReceivedOn: e.target.value })} />
                <small className="faint">租税条約の届出書・居住者証明書。支払日より後なら条約の税率は使いません</small>
              </span>
            </label>
            <label className="field">
              <span>条約のメモ</span>
              <input value={v.treatyNote} placeholder="日米租税条約 12 条（使用料）など" disabled={busy}
                     onChange={(e) => setV({ ...v, treatyNote: e.target.value })} />
            </label>
          </>
        )}
        <label className="field">
          <span>状態</span>
          <span className="stack" style={{ gap: 2 }}>
            <select value={v.status} disabled={busy}
                    onChange={(e) => setV({ ...v, status: e.target.value })}>
              <option value="active">取引中</option>
              <option value="archived">取引終了</option>
            </select>
            <small className="faint">
              取引終了にしても、これまでの条件・支払・書類は残ります
            </small>
          </span>
        </label>
        <label className="field wide">
          <span>別名</span>
          <span className="stack" style={{ gap: 2 }}>
            <textarea rows={2} value={v.aliases} disabled={busy}
                      onChange={(e) => setV({ ...v, aliases: e.target.value })} />
            <small className="faint">屋号・ペンネーム・旧称。改行で区切る。名寄せの手がかりになる</small>
          </span>
        </label>
      </div>
      <div className="row">
        <button className="btn primary" onClick={() => void save()}
                disabled={busy || !v.name.trim()}>
          {busy ? "保存中…" : "保存する"}
        </button>
        <button className="btn" onClick={onCancel} disabled={busy}>やめる</button>
      </div>
    </div>
  );
}

/** 連絡先の役割の印。書類のどこに出るかで決まっているので3つだけ。 */
const CONTACT_ROLES = [
  { value: "primary", label: "主担当", hint: "検収書の【ご連絡先】と、送信の宛先" },
  { value: "signer", label: "署名者", hint: "契約書の記名押印欄" },
  { value: "billing", label: "請求先", hint: "請求書・支払通知書の宛先" }
];

type ContactDraft = { name: string; email: string; phone: string; department: string; roles: string[] };
const EMPTY_DRAFT: ContactDraft = { name: "", email: "", phone: "", department: "", roles: [] };

/**
 * 取引先の連絡先。1 行 = 1 人で、役割は印で付ける（A-032）。
 *
 * 以前は役割ごとに 1 件の欄で、同じ人が主担当と請求先を兼ねると 2 回打ち、
 * 人が増えると入れる口が無かった。人を並べて印を付ける形にする。
 *
 * 個人の取引先は本人が窓口なので、取引先そのもののメール・電話を使う。
 * ここには代理（マネージャー・事務所）だけを足す。
 */
function PartyContacts(
  { party, onSaved, writable }: { party: PartyDetail; onSaved: () => void; writable:boolean }
) {
  /** "new" は追加中、数字は直している行の id。 */
  const [editing, setEditing] = useState<"new" | number | null>(null);
  const [v, setV] = useState<ContactDraft>(EMPTY_DRAFT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const individual = party.kind === "individual";
  const hasPrimary = party.contacts.some((c) => c.roles.includes("primary"));

  function startNew() {
    // 最初の 1 人は主担当になることが多い。個人の代理は印なしで足す。
    setV({ ...EMPTY_DRAFT, roles: !individual && !hasPrimary ? ["primary"] : [] });
    setError(null);
    setEditing("new");
  }
  function startEdit(c: PartyDetail["contacts"][number]) {
    setV({ name: c.name ?? "", email: c.email ?? "", phone: c.phone ?? "",
           department: c.department ?? "", roles: [...c.roles] });
    setError(null);
    setEditing(c.id);
  }
  function toggleRole(role: string) {
    setV({ ...v, roles: v.roles.includes(role) ? v.roles.filter((r) => r !== role) : [...v.roles, role] });
  }

  async function save() {
    if (!writable || editing === null) return;
    setBusy(true); setError(null);
    try {
      if (editing === "new") await api.post(`/parties/${party.id}/contacts`, v);
      else await api.patch(`/parties/${party.id}/contacts/${editing}`, v);
      setEditing(null);
      onSaved();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function remove(c: PartyDetail["contacts"][number]) {
    if (!writable || !window.confirm(`${c.name ?? c.email ?? "この連絡先"} を消しますか？`)) return;
    setBusy(true); setError(null);
    try {
      await api.del(`/parties/${party.id}/contacts/${c.id}`);
      onSaved();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  const input = (key: "name" | "email" | "phone" | "department", label: string, placeholder?: string) => (
    <label className="field">
      <span>{label}</span>
      <input value={v[key]} placeholder={placeholder} disabled={busy}
             onChange={(e) => setV({ ...v, [key]: e.target.value })} />
    </label>
  );
  // 足す・直すの欄。表の行に詰めると 580px の枠から溢れるので、普通の欄で出す。
  const editor = (
    <div className="stack" style={{ gap: 8, padding: "8px 0", borderTop: "1px solid var(--line)" }}>
      <div className="form-grid">
        {input("name", "氏名", individual ? "マネージャー名" : "青井 蒼")}
        {input("department", individual ? "所属（事務所など）" : "部署", individual ? "◯◯事務所" : "制作部")}
        {input("email", "メール", "ao@example.co.jp")}
        {input("phone", "電話", "03-0000-0000")}
        <label className="field wide">
          <span>役割</span>
          <span className="chips">
            {CONTACT_ROLES.map((r) => (
              <button key={r.value} type="button" className="chip" aria-pressed={v.roles.includes(r.value)}
                      title={r.hint} disabled={busy} onClick={() => toggleRole(r.value)}>{r.label}</button>
            ))}
          </span>
        </label>
      </div>
      <div className="row">
        <button className="btn btn-sm primary" disabled={busy || (!v.name.trim() && !v.email.trim())}
                onClick={() => void save()}>{busy ? "保存中…" : "保存"}</button>
        <button className="btn btn-sm" disabled={busy} onClick={() => setEditing(null)}>やめる</button>
      </div>
    </div>
  );

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>{individual ? "連絡先（代理）" : "連絡先"}</h2>
        <span className="faint">
          {individual ? "本人が窓口。マネージャー・事務所などがいれば足す" : "1 人 1 行。役割の印で書類のどこに出るかが決まる"}
        </span>
        {writable && editing === null && (
          <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={startNew}>人を足す</button>
        )}
      </div>
      <div className="panel-bd stack" style={{ gap: 6 }}>
        {error && <div className="alert">{error}</div>}
        {individual ? (
          <div className="note">
            本人：{party.name}
            {party.email ? <span className="faint">　{party.email}</span> : <span className="tag out">メール未登録</span>}
            {party.phone && <span className="faint">　{party.phone}</span>}
            <div className="faint">検収書の【ご連絡先】・送信の宛先・署名欄はいずれも本人。直すなら上の「直す」から</div>
          </div>
        ) : !hasPrimary && (
          // 主担当のメールは検収書の異議申立先なので、空なら書類が成立しない。
          <div className="note warn">主担当がいません。検収書の【ご連絡先】と送信の宛先が空のまま出ます</div>
        )}
        {!individual && (
          <div className="faint">
            {CONTACT_ROLES.map((r) => `${r.label}＝${r.hint}`).join("　／　")}
          </div>
        )}
        {party.contacts.map((c) => writable && editing === c.id ? <div key={c.id}>{editor}</div> : (
          <div key={c.id} className="graph-row">
            <div>
              <div className="row">
                <strong>{c.name ?? <span className="faint">（氏名なし）</span>}</strong>
                {c.department && <span className="faint">{c.department}</span>}
                {c.roles.map((r) => <span key={r} className="tag">{ROLE_LABEL[r] ?? r}</span>)}
              </div>
              <div className="sub">
                {/* 主担当のメールは検収書の異議申立先。空なら欠けとして見せる。 */}
                {c.email ?? (c.roles.includes("primary") ? <span className="tag out">メール未登録</span> : "メール —")}
                {c.phone && <>{" ／ "}{c.phone}</>}
              </div>
            </div>
            {writable && <div className="acts">
              <button className="btn btn-sm" disabled={busy} onClick={() => startEdit(c)}>直す</button>
              <button className="btn btn-sm" disabled={busy} onClick={() => void remove(c)}>消す</button>
            </div>}
          </div>
        ))}
        {writable && editing === "new" && editor}
      </div>
    </div>
  );
}
