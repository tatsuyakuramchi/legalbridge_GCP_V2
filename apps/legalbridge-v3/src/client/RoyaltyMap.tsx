import React, { useEffect, useMemo, useState } from "react";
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
  payDueOn: string | null; feeKind: "royalty" | "advance" | null;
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
  payDueOn: string | null; feeKind: "royalty" | "advance" | null;
}

/** 名目の札（ロイヤリティ／アドバンス）。名目の無い実績は出さない。 */
export function FeeTag({ kind }: { kind: "royalty" | "advance" | null | undefined }) {
  if (!kind) return null;
  return <span className="tag" style={kind === "advance" ? { background: "#EFE6F7", color: "#6B3E8E" } : { background: "#E3ECF5", color: "#2F5D8A" }}>
    {kind === "advance" ? "アドバンス" : "ロイヤリティ"}</span>;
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

type FeeKind = "royalty" | "advance";
interface Draft {
  occurredOn: string; period: string; scheduleDue: string | null;
  language: string; regionsText: string; edition: string;
  gross: string; quantity: string; unit: string; sample: string; method: "unit" | "amount"; taxIncluded: boolean; note: string;
}

/** 待ちの期間（締め日 × 期間名）。版ごとの待ちの行を期間でまとめる。純粋関数。 */
export function waitingPeriods(rows: Array<{ status: string; occurredOn: string; period: string | null; languages: string[] }>):
  Array<{ due: string; label: string; languages: string[] }> {
  const m = new Map<string, { due: string; label: string; languages: string[] }>();
  for (const r of rows) {
    if (r.status !== "waiting") continue;
    const hit = m.get(r.occurredOn) ?? { due: r.occurredOn, label: r.period ?? r.occurredOn, languages: [] };
    hit.languages.push(...r.languages);
    m.set(r.occurredOn, hit);
  }
  return [...m.values()].sort((a, b) => a.due.localeCompare(b.due));
}

const stepLabel: React.CSSProperties = { minWidth: 132, fontWeight: 700 };
const stepRow: React.CSSProperties = { gap: 8, flexWrap: "wrap", alignItems: "center", borderTop: "1px solid var(--line, #ddd)", paddingTop: 8, paddingBottom: 8 };

/**
 * 作品 › 許諾料の計算書（単一入口）。上から 取引モデル → OUT先 → 名目 → 版と数字 の順に選んで「明細に足す」。
 * 足した明細は下に溜まり（作者の未計算の行。全作品）、作者ごとに計算書を作る。
 */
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
  const [busy, setBusy] = useState(false);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [blockKey, setBlockKey] = useState<string | null>(null);
  const [fee, setFee] = useState<FeeKind>("royalty");
  /** 支払期日は足しても引き継ぐ（同じ依頼の行は同じ期日）。 */
  const [payDueOn, setPayDueOn] = useState("");
  const today = new Date().toISOString().slice(0, 10);
  const emptyDraft = (b?: MapBlock | null): Draft => ({
    occurredOn: today, period: "", scheduleDue: null,
    language: b && b.languages.length === 1 ? b.languages[0]! : "", regionsText: b && b.regions.length === 1 ? b.regions[0]! : "", edition: "",
    gross: "", quantity: "", sample: "", method: "unit",
    unit: String(b ? (b.usageType === "oem" ? b.out?.unitAmount ?? b.ins[0]?.unitAmount ?? "" : b.usageType === "in_house" ? b.ins[0]?.unitAmount ?? "" : "") : ""),
    taxIncluded: false, note: ""
  });
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    setError(null);
    api.get<RoyaltyMapData>(`/works/${workId}/royalty-map`).then(setData).catch((e: ApiError) => setError(e.message));
  }, [workId, tick]);
  useEffect(() => { setData(null); setUsage(null); setBlockKey(null); setMsg(null); setFee("royalty"); }, [workId]);

  const blocks = data?.blocks ?? [];
  const usages = useMemo(() => [...new Set(blocks.map((b) => b.usageType))], [data]);
  const usageBlocks = blocks.filter((b) => b.usageType === usage);
  const block = usageBlocks.find((b) => b.key === blockKey) ?? null;
  // 取引モデルが 1 つ・OUT先が 1 つなら、選んだ状態で始める。
  useEffect(() => { if (data && !usage && usages.length === 1) setUsage(usages[0]!); }, [data, usages.length]);
  useEffect(() => {
    if (!usage) return;
    if (!usageBlocks.some((b) => b.key === blockKey)) setBlockKey(usageBlocks.length === 1 ? usageBlocks[0]!.key : null);
  }, [usage, data]);
  useEffect(() => { setDraft(emptyDraft(block)); }, [blockKey, fee]);

  const authors = useMemo(() => {
    const m = new Map<number, string>();
    for (const b of blocks) for (const c of b.ins) m.set(c.partyId, c.partyName);
    return [...m.entries()];
  }, [data]);

  if (error) return <div className="alert">{error}</div>;
  if (!data) return <div className="panel"><div className="panel-bd faint">読み込み中…</div></div>;

  const periods = block ? waitingPeriods(block.rows) : [];
  const periodic = block?.timing === "periodic";
  const amountMode = block ? (block.usageType === "sublicense" || (block.usageType === "oem" && draft.method === "amount")) : true;
  const basis = block ? draftBasis(block.usageType, draft) : null;
  const canAdd = !!block && block.ins.length > 0 && (block.out !== null || block.usageType === "in_house");

  async function add() {
    if (!block) return;
    setBusy(true); setMsg(null);
    try {
      await api.post("/royalty-map/entries", {
        workId, usageType: block.usageType, outConditionId: block.out?.id ?? null, feeKind: fee,
        occurredOn: draft.occurredOn, period: draft.period.trim() || null, scheduleDue: fee === "royalty" ? draft.scheduleDue : null,
        languages: draft.language ? [draft.language] : [], regions: splitList(draft.regionsText), edition: draft.edition.trim() || null,
        grossAmount: amountMode ? numOf(draft.gross) : null,
        quantity: amountMode ? null : numOf(draft.quantity),
        unitAmount: amountMode ? null : numOf(draft.unit),
        sampleQuantity: amountMode ? null : numOf(draft.sample),
        taxIncluded: block.usageType === "in_house" ? null : draft.taxIncluded,
        payDueOn: payDueOn || null, note: draft.note.trim() || null
      });
      // 続けて足せるように、版と数字だけ空にする（期間・発生日・期日はそのまま）。次の版を選んでおく。
      const rest = block.languages.filter((l) => l !== draft.language);
      setDraft({ ...draft, language: rest.length === 1 ? rest[0]! : "", gross: "", quantity: "", sample: "", note: "" });
      setMsg("明細に足しました。続けて足せます（版・数字を入れて「明細に足す」）"); setTick((t) => t + 1);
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
  async function skipPeriod(due: string) {
    if (!block) return;
    setBusy(true); setMsg(null);
    try {
      const seen = new Set<string>();
      for (const r of block.rows.filter((x) => x.status === "waiting" && x.occurredOn === due)) {
        for (const s of r.schedules) {
          const k = `${s.conditionId}:${s.scheduleId}`;
          if (seen.has(k)) continue; seen.add(k);
          await api.post("/royalty-ledger/skips", { conditionId: s.conditionId, scheduleId: s.scheduleId, reason: "許諾料の計算書で報告なし" });
        }
      }
      setMsg("報告なしにしました"); setTick((t) => t + 1);
    } catch (e) { setMsg((e as ApiError).message); } finally { setBusy(false); }
  }

  const valueOf = (b: MapBlock, r: MapRow) => {
    if (r.grossAmount !== null) return <span>{yen(r.grossAmount)}</span>;
    return <span>{qty(r.quantity)} × {yen(r.unitAmount)}{r.sampleQuantity ? <span className="faint">（非加算 {qty(r.sampleQuantity)}）</span> : null}
      <div className="faint">{yen(Math.max(0, (r.quantity ?? 0) - (r.sampleQuantity ?? 0)) * (r.unitAmount ?? 0))}{b.usageType === "oem" ? "（卸代金）" : "（売上）"}</div></span>;
  };
  const chip = (on: boolean, label: React.ReactNode, onClick: () => void, key?: string) => (
    <button key={key} type="button" className="chip" aria-pressed={on} onClick={onClick}
            style={on ? { background: "var(--ink, #16202A)", color: "#fff", borderColor: "var(--ink, #16202A)" } : undefined}>{label}</button>
  );
  const history = block ? block.rows.filter((r) => r.status !== "waiting") : [];

  return (
    <div className="stack">
      {(data.duplicates.length > 0 || data.problems.length > 0) && (
        <div className="note warn stack" style={{ gap: 4 }}>
          {data.duplicates.length > 0 && <span>題名が同じ作品がほかに {data.duplicates.length} 点あります（{data.duplicates.map((d) => `${d.workCode ?? `#${d.id}`} 条件 ${d.conditionCount} 本`).join("・")}）。条件の付いた作品へまとめてから入れてください。</span>}
          {data.problems.map((p) => <span key={p}>・{p}</span>)}
          {onOpenFlow && <button className="linky" style={{ alignSelf: "flex-start" }} onClick={onOpenFlow}>権利とお金の流れで直す</button>}
        </div>
      )}

      <div className="panel">
        <div className="panel-hd">
          <h2>許諾料の計算書を作る</h2>
          <span className="faint">上から順に選んで「明細に足す」。足した明細は下に溜まり、作者ごとに計算書にします</span>
        </div>
        {!blocks.length && (
          <div className="panel-bd faint">この作品にボードゲームの作者の条件（自社製造・自社販売／自社製造・他社販売／再許諾）がありません。
            {onOpenFlow && <button className="linky" onClick={onOpenFlow}>権利とお金の流れで条件を足す</button>}</div>
        )}
        {blocks.length > 0 && (
          <div className="panel-bd stack" style={{ gap: 0, paddingTop: 0, paddingBottom: 0 }}>
            <div className="row" style={{ ...stepRow, borderTop: 0 }}>
              <span style={stepLabel}>1 取引モデル</span>
              {(["sublicense", "oem", "in_house"] as Usage[]).filter((u) => usages.includes(u)).map((u) => {
                const b = blocks.find((x) => x.usageType === u)!;
                return chip(usage === u, <>{b.label} <small style={{ opacity: 0.75 }}>{b.ins.map((c) => `${c.partyName} ${c.ratePct ?? "—"}%`).join("・")}</small></>, () => setUsage(u), u);
              })}
              {onOpenFlow && <button className="linky" onClick={onOpenFlow}>＋ 作者の条件を足す</button>}
            </div>
            {usage && (
              <div className="row" style={stepRow}>
                <span style={stepLabel}>2 OUT先</span>
                {usageBlocks.map((b) => chip(blockKey === b.key,
                  b.out ? <>{b.out.partyName} <small style={{ opacity: 0.75 }}>{[b.out.languages.join("・"), b.out.regions.join("・")].filter(Boolean).join("／")}</small></>
                    : b.usageType === "in_house" ? "当社（自社販売）" : "（OUT先の条件なし）",
                  () => setBlockKey(b.key), b.key))}
                {usage !== "in_house" && onOpenFlow && <button className="linky" onClick={onOpenFlow}>＋ OUT先を足す</button>}
                {block?.out && onOpenCondition && <button className="linky faint" onClick={() => onOpenCondition(block.out!.id)}>条件 {block.out.conditionNo ?? ""} を開く</button>}
              </div>
            )}
            {block && !canAdd && (
              <div className="row" style={stepRow}><span className="bad">このかたまりには{block.ins.length ? "OUT先の条件" : "作者の条件"}がありません。先に「権利とお金の流れ」で足してください。</span></div>
            )}
            {block && canAdd && (
              <div className="row" style={stepRow}>
                <span style={stepLabel}>3 名目</span>
                {chip(fee === "royalty", "ロイヤリティ（期間・製造ごとの報告）", () => setFee("royalty"), "r")}
                {chip(fee === "advance", "アドバンス（初回・前払い）", () => setFee("advance"), "a")}
                <span className="faint">{fee === "advance"
                  ? "期間に結びません。後のロイヤリティから差し引かず、別建てで払います"
                  : periodic ? "時限式：待ちの期間を選ぶか、期間を書きます" : "イベント式：製造・発生のたびに足します"}</span>
              </div>
            )}
            {block && canAdd && fee === "royalty" && periodic && (
              <div className="row" style={stepRow}>
                <span style={stepLabel}>　期間</span>
                {periods.map((p) => (
                  <span key={p.due} className="row" style={{ gap: 2 }}>
                    {chip(draft.scheduleDue === p.due, <>{p.label} <small style={{ opacity: 0.75 }}>待ち{p.languages.length ? `（${p.languages.join("・")}）` : ""}</small></>,
                      () => setDraft({ ...draft, scheduleDue: p.due, occurredOn: p.due, period: p.label }))}
                    <button className="linky faint" disabled={busy} title="この期間は報告が来なかった" onClick={() => void skipPeriod(p.due)}>報告なし</button>
                  </span>
                ))}
                {chip(draft.scheduleDue === null, periods.length ? "ほかの期間" : "期間を書く", () => setDraft({ ...draft, scheduleDue: null }))}
                {!periods.length && <span className="faint">待ちの期間はありません（締めが無い条件は、期間を書いて足します）</span>}
              </div>
            )}
            {block && canAdd && (
              <div className="stack" style={{ ...stepRow, background: "#FFFDF2", margin: "0 -16px", padding: "10px 16px" }}>
                <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                  <span style={stepLabel}>4 版と数字</span>
                  <label>{fee === "advance" ? "名目の名前" : periodic ? "いつの分（期間）" : "いつの分（刷など）"}
                    <input value={draft.period} style={{ width: 150 }}
                           placeholder={fee === "advance" ? "初回アドバンス" : periodic ? "例：2026年7〜9月" : "例：第3刷"}
                           onChange={(e) => setDraft({ ...draft, period: e.target.value })} /></label>
                  <label>{fee === "advance" ? "入金日" : periodic ? "発生日（締め日）" : "製造日・発生日"}
                    <input type="date" value={draft.occurredOn} onChange={(e) => setDraft({ ...draft, occurredOn: e.target.value })} /></label>
                  {block.languages.length > 0 && (
                    <label>版（言語）
                      <select value={draft.language} onChange={(e) => setDraft({ ...draft, language: e.target.value })}>
                        <option value="">{block.languages.length > 1 ? "選ぶ" : "（指定なし）"}</option>
                        {block.languages.map((l) => <option key={l} value={l}>{l}版</option>)}
                      </select></label>
                  )}
                  {block.usageType !== "in_house" && (
                    <label>許諾地域<input value={draft.regionsText} placeholder={block.regions.length ? block.regions.join("・") : "例：北米・欧州"} style={{ width: 140 }}
                                          onChange={(e) => setDraft({ ...draft, regionsText: e.target.value })} /></label>
                  )}
                  {block.usageType !== "in_house" && (
                    <label>版名<input value={draft.edition} placeholder="例：FF版" style={{ width: 100 }} onChange={(e) => setDraft({ ...draft, edition: e.target.value })} /></label>
                  )}
                </div>
                <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
                  <span style={stepLabel} />
                  {block.usageType === "oem" && (
                    <span className="row" style={{ gap: 8 }}>
                      <label className="row" style={{ gap: 3 }}><input type="radio" checked={draft.method === "unit"} onChange={() => setDraft({ ...draft, method: "unit" })} />製造数 × 受領価格</label>
                      <label className="row" style={{ gap: 3 }}><input type="radio" checked={draft.method === "amount"} onChange={() => setDraft({ ...draft, method: "amount" })} />卸代金の金額</label>
                    </span>
                  )}
                  {amountMode ? (
                    <label>{block.usageType === "sublicense" ? "受領額（再許諾料）" : "卸代金（受領額）"}<input value={draft.gross} inputMode="numeric" style={{ width: 130 }}
                                     onChange={(e) => setDraft({ ...draft, gross: e.target.value })} /></label>
                  ) : (
                    <>
                      <label>{block.usageType === "oem" ? "製造数" : "販売数"}<input value={draft.quantity} inputMode="numeric" style={{ width: 100 }} onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} /></label>
                      <label>非加算個数<input value={draft.sample} inputMode="numeric" placeholder="見本など" style={{ width: 90 }} onChange={(e) => setDraft({ ...draft, sample: e.target.value })} /></label>
                      <label>{block.usageType === "oem" ? "受領価格（1 個あたり）" : "基準価格"}<input value={draft.unit} inputMode="numeric" style={{ width: 110 }} onChange={(e) => setDraft({ ...draft, unit: e.target.value })} /></label>
                    </>
                  )}
                  {block.usageType !== "in_house" && (
                    <label className="row" style={{ gap: 3 }}><input type="checkbox" checked={draft.taxIncluded} onChange={(e) => setDraft({ ...draft, taxIncluded: e.target.checked })} />税込（割り戻す）</label>
                  )}
                  <label>支払期日（作者へ）<input type="date" value={payDueOn} onChange={(e) => setPayDueOn(e.target.value)} /></label>
                  <label style={{ flex: "1 1 160px" }}>メモ<input value={draft.note} placeholder="依頼の番号など" onChange={(e) => setDraft({ ...draft, note: e.target.value })} /></label>
                </div>
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <span style={stepLabel} />
                  <span className="faint">試算：{basis === null ? "—" : block.ins.map((c) => `${c.partyName} ${c.ratePct ?? 0}% → ${yen(Math.floor((basis * (c.ratePct ?? 0)) / 100))}`).join("・")}（端数・税込の割戻しは足すときに計算）</span>
                  <button className="btn primary" style={{ marginLeft: "auto" }} disabled={busy} onClick={() => void add()}>明細に足す</button>
                </div>
              </div>
            )}
          </div>
        )}
        {msg && <div className="panel-bd" style={{ paddingTop: 0 }}><div className="note">{msg}</div></div>}
        {block && history.length > 0 && (
          <div className="panel-bd" style={{ borderTop: "1px solid var(--line, #ddd)" }}>
            <button className="linky" onClick={() => setShowHistory(!showHistory)}>{showHistory ? "▾" : "▸"} これまでの分（{block.out?.partyName ?? "当社"}・{history.length} 行）</button>
            {showHistory && (
              <div className="tablewrap" style={{ marginTop: 6 }}>
                <table className="table">
                  <thead><tr><th>名目・いつの分</th><th>版・地域</th><th>入れた値</th><th>作者への許諾料</th><th>支払期日</th><th>状態</th><th>メモ</th></tr></thead>
                  <tbody>
                    {history.map((r) => (
                      <tr key={r.key}>
                        <td><FeeTag kind={r.feeKind} /> {r.period ?? r.occurredOn}<div className="faint">{r.occurredOn}</div></td>
                        <td>{versionText(r)}</td>
                        <td>{valueOf(block, r)}</td>
                        <td>{r.authors.map((a) => <div key={a.eventId}>{a.partyName} <b>{yen(a.amount)}</b></div>)}</td>
                        <td>{r.payDueOn ?? <span className="faint">—</span>}</td>
                        <td>
                          {r.status === "entered" && <span className="row" style={{ gap: 6 }}><span className="tag ok">未計算</span>
                            <button className="linky" disabled={busy} onClick={() => void cancelRow(r)}>取り消す</button></span>}
                          {r.status === "issued" && [...new Map(r.authors.filter((a) => a.documentId).map((a) => [a.documentId, a.documentNo])).entries()].map(([id, no]) => (
                            onOpenDocument ? <button key={id} className="linky code" onClick={() => onOpenDocument(id!)}>{no ?? `#${id}`}</button> : <span key={id} className="code">{no}</span>
                          ))}
                        </td>
                        <td className="faint">{r.note ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
      {authors.map(([id]) => <AuthorUnbilled key={id} partyId={id} tick={tick} onCompose={onCompose} onChanged={() => setTick((t) => t + 1)} />)}
    </div>
  );
}

/** 作者の未計算の行（全作品）。選んで 1 枚の計算書に。 */
export function AuthorUnbilled({ partyId, tick = 0, onCompose, onChanged }: {
  partyId: number; tick?: number;
  onCompose?: (conditionIds: number[], eventIds: number[], templateKey: string) => void;
  /** 行を取り消したあと（上の表を引き直す）。 */
  onChanged?: () => void;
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
  async function cancel(r: Unbilled) {
    const reason = window.prompt("この明細を取り消す理由", "入れ間違い");
    if (!reason) return;
    try {
      await api.post(`/conditions/${r.conditionId}/events/${r.eventId}/void`, { reason });
      onChanged?.();
    } catch (e) { setError((e as ApiError).message); }
  }
  if (error) return <div className="alert">{error}</div>;
  if (!data) return <div className="panel"><div className="panel-bd faint">読み込み中…</div></div>;
  const chosen = data.rows.filter((r) => picked.includes(r.eventId));
  const total = chosen.reduce((n, r) => n + r.amount, 0);
  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>{data.partyName} 宛ての明細（未計算）</h2>
        <span className="faint">足した明細が溜まります（ほかの作品の分も）。選んで 1 枚の計算書にします（消費税・源泉は計算書で）</span>
      </div>
      <div className="tablewrap">
        <table className="table">
          <thead><tr><th><input type="checkbox" aria-label="すべて選ぶ" checked={picked.length === data.rows.length && data.rows.length > 0}
                                 onChange={(e) => setPicked(e.target.checked ? data.rows.map((r) => r.eventId) : [])} /></th>
            <th>作品</th><th>取引モデル・OUT先</th><th>名目・いつの分</th><th>版・地域</th><th className="num">受領額・数量</th><th className="num">許諾料</th><th>支払期日</th><th /></tr></thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.eventId}>
                <td><input type="checkbox" checked={picked.includes(r.eventId)} aria-label={`${r.workTitle ?? ""} ${r.period ?? r.occurredOn} を選ぶ`}
                           onChange={(e) => setPicked((p) => e.target.checked ? [...p, r.eventId] : p.filter((x) => x !== r.eventId))} /></td>
                <td>{r.workTitle ?? "—"}</td>
                <td>{r.usageLabel}{r.outPartyName ? `・${r.outPartyName}` : ""}</td>
                <td><FeeTag kind={r.feeKind} /> {r.period ?? r.occurredOn}</td>
                <td>{versionText(r)}</td>
                <td className="num">{r.grossAmount !== null ? yen(r.grossAmount) : `${qty(r.quantity)}${r.sampleQuantity ? `（非加算 ${qty(r.sampleQuantity)}）` : ""}`}</td>
                <td className="num">{yen(r.amount)}</td>
                <td>{r.payDueOn ?? <span className="faint">—</span>}</td>
                <td><button className="linky" onClick={() => void cancel(r)}>取り消す</button></td>
              </tr>
            ))}
            {!data.rows.length && <tr><td colSpan={9} className="faint">未計算の明細はありません（上で足すとここに溜まります）</td></tr>}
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
