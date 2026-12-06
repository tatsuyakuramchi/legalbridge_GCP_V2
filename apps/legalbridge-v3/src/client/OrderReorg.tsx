import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api.js";
import { SearchSelect, searchParties, type SearchOption } from "./SearchSelect.js";
import { searchMatters } from "./MatterAxis.js";

/**
 * 過去の発注を整理して発注台帳に取り込む（2026-12-02）。
 *
 * 既存の発注書（文書）から起こすと、文書に条件が結び付いていない・古い版の条件に結び付いている・文書の上で直した値が落ちる、
 * で条件明細がうまく取り込めなかった。ここでは文書に頼らず、**条件明細を直接読む**。既存の文書は番号だけ引用する。
 *
 *   ① 相手先・案件・既存の発注書／業務委託の単体契約のどれかで絞る → 業務委託の条件明細が表に並ぶ
 *      （過去分として閉じた条件も。旧版・無効は出ない）。相手先と案件は重ねて絞れる。
 *      発注書を選ぶと、その発注書に結び付いた条件が出て、番号と日付が引用の欄に入る
 *   ② 値がいまの実態と違えば、この表の上で直す（画面を移らない）。直した行は「保存」で条件明細に上書きする
 *      （実績・支払があっても上書きする。払った支払・決定済みの文書は変わらないので、過去の書類と数字が合わなくなることがある）
 *   ③ 載せる条件を選び、もとの発注書の番号（引用。1 冊に 1 つ）と件名を入れて、台帳を作る
 */

interface Row {
  id: number; conditionNo: string | null; name: string; status: string; closed: boolean;
  counterparty: { id: number; name: string } | null;
  contractForm: string | null; pricingModel: string; ratePct: number | null;
  unitAmount: number | null; quantity: number | null; unitLabel: string | null; flatAmount: number | null; currency: string;
  deliveryDue: string | null; termStart: string | null; termEnd: string | null;
  deliverableOwnership: string | null; spec: string | null; periodUnitLabel: string | null;
  rounds: number; olderVersions?: number; events: number; payments: number;
  /** レベニューシェアで、初回の算定からイニシャルを差し引くか。 */
  initialOffset?: boolean;
  order: { id: number; orderNo: string } | null;
  orderDocuments: string[];
}
/** 表で直す値（文字のまま持ち、保存のときに数・日付にする）。 */
type Draft = Record<EditKey, string>;
type EditKey = "name" | "contractForm" | "pricingModel" | "unitAmount" | "quantity" | "unitLabel" | "flatAmount" | "ratePct"
  | "deliveryDue" | "termStart" | "termEnd" | "deliverableOwnership" | "spec" | "periodUnitLabel" | "periodCount" | "initialOffset";

const PRICING: Array<[string, string]> = [["unit_rate", "固定（単価 × 数量）"], ["fixed", "固定（定額）"], ["subscription", "定期払い"], ["revenue_rate", "ロイヤリティ"]];
const draftOf = (r: Row): Draft => ({
  name: r.name, contractForm: r.contractForm ?? "", pricingModel: r.pricingModel,
  unitAmount: r.unitAmount === null ? "" : String(r.unitAmount), quantity: r.quantity === null ? "" : String(r.quantity),
  unitLabel: r.unitLabel ?? "", flatAmount: r.flatAmount === null ? "" : String(r.flatAmount),
  ratePct: r.ratePct === null ? "" : String(r.ratePct),
  deliveryDue: r.deliveryDue ?? "", termStart: r.termStart ?? "", termEnd: r.termEnd ?? "",
  deliverableOwnership: r.deliverableOwnership ?? "", spec: r.spec ?? "", periodUnitLabel: r.periodUnitLabel ?? "",
  periodCount: r.rounds ? String(r.rounds) : "",
  initialOffset: r.initialOffset === false ? "no" : "yes"
});
/** 既存の発注書・業務委託の単体契約（GET /orders/reorg/sources）。 */
interface Source {
  kind: "document" | "agreement"; id: number; documentNo: string | null; title: string | null;
  counterparty: string | null; counterpartyId: number | null; issuedOn: string | null; conditions: number | null;
}
const NUM: EditKey[] = ["unitAmount", "quantity", "flatAmount", "ratePct", "periodCount"];
const numOf = (v: string) => { const n = Number(v.replace(/[,，¥￥\s]/g, "")); return Number.isFinite(n) ? n : null; };

/** 直したところだけを、条件明細を直す口の形にする。 */
function patchOf(base: Draft, cur: Draft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(cur) as EditKey[]) {
    if (cur[k] === base[k]) continue;
    const v = cur[k].trim();
    if (k === "periodCount") { if (v !== "" && numOf(v)) out[k] = numOf(v); }
    else if (k === "initialOffset") out[k] = v !== "no";
    else if (k === "pricingModel" || k === "name") out[k] = v;
    else if (NUM.includes(k)) out[k] = v === "" ? null : numOf(v);
    else out[k] = v === "" ? null : v;
  }
  // 算定方式を変えたら、その方式に要る値も一緒に送る（別々に保存すると、方式と値が食い違う瞬間ができて断られる）。
  if (out.pricingModel !== undefined) {
    for (const k of ["unitAmount", "quantity", "flatAmount", "ratePct"] as EditKey[]) {
      if (out[k] === undefined) out[k] = cur[k].trim() === "" ? null : numOf(cur[k]);
    }
  }
  // 定期払いの期間・1 回あたりの額を直したら、回も組み直す（回数はそのまま送る）。
  if ((cur.pricingModel === "subscription" || cur.pricingModel === "fixed") && out.periodCount === undefined && numOf(cur.periodCount)
      && (out.termStart !== undefined || out.termEnd !== undefined || out.flatAmount !== undefined || out.pricingModel !== undefined)) {
    out.periodCount = numOf(cur.periodCount);
  }
  return out;
}

export function OrderReorg({ onCreated, onClose, orderId, onSaved }: {
  onCreated?: (orderId: number) => void; onClose: () => void;
  /** 発注台帳の明細タブに埋め込むとき：その台帳に載っている条件明細だけを出し、直すことだけをする（探す・台帳を作る は出さない）。 */
  orderId?: number;
  /** 条件明細を保存したあと（台帳の表と紙を読み直す）。 */
  onSaved?: () => void;
}) {
  const embedded = orderId !== undefined;
  const [partyId, setPartyId] = useState("");
  const [partyName, setPartyName] = useState<string | null>(null);
  const [matterId, setMatterId] = useState("");
  /** 既存の発注書・単体契約から（"document:492"・"agreement:31"）。選んだら相手先・案件の絞りは外す。 */
  const [sourceKey, setSourceKey] = useState("");
  const [sources, setSources] = useState<Record<string, Source>>({});
  const source = sourceKey ? sources[sourceKey] ?? null : null;
  const filtered = Boolean(embedded || partyId || matterId || sourceKey);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [citeNo, setCiteNo] = useState("");
  const [citeOn, setCiteOn] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<Record<number, string>>({});
  const [saved, setSaved] = useState<Record<number, boolean>>({});

  const load = useCallback(async (keepDrafts = false) => {
    const p = new URLSearchParams();
    if (partyId) p.set("partyId", partyId);
    if (matterId) p.set("matterId", matterId);
    const [kind, id] = sourceKey.split(":");
    if (kind === "document") p.set("documentId", id);
    if (kind === "agreement") p.set("agreementId", id);
    if (embedded) p.set("orderId", String(orderId));
    if (![...p.keys()].length) { setRows(null); return; }
    setError(null); if (!keepDrafts) setRows(null);
    try {
      const r = await api.get<{ conditions: Row[] }>(`/orders/reorg/conditions?${p}`);
      setRows(r.conditions);
      setDrafts((d) => Object.fromEntries(r.conditions.map((c) => [c.id, keepDrafts && d[c.id] && dirty(c, d[c.id]) ? d[c.id] : draftOf(c)])));
    } catch (e) { setError((e as Error).message); }
  }, [partyId, matterId, sourceKey, embedded, orderId]);

  const searchSources = useCallback(async (q: string): Promise<SearchOption[]> => {
    const r = await api.get<{ sources: Source[] }>(`/orders/reorg/sources?q=${encodeURIComponent(q)}`);
    setSources((s) => ({ ...s, ...Object.fromEntries(r.sources.map((x) => [`${x.kind}:${x.id}`, x])) }));
    return r.sources.map((x) => ({
      value: `${x.kind}:${x.id}`,
      label: `${x.documentNo ?? `#${x.id}`} ${x.title ?? ""}`.trim(),
      hint: [x.kind === "document" ? "発注書" : "単体契約", x.counterparty, x.issuedOn,
             x.kind === "document" ? (x.conditions ? `条件 ${x.conditions}` : "条件の結び付きなし") : null].filter(Boolean).join("／")
    }));
  }, []);
  /** 発注書・単体契約を選ぶ。発注書なら番号と日付を引用の欄に入れる。 */
  const pickSource = (key: string, found?: Source) => {
    setSourceKey(key);
    if (!key) return;
    setPartyId(""); setPartyName(null); setMatterId("");
    const s = found ?? sources[key];
    if (s?.kind === "document") { setCiteNo(s.documentNo ?? ""); setCiteOn(s.issuedOn ?? ""); }
  };
  /** 発注書に条件が結び付いていないとき：その相手先の条件明細に切り替える（引用の番号は残す）。 */
  const fallbackToParty = () => {
    if (!source?.counterpartyId) return;
    setPartyName(source.counterparty); setPartyId(String(source.counterpartyId)); setSourceKey("");
  };

  useEffect(() => { setPicked(new Set()); setSaved({}); setRowError({}); void load(); }, [load]);

  const set = (id: number, k: EditKey, v: string) => {
    setDrafts((d) => ({ ...d, [id]: { ...d[id], [k]: v } }));
    setSaved((s) => ({ ...s, [id]: false }));
  };
  const dirtyIds = useMemo(() => (rows ?? []).filter((r) => drafts[r.id] && dirty(r, drafts[r.id])).map((r) => r.id), [rows, drafts]);

  async function saveRow(r: Row): Promise<boolean> {
    const patch = patchOf(draftOf(r), drafts[r.id]);
    if (!Object.keys(patch).length) return true;
    try {
      await api.patch(`/orders/reorg/conditions/${r.id}`, patch);
      setRowError((e) => { const n = { ...e }; delete n[r.id]; return n; });
      setSaved((s) => ({ ...s, [r.id]: true }));
      onSaved?.();
      return true;
    } catch (e) { setRowError((x) => ({ ...x, [r.id]: (e as Error).message })); return false; }
  }
  async function saveAll() {
    if (!rows) return;
    setBusy(true);
    let ok = true;
    for (const r of rows.filter((x) => dirtyIds.includes(x.id))) ok = (await saveRow(r)) && ok;
    await load(!ok);
    setBusy(false);
    return ok;
  }
  async function create() {
    if (!rows) return;
    setBusy(true); setError(null);
    try {
      // 直しかけの行があれば、先に条件明細へ保存する（台帳は条件明細の値で明細を組む）。
      if (dirtyIds.length && !(await saveAll())) { setError("保存できなかった行があります。行の赤い文を確かめてください"); setBusy(false); return; }
      const r = await api.post<{ orders: Array<{ id: number; orderNo: string }> }>("/orders/from-conditions", {
        conditionIds: [...picked], title: title.trim() || null,
        supersedesDocumentNo: citeNo.trim() || null, supersedesIssuedOn: citeOn || null
      });
      onCreated?.(r.orders[0].id);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  const candidates = [...new Set((rows ?? []).filter((r) => picked.has(r.id)).flatMap((r) => r.orderDocuments))];
  const free = (rows ?? []).filter((r) => !r.order);
  const cell = (r: Row, k: EditKey, opts: { width?: number; right?: boolean; type?: string; placeholder?: string } = {}) => (
    <input value={drafts[r.id]?.[k] ?? ""} type={opts.type ?? "text"} placeholder={opts.placeholder}
           style={{ width: opts.width ?? 90, ...(opts.right ? { textAlign: "right" } : {}) }}
           onChange={(e) => set(r.id, k, e.target.value)} />
  );

  return (
    <div className="panel">
      <div className="panel-hd"><h2>{embedded ? "条件明細を直す" : "過去の発注を整理して取り込む"}</h2>
        <span className="faint">{embedded
          ? "この台帳に載っている条件明細を、ここで直します（条件明細の画面に移りません）。直した値は条件明細に上書きされ、台帳で個別に入れていない欄に出ます"
          : "条件明細を直接読みます。既存の発注書は番号だけ引用します（文書の中身は読みません）"}</span>
        <span style={{ flex: 1 }} />
        <button className="btn btn-sm" onClick={onClose}>閉じる</button></div>
      <div className="panel-bd stack" style={{ gap: 10 }}>
        {error && <div className="alert">{error}</div>}
        {!embedded && <>
        <div className="row" style={{ gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <b>① 条件明細を探す</b>
          <span className="faint">相手先・案件で絞るか（重ねて絞れます）、既存の発注書・業務委託の単体契約から探します</span>
        </div>
        <div className="row" style={{ gap: 10, alignItems: "end", flexWrap: "wrap" }}>
          <label className="stack" style={{ flex: "1 1 240px", maxWidth: 360 }}>相手先（受注者）
            <SearchSelect value={partyId} valueLabel={partyName} emptyLabel="（絞らない）" search={searchParties} placeholder="取引先を探す"
                          onChange={(v, o) => { setPartyId(v); setPartyName(o?.label ?? null); if (v) setSourceKey(""); }} />
          </label>
          <label className="stack" style={{ flex: "1 1 240px", maxWidth: 360 }}>案件
            <SearchSelect value={matterId} emptyLabel="（絞らない）" search={searchMatters([])} placeholder="案件を探す（番号・件名）"
                          onChange={(v) => { setMatterId(v); if (v) setSourceKey(""); }} />
          </label>
          <label className="stack" style={{ flex: "1 1 280px", maxWidth: 440 }}>既存の発注書・業務委託の単体契約から
            <SearchSelect value={sourceKey} emptyLabel="（使わない）" search={searchSources} placeholder="番号・件名・相手先で探す"
                          valueLabel={source ? `${source.documentNo ?? `#${source.id}`} ${source.title ?? ""}`.trim() : null}
                          onChange={(v) => pickSource(v)} />
          </label>
        </div>
        {source && (
          <span className="faint">
            {source.kind === "document"
              ? `発注書 ${source.documentNo ?? `#${source.id}`}（${source.counterparty ?? "相手先 不明"}）に結び付いた条件明細を出しています。番号と日付は③の引用の欄に入れました`
              : `単体契約 ${source.documentNo ?? `#${source.id}`}（${source.counterparty ?? "相手先 不明"}）に載っている条件明細を出しています`}
          </span>
        )}
        </>}
        {filtered && rows === null && !error && <span className="faint">読み込んでいます…</span>}
        {rows && rows.length === 0 && (source?.kind === "document"
          ? <div className="note row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span>この発注書には、条件明細が結び付いていません（取り込んだ発注書・古い発注書でよくあります）。相手先の条件明細から選べます。引用の番号はそのまま残ります。</span>
              {source.counterpartyId && <button className="btn btn-sm primary" onClick={fallbackToParty}>{source.counterparty} の条件明細を出す</button>}
            </div>
          : <div className="note">この絞り方に合う業務委託の条件明細はありません。絞り方を変えるか、先に条件明細を登録してください。</div>)}
        {rows && rows.length > 0 && (
          <>
            <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              {!embedded && <b>② 条件明細を確かめて、違っていれば直す</b>}
              <span className="faint">この表の上で直せます。直した行は条件明細に上書きします（実績・支払がある行も。過去の書類とは数字が合わなくなることがあります）</span>
              <span style={{ flex: 1 }} />
              {dirtyIds.length > 0 && <button className="btn btn-sm primary" disabled={busy} onClick={() => void saveAll()}>直した {dirtyIds.length} 行を保存</button>}
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="table" style={{ minWidth: 1500 }}>
                <thead><tr>
                  {!embedded && <th style={{ width: 30 }}>
                    <input type="checkbox" aria-label="載せられる条件をすべて選ぶ" checked={free.length > 0 && free.every((r) => picked.has(r.id))}
                           onChange={(e) => setPicked(e.target.checked ? new Set(free.map((r) => r.id)) : new Set())} /></th>}
                  <th>条件</th><th>品目名</th><th>契約形式</th><th>算定方式</th>
                  <th className="num">単価</th><th className="num">数量</th><th>単位</th><th className="num">定額</th><th className="num">料率%</th>
                  <th>納期</th><th>期間 開始</th><th>期間 終了</th><th className="num">回数</th><th>定期の単位</th><th>帰属</th><th>仕様</th><th></th>
                </tr></thead>
                <tbody>
                  {rows.map((r) => {
                    const d = drafts[r.id]; if (!d) return null;
                    const changed = dirty(r, d);
                    const pm = d.pricingModel;
                    return (
                      <tr key={r.id} className={rowError[r.id] ? "overdue" : ""}>
                        {!embedded && <td>{r.order
                          ? <span title={`もう発注台帳 ${r.order.orderNo} に載っています`}>—</span>
                          : <input type="checkbox" checked={picked.has(r.id)} aria-label={`${r.name} を載せる`}
                                   onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n; })} />}</td>}
                        <td style={{ minWidth: 150 }}>
                          <div className="code">{r.conditionNo ?? `#${r.id}`}</div>
                          {!partyId && r.counterparty && <div className="faint" style={{ fontSize: 11.5 }}>{r.counterparty.name}</div>}
                          <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                            {r.closed && <span className="tag">過去分（閉じた）</span>}
                            {r.status !== "active" && <span className="tag">{r.status === "draft" ? "下書き" : "予約"}</span>}
                            {r.events > 0 && <span className="tag warn" title="実績があります。値を直すと、過去の検収書と数字が合わなくなることがあります">実績 {r.events}</span>}
                            {r.payments > 0 && <span className="tag warn" title="支払があります。値を直しても、立てた支払は変わりません">支払 {r.payments}</span>}
                            {!embedded && r.order && <span className="tag accent">台帳 {r.order.orderNo}</span>}
                          </div>
                          {r.orderDocuments.length > 0 && <div className="faint" style={{ fontSize: 11.5 }}>発注書 {r.orderDocuments.join("・")}</div>}
                          {rowError[r.id] && <div className="danger" style={{ fontSize: 11.5 }}>{rowError[r.id]}</div>}
                        </td>
                        <td>{cell(r, "name", { width: 200 })}</td>
                        <td><input list="reorg-forms" value={d.contractForm} style={{ width: 80 }} onChange={(e) => set(r.id, "contractForm", e.target.value)} /></td>
                        <td><select value={pm} onChange={(e) => set(r.id, "pricingModel", e.target.value)}>
                          {PRICING.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          {!PRICING.some(([v]) => v === pm) && <option value={pm}>{pm === "none" ? "未設定" : pm}</option>}
                        </select></td>
                        <td>{pm === "unit_rate" ? cell(r, "unitAmount", { right: true }) : <span className="faint">—</span>}</td>
                        <td>{pm === "unit_rate" ? cell(r, "quantity", { right: true, width: 60 }) : <span className="faint">—</span>}</td>
                        <td>{cell(r, "unitLabel", { width: 56, placeholder: "点" })}</td>
                        <td>{pm !== "unit_rate" ? cell(r, "flatAmount", { right: true, placeholder: pm === "revenue_rate" ? "イニシャル" : pm === "subscription" ? "1回あたり" : "" }) : <span className="faint">—</span>}</td>
                        <td>{pm === "revenue_rate" ? <>
                          {cell(r, "ratePct", { right: true, width: 56 })}
                          <select value={d.initialOffset} style={{ display: "block", marginTop: 2, fontSize: 11 }}
                                  title="初回の算定からイニシャル（定額）を差し引くか。過去の発注書で固定額と業績連動を別々に払う約束なら「差し引かない」"
                                  onChange={(e) => set(r.id, "initialOffset", e.target.value)}>
                            <option value="yes">初回にイニシャルを差し引く</option>
                            <option value="no">差し引かない（別々に払う）</option>
                          </select></> : <span className="faint">—</span>}</td>
                        <td>{cell(r, "deliveryDue", { type: "date", width: 130 })}</td>
                        <td>{cell(r, "termStart", { type: "date", width: 130 })}</td>
                        <td>{cell(r, "termEnd", { type: "date", width: 130 })}</td>
                        <td title="定期払いの、契約期間内の回数。期間をこの回数に分けて、支払の予定の回を組み直します（定額は 1 回あたり）。空なら回を立てません">
                          {(r.olderVersions ?? 0) > 0 ? <span title="改訂されている条件明細です。回は前の版と分かれているので、ここでは組み直せません（条件明細の「予定」で）">{r.rounds || "—"}</span>
                            : pm === "subscription" || pm === "fixed" ? cell(r, "periodCount", { right: true, width: 52, placeholder: pm === "subscription" ? "12" : "—" }) : <span className="faint">—</span>}</td>
                        <td>{pm === "subscription" ? cell(r, "periodUnitLabel", { width: 70, placeholder: "月・週" }) : <span className="faint">—</span>}</td>
                        <td><select value={d.deliverableOwnership} onChange={(e) => set(r.id, "deliverableOwnership", e.target.value)}>
                          <option value="">—</option><option value="orderer">発注者</option><option value="contractor">受注者</option>
                        </select></td>
                        <td><textarea rows={1} value={d.spec} style={{ width: 220 }} onChange={(e) => set(r.id, "spec", e.target.value)} /></td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          {changed && <button className="btn btn-sm" disabled={busy} onClick={() => void saveRow(r).then((ok) => { if (ok) void load(true); })}>保存</button>}
                          {!changed && saved[r.id] && <span className="faint">保存しました</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <datalist id="reorg-forms"><option value="請負" /><option value="準委任" /><option value="委任" /></datalist>
            </div>
            {!embedded && <>
            <b>③ 載せる条件を選んで、台帳を作る</b>
            <div className="row" style={{ gap: 10, alignItems: "end", flexWrap: "wrap" }}>
              <label className="stack" style={{ minWidth: 240 }}>件名（空なら最初の条件の名前）
                <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="SS大富豪 グラフィック制作" />
              </label>
              <label className="stack" style={{ minWidth: 220 }}>もとの発注書の番号（引用。空でもよい）
                <input list="reorg-docs" value={citeNo} onChange={(e) => setCiteNo(e.target.value)} placeholder="ARC-PO-2026-0091" />
                <datalist id="reorg-docs">{candidates.map((n) => <option key={n} value={n} />)}</datalist>
              </label>
              <label className="stack">その発注書の日付
                <input type="date" value={citeOn} onChange={(e) => setCiteOn(e.target.value)} />
              </label>
              <span style={{ flex: 1 }} />
              <button className="btn primary" disabled={busy || picked.size === 0} onClick={() => void create()}>
                選んだ {picked.size} 本で発注台帳を作る
              </button>
            </div>
            <span className="faint">
              番号を入れると、第 1 版の発注書に「◯年◯月◯日付け発注書（発注番号 ◯◯）に代わる」旨が入ります。システムにある発注書なら日付は自動で入ります。
              明細は条件明細の値で組みます（発注書の中身は読みません）。
            </span>
            </>}
          </>
        )}
      </div>
    </div>
  );
}

function dirty(r: Row, d: Draft): boolean {
  const b = draftOf(r);
  return (Object.keys(b) as EditKey[]).some((k) => b[k] !== d[k]);
}
