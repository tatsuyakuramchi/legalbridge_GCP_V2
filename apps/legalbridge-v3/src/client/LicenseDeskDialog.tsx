import { useEffect, useState } from "react";
import { api, type ApiError } from "./api.js";
import { Modal } from "./Modal.js";
import type { DeskAction, DeskCondition, DeskDetail, DeskInput } from "../server/documents/license-desk.js";

/**
 * ライセンス契約の「変更・終了の書面を作る」（契約の画面から）。
 *
 * 作成ツール（GAS。gas/license）の起票と同じ「やりたいこと」で、書面の下書きを作る（server/documents/license-desk.ts）。
 * 対象の契約・相手先・いまの満了日・条件はこの契約から入るので、番号や件名を打たない。
 * 作るのは下書きだけ。契約の期間・条件明細・解除は、決定のあとこの画面の「期間を延長」「解除」などで記録する。
 */

type Purpose = DeskAction | "end";
const PURPOSES: Array<{ key: Purpose; label: string; hint: string }> = [
  { key: "extend", label: "期間を延ばす", hint: "変更合意書（期間の延長・更新）" },
  { key: "amend", label: "条件を変える", hint: "変更合意書（料率・保証）" },
  { key: "partner", label: "再許諾先・OEM先を追加", hint: "変更合意書か通知書" },
  { key: "end", label: "契約を終える", hint: "不更新通知か解除合意書" }
];
const USAGE: Record<string, string> = { in_house: "自社製造・自社販売", sublicense: "再許諾", oem: "自社製造・他社販売（OEM）" };
const numOrNull = (v: string): number | null => { const s = v.trim().replace(/[,，%％円\s]/g, ""); if (!s) return null; const n = Number(s); return Number.isFinite(n) ? n : null; };
const condLabel = (c: DeskCondition) => `${c.conditionNo ?? `#${c.id}`} ${c.name}${c.ratePct != null ? `（${c.ratePct}%）` : ""}`;

export function LicenseDeskDialog({ agreementId, onMade, onClose }: {
  agreementId: number; onMade: (documentId: number, label: string) => void; onClose: () => void;
}) {
  const [detail, setDetail] = useState<DeskDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Purpose[]>([]);
  const [newEnd, setNewEnd] = useState("");
  const [changes, setChanges] = useState<Record<number, { rate: string; mg: string; ag: string; from: string }>>({});
  const [baseId, setBaseId] = useState("");
  const [partnerDoc, setPartnerDoc] = useState<"" | "amend" | "notice">("");
  const [partner, setPartner] = useState({ name: "", address: "", brand: "", regions: "", languages: "", rate: "", startOn: "" });
  const [endMode, setEndMode] = useState<"decline" | "terminate">("terminate");
  const [noticeDate, setNoticeDate] = useState("");
  const [termOn, setTermOn] = useState("");
  const [sellOff, setSellOff] = useState("");
  const [settlement, setSettlement] = useState("");

  useEffect(() => {
    api.get<DeskDetail>(`/agreements/${agreementId}/license-desk`).then((d) => {
      setDetail(d);
      setEndMode(d.agreement.autoRenewal ? "decline" : "terminate");
      const first = d.conditions.find((c) => c.usageType === "sublicense" || c.usageType === "oem");
      if (first) setBaseId(String(first.id));
    }).catch((e) => setError((e as ApiError).message));
  }, [agreementId]);

  if (!detail) return <Modal title="変更・終了の書面を作る" onClose={onClose}>{error ? <div className="alert">{error}</div> : <span className="faint">読み込み中…</span>}</Modal>;

  const a = detail.agreement;
  const has = (p: Purpose) => picked.includes(p);
  // 「契約を終える」は単独。延ばす・変える・足す は 1 通にまとめられる。
  const toggle = (p: Purpose) => setPicked((cur) => cur.includes(p) ? cur.filter((x) => x !== p) : p === "end" ? ["end"] : [...cur.filter((x) => x !== "end"), p]);
  const partnerConds = detail.conditions.filter((c) => c.usageType === "sublicense" || c.usageType === "oem");
  const base = partnerConds.find((c) => String(c.id) === baseId);
  const alone = picked.length === 1 && has("partner");
  const doc = partnerDoc || (base?.consentRequired ? "amend" : "notice");
  const making = has("end") ? (endMode === "decline" ? "契約不更新通知書" : "解除合意書")
    : !picked.length ? "" : alone && doc === "notice" ? (base?.usageType === "oem" ? "他社販売（OEM）通知書" : "再許諾通知書") : "変更合意書";
  const setChange = (id: number, k: "rate" | "mg" | "ag" | "from", v: string) =>
    setChanges((cur) => ({ ...cur, [id]: { ...(cur[id] ?? { rate: "", mg: "", ag: "", from: "" }), [k]: v } }));

  async function run() {
    setBusy(true); setError(null);
    const actions = picked.filter((p): p is DeskAction => p !== "end");
    const body: Omit<DeskInput, "agreementId"> = {
      actions, end: has("end") ? endMode : null, partnerDoc: alone ? doc : null, newEnd: has("extend") ? newEnd || null : null,
      changes: has("amend") ? Object.entries(changes).map(([id, c]) => ({ conditionId: Number(id), ratePct: numOrNull(c.rate), mgAmount: numOrNull(c.mg),
                                                                         agAmount: numOrNull(c.ag), effectiveFrom: c.from || null })) : [],
      partner: has("partner") && base ? { baseConditionId: base.id, name: partner.name, address: partner.address || null, brand: partner.brand || null,
                                          regions: partner.regions || null, languages: partner.languages || null, ratePct: numOrNull(partner.rate),
                                          startOn: partner.startOn || null } : null,
      noticeDate: noticeDate || null, terminationDate: termOn || null, sellOffMonths: numOrNull(sellOff), settlement: settlement || null
    };
    try {
      const r = await api.post<{ id: number; label: string }>(`/agreements/${agreementId}/license-desk`, body);
      onMade(r.id, r.label);
    } catch (e) { setError((e as ApiError).message); }
    finally { setBusy(false); }
  }

  return (
    <Modal wide title="変更・終了の書面を作る" onClose={onClose}>
      <div className="stack">
        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
          <span><span className="code">{a.agreementNo ?? `#${a.id}`}</span>　{a.title}</span>
          <span className="faint">{detail.party.name}</span>
          <span><span className="faint">いまの満了日 </span><b>{a.currentEnd ?? "期限なし"}</b>{a.autoRenewal && <span className="faint">（自動更新）</span>}</span>
        </div>
        <div className="note">書面の下書きを作ります。契約の期間・条件明細・解除は、書面を決定したあと、この契約の画面で記録してください。</div>
        {error && <div className="alert">{error}</div>}

        <div className="stack" style={{ gap: 4 }}>
          <b>やりたいこと</b>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {PURPOSES.map((p) => (
              <label key={p.key} className="row" style={{ gap: 6, padding: "6px 10px", border: "1px solid var(--line, #d0d0d0)", borderRadius: 8,
                                                          background: has(p.key) ? "var(--tint, #eef)" : undefined }} title={p.hint}>
                <input type="checkbox" checked={has(p.key)} onChange={() => toggle(p.key)} /> {p.label}
              </label>
            ))}
          </div>
          <span className="faint">期間を延ばす・条件を変える・相手先の追加は、同時に選ぶと 1 通の変更合意書にまとまります。{making && <>　作る書面：<b>{making}</b></>}</span>
        </div>

        {has("extend") && (
          <div className="grid4">
            <label className="fld"><span>新しい終了日 <em>必須</em></span>
              <input type="date" value={newEnd} onChange={(e) => setNewEnd(e.target.value)} /></label>
            <span className="faint" style={{ gridColumn: "span 3", alignSelf: "end" }}>
              {a.autoRenewal ? "自動更新の契約なので「期間の更新」の章になります。" : "「期間の延長」の章になります。"}</span>
          </div>
        )}

        {has("amend") && (
          <div className="tablewrap"><table>
            <thead><tr><th>条件</th><th className="num">料率（%）</th><th className="num">最低保証（円）</th><th className="num">前払保証（円）</th><th>適用開始日</th></tr></thead>
            <tbody>
              {detail.conditions.map((c) => (
                <tr key={c.id}>
                  <td><span className="code">{c.conditionNo ?? `#${c.id}`}</span> {c.name}</td>
                  <td className="num"><input style={{ width: 80 }} placeholder={c.ratePct != null ? String(c.ratePct) : ""} value={changes[c.id]?.rate ?? ""} onChange={(e) => setChange(c.id, "rate", e.target.value)} /></td>
                  <td className="num"><input style={{ width: 110 }} placeholder={c.mgAmount != null ? String(c.mgAmount) : ""} value={changes[c.id]?.mg ?? ""} onChange={(e) => setChange(c.id, "mg", e.target.value)} /></td>
                  <td className="num"><input style={{ width: 110 }} placeholder={c.agAmount != null ? String(c.agAmount) : ""} value={changes[c.id]?.ag ?? ""} onChange={(e) => setChange(c.id, "ag", e.target.value)} /></td>
                  <td><input type="date" value={changes[c.id]?.from ?? ""} onChange={(e) => setChange(c.id, "from", e.target.value)} /></td>
                </tr>
              ))}
              {!detail.conditions.length && <tr><td colSpan={5} className="faint">この契約に、ライセンスの条件がありません</td></tr>}
            </tbody>
          </table>
          <span className="faint">変える条件の、変える欄だけ入れます（うすい字はいまの値）。</span></div>
        )}

        {has("partner") && (
          <div className="stack" style={{ gap: 6 }}>
            <div className="grid4">
              <label className="fld" style={{ gridColumn: "span 2" }}><span>対象の条件（再許諾／OEM） <em>必須</em></span>
                <select value={baseId} onChange={(e) => { setBaseId(e.target.value); setPartnerDoc(""); }}>
                  {!partnerConds.length && <option value="">（この契約に、再許諾／OEM の条件がありません）</option>}
                  {partnerConds.map((c) => <option key={c.id} value={c.id}>{condLabel(c)}</option>)}
                </select></label>
              <label className="fld" style={{ gridColumn: "span 2" }}><span>作る書面</span>
                <select value={alone ? doc : "amend"} disabled={!alone} onChange={(e) => setPartnerDoc(e.target.value as "amend" | "notice")}>
                  <option value="amend">変更合意書（双方で署名）</option>
                  <option value="notice">通知書（当社から通知）</option>
                </select></label>
            </div>
            {base && <span className="faint">{USAGE[base.usageType ?? ""] ?? ""}・事前承諾：{base.consentRequired ? "要" : "不要（通知でよい）"}
              {alone && doc === "notice" && base.consentRequired && <b style={{ color: "var(--out)" }}>　この条件は事前の承諾が要る決まりです。通知書でよいか確かめてください。</b>}</span>}
            <div className="grid4">
              <label className="fld" style={{ gridColumn: "span 2" }}><span>追加する相手先の名称 <em>必須</em></span>
                <input value={partner.name} onChange={(e) => setPartner({ ...partner, name: e.target.value })} /></label>
              <label className="fld" style={{ gridColumn: "span 2" }}><span>住所・所在国</span>
                <input value={partner.address} onChange={(e) => setPartner({ ...partner, address: e.target.value })} /></label>
              {base?.usageType === "oem" && <label className="fld"><span>販売名義・ブランド</span>
                <input value={partner.brand} onChange={(e) => setPartner({ ...partner, brand: e.target.value })} /></label>}
              <label className="fld"><span>地域</span><input value={partner.regions} onChange={(e) => setPartner({ ...partner, regions: e.target.value })} /></label>
              <label className="fld"><span>言語</span><input value={partner.languages} onChange={(e) => setPartner({ ...partner, languages: e.target.value })} /></label>
              <label className="fld"><span>料率（%。空なら対象の条件のとおり）</span>
                <input value={partner.rate} placeholder={base?.ratePct != null ? String(base.ratePct) : ""} onChange={(e) => setPartner({ ...partner, rate: e.target.value })} /></label>
              <label className="fld"><span>開始日（予定）</span><input type="date" value={partner.startOn} onChange={(e) => setPartner({ ...partner, startOn: e.target.value })} /></label>
            </div>
          </div>
        )}

        {has("end") && (
          <div className="grid4">
            <label className="fld" style={{ gridColumn: "span 2" }}><span>終え方</span>
              <select value={endMode} onChange={(e) => setEndMode(e.target.value as "decline" | "terminate")}>
                {a.autoRenewal && <option value="decline">満了で終える（自動更新を止める通知）</option>}
                <option value="terminate">途中で終える（解除合意）</option>
              </select></label>
            {endMode === "decline"
              ? <label className="fld"><span>通知日（空なら今日）</span><input type="date" value={noticeDate} onChange={(e) => setNoticeDate(e.target.value)} /></label>
              : <>
                  <label className="fld"><span>解除日 <em>必須</em></span><input type="date" value={termOn} onChange={(e) => setTermOn(e.target.value)} /></label>
                  <label className="fld"><span>在庫販売期間（か月）</span><input value={sellOff} onChange={(e) => setSellOff(e.target.value)} placeholder="0" /></label>
                  <label className="fld" style={{ gridColumn: "span 4" }}><span>清算の内容（空なら「原契約の定めによる。」）</span>
                    <textarea rows={2} value={settlement} onChange={(e) => setSettlement(e.target.value)} /></label>
                </>}
            {!a.autoRenewal && <span className="faint" style={{ gridColumn: "span 4" }}>この契約は自動更新ではないので、何もしなければ満了日で終わります。</span>}
          </div>
        )}

        <div className="row" style={{ gap: 8 }}>
          <button className="btn primary" disabled={busy || !picked.length} onClick={run}>{busy ? "作成中…" : `${making || "書面"}の下書きを作る`}</button>
          <button className="btn" onClick={onClose}>やめる</button>
        </div>
      </div>
    </Modal>
  );
}
