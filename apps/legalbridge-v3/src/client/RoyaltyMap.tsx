import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";

/**
 * 作品 › 実績マップ（ボードゲームの許諾料。docs/royalty-map.md・server/royalty/map-service.ts）。
 *
 * 取引モデル（再許諾／自社製造・他社販売／自社製造・自社販売）× 相手先 のかたまりごとに、「いつの分か」を 1 行ずつ
 * 下へ積む（新しい分が上）。時限式は締めから「待ち」の行が版（言語）ごとに並び、イベント式は製造のたびに足す。
 * 入れる値：再許諾＝受領額、他社販売＝製造数 × 受領価格（1 個あたり）か卸代金の金額、自社販売＝販売数 × 基準価格。
 * 非加算個数（見本など）・許諾地域・版名（FF版など）も入れる。計算書の製品名は「作品名 英語版（北米）」「作品名 FF版」。
 * 作者ごとの未計算の行から、選んで計算書を作る。
 */

type Usage = "in_house" | "oem" | "sublicense";
interface MapIn { id: number; conditionNo: string | null; partyId: number; partyName: string; ratePct: number | null; unitAmount: number | null; timing: "periodic" | "event" }
interface MapOut { id: number; conditionNo: string | null; partyId: number; partyName: string; languages: string[]; regions: string[]; unitAmount: number | null }
interface RowAuthor { eventId: number; conditionId: number; partyName: string; amount: number; documentId: number | null; documentNo: string | null }
interface MapRow {
  key: string; status: "waiting" | "entered" | "issued"; occurredOn: string; period: string | null;
  languages: string[]; regions: string[]; edition: string | null;
  quantity: number | null; unitAmount: number | null; grossAmount: number | null; sampleQuantity: number | null; note: string | null;
  payDueOn: string | null;
  authors: RowAuthor[]; schedules: Array<{ conditionId: number; scheduleId: number }>;
}
interface MapBlock { key: string; usageType: Usage; label: string; timing: "periodic" | "event"; out: MapOut | null; ins: MapIn[]; rows: MapRow[]; languages: string[]; regions: string[] }
interface RoyaltyMapData {
  work: { id: number; workCode: string | null; title: string };
  blocks: MapBlock[];
  duplicates: Array<{ id: number; workCode: string | null; title: string; conditionCount: number }>;
  problems: string[];
}
interface Unbilled {
  eventId: number; conditionId: number; conditionNo: string | null; workId: number | null; workTitle: string | null;
  usageType: string | null; usageLabel: string; outPartyName: string | null; occurredOn: string; period: string | null;
  languages: string[]; regions: string[]; edition: string | null;
  quantity: number | null; unitAmount: number | null; grossAmount: number | null; sampleQuantity: number | null; amount: number;
  payDueOn: string | null;
}

const yen = (n: number | null | undefined) => n === null || n === undefined ? "—" : `¥${Math.round(n).toLocaleString("ja-JP")}`;
const qty = (n: number | null | undefined) => n === null || n === undefined ? "—" : `${Number(n).toLocaleString("ja-JP")} 個`;
const numOf = (s: string): number | null => {
  const t = String(s ?? "").replace(/[,，¥円個\s]/g, "").normalize("NFKC");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
const splitList = (s: string) => String(s ?? "").split(/[、,・／/]/).map((x) => x.trim()).filter(Boolean);

const HINT: Record<Usage, string> = {
  sublicense: "受領した再許諾料を入れる",
  oem: "製造数 × 受領価格（1 個あたり）、または卸代金の金額",
  in_house: "販売数 × 基準価格"
};
const ADD_LABEL: Record<Usage, string> = { sublicense: "＋ 報告を足す", oem: "＋ 製造を足す", in_house: "＋ 報告を足す" };

/** 版・地域・版名の表示。 */
export function versionText(r: { languages: string[]; regions: string[]; edition: string | null }): string {
  const v = [r.edition ?? "", r.languages.map((l) => (/版$/.test(l) ? l : `${l}版`)).join("・")].filter(Boolean).join(" ");
  return (v || "—") + (r.regions.length ? `（${r.regions.join("・")}）` : "");
}

/** 試算の算定の基礎（受領額・製造数 × 単価・販売数 × 基準価格。非加算個数を引く）。純粋関数。 */
export function draftBasis(usage: Usage, d: { gross: string; quantity: string; unit: string; sample: string; method: "unit" | "amount" }): number | null {
  if (usage === "sublicense" || (usage === "oem" && d.method === "amount")) return numOf(d.gross);
  const q = numOf(d.quantity); const u = numOf(d.unit);
  if (q === null || u === null) return null;
  return Math.max(0, q - (numOf(d.sample) ?? 0)) * u;
}

interface Draft {
  block: string; occurredOn: string; period: string; scheduleDue: string | null;
  languages: string[]; regionsText: string; edition: string;
  gross: string; quantity: string; unit: string; sample: string; method: "unit" | "amount"; taxIncluded: boolean; note: string;
  payDueOn: string;
}

export function RoyaltyMap({ workId, onCompose, onOpenCondition, onOpenDocument, onOpenFlow }: {
  workId: number;
  onCompose?: (conditionIds: number[], eventIds: number[], templateKey: string) => void;
  onOpenCondition?: (id: number) => void;
  onOpenDocument?: (id: number) => void;
  /** 権利とお金の流れ（条件を足す・作品をまとめる）へ。 */
  onOpenFlow?: () => void;
}) {
  const [data, setData] = useState<RoyaltyMapData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [showIssued, setShowIssued] = useState(false);
  const [author, setAuthor] = useState<{ partyId: number; partyName: string } | null>(null);
  useEffect(() => {
    setError(null);
    api.get<RoyaltyMapData>(`/works/${workId}/royalty-map`).then(setData).catch((e: ApiError) => setError(e.message));
  }, [workId, tick]);
  useEffect(() => { setData(null); setDraft(null); setAuthor(null); setMsg(null); }, [workId]);

  const authors = useMemo(() => {
    const m = new Map<number, string>();
    for (const b of data?.blocks ?? []) for (const c of b.ins) m.set(c.partyId, c.partyName);
    return [...m.entries()];
  }, [data]);

  if (error) return <div className="alert">{error}</div>;
  if (!data) return <div className="panel"><div className="panel-bd faint">読み込み中…</div></div>;

  const today = new Date().toISOString().slice(0, 10);
  const startDraft = (b: MapBlock, row?: MapRow) => {
    setMsg(null);
    setDraft({
      block: b.key, occurredOn: row?.occurredOn ?? today, period: row?.period ?? "", scheduleDue: row ? row.occurredOn : null,
      languages: row?.languages ?? (b.languages.length === 1 ? [b.languages[0]!] : []),
      regionsText: (b.regions ?? []).length === 1 ? b.regions[0]! : "", edition: "",
      gross: "", quantity: "", sample: "", method: "unit",
      unit: String(b.usageType === "oem" ? b.out?.unitAmount ?? b.ins[0]?.unitAmount ?? "" : b.usageType === "in_house" ? b.ins[0]?.unitAmount ?? "" : ""),
      taxIncluded: false, note: "", payDueOn: ""
    });
  };

  async function save(b: MapBlock) {
    if (!draft) return;
    setBusy(true); setMsg(null);
    const amountMode = b.usageType === "sublicense" || (b.usageType === "oem" && draft.method === "amount");
    try {
      await api.post("/royalty-map/entries", {
        workId, usageType: b.usageType, outConditionId: b.out?.id ?? null,
        occurredOn: draft.occurredOn, period: draft.period.trim() || null, scheduleDue: draft.scheduleDue,
        languages: draft.languages, regions: splitList(draft.regionsText), edition: draft.edition.trim() || null,
        grossAmount: amountMode ? numOf(draft.gross) : null,
        quantity: amountMode ? null : numOf(draft.quantity),
        unitAmount: amountMode ? null : numOf(draft.unit),
        sampleQuantity: amountMode ? null : numOf(draft.sample),
        taxIncluded: b.usageType === "in_house" ? null : draft.taxIncluded,
        payDueOn: draft.payDueOn || null,
        note: draft.note.trim() || null
      });
      setDraft(null); setMsg("入れました"); setTick((t) => t + 1);
    } catch (e) { setMsg((e as ApiError).message); } finally { setBusy(false); }
  }
  async function cancelRow(row: MapRow) {
    const reason = window.prompt("この行を取り消す理由", "入れ間違い");
    if (!reason) return;
    setBusy(true); setMsg(null);
    try {
      for (const a of row.authors.filter((x) => !x.documentId)) {
        await api.post(`/conditions/${a.conditionId}/events/${a.eventId}/void`, { reason });
      }
      setMsg("取り消しました"); setTick((t) => t + 1);
    } catch (e) { setMsg((e as ApiError).message); } finally { setBusy(false); }
  }
  async function skipRow(row: MapRow) {
    setBusy(true); setMsg(null);
    try {
      for (const s of row.schedules) await api.post("/royalty-ledger/skips", { conditionId: s.conditionId, scheduleId: s.scheduleId, reason: "実績マップで報告なし" });
      setMsg("報告なしにしました"); setTick((t) => t + 1);
    } catch (e) { setMsg((e as ApiError).message); } finally { setBusy(false); }
  }

  const valueOf = (b: MapBlock, r: MapRow) => {
    if (r.status === "waiting") return <span className="faint">—</span>;
    if (r.grossAmount !== null) return <span>{yen(r.grossAmount)}</span>;
    return <span>{qty(r.quantity)} × {yen(r.unitAmount)}{r.sampleQuantity ? <span className="faint">（非加算 {qty(r.sampleQuantity)}）</span> : null}
      <div className="faint">{yen(Math.max(0, (r.quantity ?? 0) - (r.sampleQuantity ?? 0)) * (r.unitAmount ?? 0))}{b.usageType === "oem" ? "（卸代金）" : "（売上）"}</div></span>;
  };

  return (
    <div className="stack">
      {(data.duplicates.length > 0 || data.problems.length > 0) && (
        <div className="note warn stack" style={{ gap: 4 }}>
          {data.duplicates.length > 0 && <span>題名が同じ作品がほかに {data.duplicates.length} 点あります（{data.duplicates.map((d) => `${d.workCode ?? `#${d.id}`} 条件 ${d.conditionCount} 本`).join("・")}）。条件の付いた作品へまとめてから入れてください。</span>}
          {data.problems.map((p) => <span key={p}>・{p}</span>)}
          {onOpenFlow && <button className="linky" style={{ alignSelf: "flex-start" }} onClick={onOpenFlow}>権利とお金の流れで直す</button>}
        </div>
      )}
      {msg && <div className="note">{msg}</div>}

      <div className="panel">
        <div className="panel-hd">
          <h2>実績マップ</h2>
          <span className="faint">取引モデル × 相手先 ごとに、いつの分かを下へ積みます。数字を入れると作者ごとに許諾料が出ます</span>
          <label className="row" style={{ gap: 4, marginLeft: "auto" }}><input type="checkbox" checked={showIssued} onChange={(e) => setShowIssued(e.target.checked)} />計算書済も出す</label>
        </div>
        {!data.blocks.length && (
          <div className="panel-bd faint">この作品にボードゲームの作者の条件（自社製造・自社販売／自社製造・他社販売／再許諾）がありません。
            {onOpenFlow && <button className="linky" onClick={onOpenFlow}>権利とお金の流れで条件を足す</button>}</div>
        )}
        {data.blocks.map((b) => {
          const rows = b.rows.filter((r) => showIssued || r.status !== "issued");
          const hidden = b.rows.length - rows.length;
          const open = draft?.block === b.key ? draft : null;
          const basis = open ? draftBasis(b.usageType, open) : null;
          return (
            <div key={b.key} className="rmap-block" style={{ borderTop: "1px solid var(--line, #ddd)" }}>
              <div className="panel-bd row" style={{ gap: 10, flexWrap: "wrap", background: "var(--sunken, #f6f7f4)", paddingTop: 8, paddingBottom: 8 }}>
                <b style={{ minWidth: 140 }}>{b.label}<div className="faint" style={{ fontWeight: 400 }}>{HINT[b.usageType]}</div></b>
                {b.out ? (
                  <span><span className="tag warn">OUT</span>{onOpenCondition ? <button className="linky" onClick={() => onOpenCondition(b.out!.id)}><b>{b.out.partyName}</b></button> : <b>{b.out.partyName}</b>}
                    <span className="faint"> {[b.out.languages.join("・"), b.out.regions.join("・")].filter(Boolean).join("／")}{b.out.unitAmount ? `　単価 ${yen(b.out.unitAmount)}` : ""}</span></span>
                ) : b.usageType === "in_house" ? <b>当社（自社販売）</b> : (
                  <span className="bad">相手先の条件がありません{onOpenFlow && <> — <button className="linky" onClick={onOpenFlow}>権利とお金の流れで足す</button></>}</span>
                )}
                <span className="faint">作者：{b.ins.map((c) => `${c.partyName} ${c.ratePct ?? "—"}%`).join("・") || "なし"}</span>
                <span className="tag">{b.timing === "event" ? "イベント式・起きるたび" : "時限式・締めごと"}</span>
                {(b.out || b.usageType === "in_house") && b.ins.length > 0 && (
                  <button className="btn btn-sm" style={{ marginLeft: "auto" }} disabled={busy} onClick={() => startDraft(b)}>{ADD_LABEL[b.usageType]}</button>
                )}
              </div>
              {open && (
                <div className="panel-bd stack" style={{ gap: 6, background: "#FFFDF2" }}>
                  <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                    <label>いつの分（期間）<input value={open.period} placeholder={b.timing === "event" ? "例：第3刷" : "例：2026年7〜9月"} style={{ width: 150 }}
                                              onChange={(e) => setDraft({ ...open, period: e.target.value })} /></label>
                    <label>{b.timing === "event" ? "製造日・発生日" : "発生日（締め日）"}<input type="date" value={open.occurredOn} onChange={(e) => setDraft({ ...open, occurredOn: e.target.value })} /></label>
                    {b.languages.length > 0 ? (
                      <span className="stack" style={{ gap: 2 }}><span className="faint">版（言語）</span>
                        <span className="row" style={{ gap: 8 }}>{b.languages.map((l) => (
                          <label key={l} className="row" style={{ gap: 3 }}><input type="checkbox" checked={open.languages.includes(l)}
                            onChange={(e) => setDraft({ ...open, languages: e.target.checked ? [...open.languages, l] : open.languages.filter((x) => x !== l) })} />{l}版</label>
                        ))}</span></span>
                    ) : null}
                    {b.usageType !== "in_house" && (
                      <label>許諾地域<input value={open.regionsText} placeholder={b.regions.length ? b.regions.join("・") : "例：北米・欧州"} style={{ width: 150 }}
                                            onChange={(e) => setDraft({ ...open, regionsText: e.target.value })} /></label>
                    )}
                    {b.usageType !== "in_house" && (
                      <label>版名<input value={open.edition} placeholder="例：FF版" style={{ width: 110 }} onChange={(e) => setDraft({ ...open, edition: e.target.value })} /></label>
                    )}
                  </div>
                  <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                    {b.usageType === "oem" && (
                      <span className="row" style={{ gap: 8 }}>
                        <label className="row" style={{ gap: 3 }}><input type="radio" checked={open.method === "unit"} onChange={() => setDraft({ ...open, method: "unit" })} />製造数 × 受領価格</label>
                        <label className="row" style={{ gap: 3 }}><input type="radio" checked={open.method === "amount"} onChange={() => setDraft({ ...open, method: "amount" })} />卸代金の金額</label>
                      </span>
                    )}
                    {(b.usageType === "sublicense" || (b.usageType === "oem" && open.method === "amount")) ? (
                      <label>{b.usageType === "sublicense" ? "受領額（再許諾料）" : "卸代金（受領額）"}<input value={open.gross} inputMode="numeric" style={{ width: 130 }}
                                       onChange={(e) => setDraft({ ...open, gross: e.target.value })} /></label>
                    ) : (
                      <>
                        <label>{b.usageType === "oem" ? "製造数" : "販売数"}<input value={open.quantity} inputMode="numeric" style={{ width: 100 }} onChange={(e) => setDraft({ ...open, quantity: e.target.value })} /></label>
                        <label>非加算個数<input value={open.sample} inputMode="numeric" placeholder="見本など" style={{ width: 90 }} onChange={(e) => setDraft({ ...open, sample: e.target.value })} /></label>
                        <label>{b.usageType === "oem" ? "受領価格（1 個あたり）" : "基準価格"}<input value={open.unit} inputMode="numeric" style={{ width: 110 }} onChange={(e) => setDraft({ ...open, unit: e.target.value })} /></label>
                      </>
                    )}
                    {b.usageType !== "in_house" && (
                      <label className="row" style={{ gap: 3 }}><input type="checkbox" checked={open.taxIncluded} onChange={(e) => setDraft({ ...open, taxIncluded: e.target.checked })} />税込（割り戻す）</label>
                    )}
                    <label>支払期日（作者へ）<input type="date" value={open.payDueOn} onChange={(e) => setDraft({ ...open, payDueOn: e.target.value })} /></label>
                    <label style={{ flex: "1 1 200px" }}>メモ<input value={open.note} placeholder="依頼の番号など" onChange={(e) => setDraft({ ...open, note: e.target.value })} /></label>
                  </div>
                  <span className="faint">支払期日を入れると、計算書の支払予定日になります（空なら締めの支払日、締めも無ければ発生日から：個人は翌月 20 日・法人は翌月末）。</span>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <span className="faint">試算：{basis === null ? "—" : b.ins.map((c) => `${c.partyName} ${c.ratePct ?? 0}% → ${yen(Math.floor((basis * (c.ratePct ?? 0)) / 100))}`).join("・")}（端数・税込の割戻しは保存のときに計算）</span>
                    <button className="btn btn-sm primary" style={{ marginLeft: "auto" }} disabled={busy} onClick={() => void save(b)}>保存する</button>
                    <button className="btn btn-sm" disabled={busy} onClick={() => setDraft(null)}>やめる</button>
                  </div>
                </div>
              )}
              <div className="tablewrap">
                <table className="table">
                  <thead><tr><th style={{ width: 150 }}>いつの分</th><th>版・地域</th><th>入れた値</th><th>作者への許諾料</th><th>支払期日</th><th>状態</th><th>メモ</th></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key} style={r.status === "waiting" ? { background: "#F3F5F8" } : undefined}>
                        <td>{r.period ?? r.occurredOn}<div className="faint">{r.status === "waiting" ? `締め ${r.occurredOn}（待ち）` : r.occurredOn}</div></td>
                        <td>{versionText(r)}</td>
                        <td>{valueOf(b, r)}</td>
                        <td>{r.authors.length ? r.authors.map((a) => <div key={a.eventId}>{a.partyName} <b>{yen(a.amount)}</b></div>) : <span className="faint">—</span>}</td>
                        <td>{r.payDueOn ?? <span className="faint">—</span>}</td>
                        <td>
                          {r.status === "waiting" && <span className="row" style={{ gap: 6 }}>
                            <button className="btn btn-sm primary" disabled={busy} onClick={() => startDraft(b, r)}>入れる</button>
                            {r.schedules.length > 0 && <button className="btn btn-sm" disabled={busy} onClick={() => void skipRow(r)}>報告なし</button>}
                          </span>}
                          {r.status === "entered" && <span className="row" style={{ gap: 6 }}><span className="tag ok">入力済</span>
                            {r.authors.some((a) => !a.documentId) && <button className="linky" disabled={busy} onClick={() => void cancelRow(r)}>取り消す</button>}</span>}
                          {r.status === "issued" && [...new Map(r.authors.filter((a) => a.documentId).map((a) => [a.documentId, a.documentNo])).entries()].map(([id, no]) => (
                            onOpenDocument ? <button key={id} className="linky code" onClick={() => onOpenDocument(id!)}>{no ?? `#${id}`}</button> : <span key={id} className="code">{no}</span>
                          ))}
                        </td>
                        <td className="faint">{r.note ?? ""}</td>
                      </tr>
                    ))}
                    {!rows.length && <tr><td colSpan={7} className="faint">{hidden ? `計算書済 ${hidden} 行（「計算書済も出す」で表示）` : b.timing === "event" ? "まだ製造の報告はありません" : "待ちの行はありません（締めが無ければ作家の台帳で締めを作る）"}</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
        {authors.length > 0 && (
          <div className="panel-bd row" style={{ gap: 8, flexWrap: "wrap", borderTop: "1px solid var(--line, #ddd)" }}>
            <span className="faint">作者の計算書</span>
            {authors.map(([id, name]) => (
              <button key={id} className={`btn btn-sm${author?.partyId === id ? " primary" : ""}`} onClick={() => setAuthor(author?.partyId === id ? null : { partyId: id, partyName: name })}>{name} の未計算の行</button>
            ))}
          </div>
        )}
      </div>
      {author && <AuthorUnbilled partyId={author.partyId} tick={tick} onCompose={onCompose} />}
    </div>
  );
}

/** 作者の未計算の行（全作品）。選んで 1 枚の計算書に。 */
export function AuthorUnbilled({ partyId, tick = 0, onCompose }: {
  partyId: number; tick?: number;
  onCompose?: (conditionIds: number[], eventIds: number[], templateKey: string) => void;
}) {
  const [data, setData] = useState<{ partyName: string; rows: Unbilled[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => {
    setError(null);
    api.get<{ partyName: string; rows: Unbilled[] }>(`/royalty-map/authors/${partyId}`)
      .then((r) => { setData(r); setPicked(r.rows.map((x) => x.eventId)); })
      .catch((e: ApiError) => setError(e.message));
  }, [partyId, tick]);
  if (error) return <div className="alert">{error}</div>;
  if (!data) return <div className="panel"><div className="panel-bd faint">読み込み中…</div></div>;
  const chosen = data.rows.filter((r) => picked.includes(r.eventId));
  const total = chosen.reduce((n, r) => n + r.amount, 0);
  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>{data.partyName} の未計算の行</h2>
        <span className="faint">全作品の、まだ計算書に載っていない実績。選んで 1 枚の計算書にします（消費税・源泉・まとめ方は計算書で）</span>
      </div>
      <div className="tablewrap">
        <table className="table">
          <thead><tr><th><input type="checkbox" aria-label="すべて選ぶ" checked={picked.length === data.rows.length && data.rows.length > 0}
                                 onChange={(e) => setPicked(e.target.checked ? data.rows.map((r) => r.eventId) : [])} /></th>
            <th>作品</th><th>取引モデル・相手先</th><th>いつの分</th><th>版・地域</th><th className="num">受領額・数量</th><th className="num">許諾料</th><th>支払期日</th></tr></thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.eventId}>
                <td><input type="checkbox" checked={picked.includes(r.eventId)} aria-label={`${r.workTitle ?? ""} ${r.period ?? r.occurredOn} を選ぶ`}
                           onChange={(e) => setPicked((p) => e.target.checked ? [...p, r.eventId] : p.filter((x) => x !== r.eventId))} /></td>
                <td>{r.workTitle ?? "—"}</td>
                <td>{r.usageLabel}{r.outPartyName ? `・${r.outPartyName}` : ""}</td>
                <td>{r.period ?? r.occurredOn}</td>
                <td>{versionText(r)}</td>
                <td className="num">{r.grossAmount !== null ? yen(r.grossAmount) : `${qty(r.quantity)}${r.sampleQuantity ? `（非加算 ${qty(r.sampleQuantity)}）` : ""}`}</td>
                <td className="num">{yen(r.amount)}</td>
                <td>{r.payDueOn ?? <span className="faint">—</span>}</td>
              </tr>
            ))}
            {!data.rows.length && <tr><td colSpan={8} className="faint">未計算の行はありません</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="panel-bd row" style={{ gap: 8 }}>
        <span>選んだ {chosen.length} 行・許諾料 <b>{yen(total)}</b></span>
        {(() => {
          const dues = [...new Set(chosen.map((r) => r.payDueOn).filter(Boolean))].sort();
          return dues.length > 1
            ? <span className="warn">支払期日が {dues.join("・")} に分かれています（1 枚にすると遅い方の {dues[dues.length - 1]} が支払予定日）</span>
            : dues.length === 1 ? <span className="faint">支払予定日 {dues[0]}</span> : null;
        })()}
        <button className="btn primary" style={{ marginLeft: "auto" }} disabled={!chosen.length || !onCompose}
                onClick={() => onCompose?.([...new Set(chosen.map((r) => r.conditionId))], chosen.map((r) => r.eventId), "royalty_statement")}>
          選んだ行で計算書を作る（文書の画面へ）</button>
      </div>
    </div>
  );
}
