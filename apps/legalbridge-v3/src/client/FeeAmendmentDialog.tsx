import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import { Modal } from "./Modal.js";

/**
 * 変更合意書（報酬額の変更）のフォーム。支払済み・検収済みの条件の報酬を後から増減する（定期払い・レベニューシェアはその回だけ）。
 * 増額 → 変更合意書兼支払通知書、減額 → 変更合意書兼請求書（返還。相殺しない）。種類は変更前と変更後から決まる。
 * 新しく作る（conditionIds）か、下書きを直す（documentId）。作ったら文書の画面で開く（プレビュー・決定・送付はそこ）。
 */
interface Line {
  conditionId: number; name: string; beforeMinor: number; afterMinor: number; reason: string; taxCategory?: string | null;
  /** 単価×数量の条件（「仕様が決まっている」台帳の品目に多い）は単価と数量で直す。合計はその積。 */
  pricingModel?: "fixed" | "unit_rate";
  beforeUnitMinor?: number | null; beforeQuantity?: number | null; afterUnitMinor?: number | null; afterQuantity?: number | null;
  /** 定期払い・レベニューシェア：変える回（支払済みの実績）。その回だけを変え、以後の回の月額・料率は変えない。 */
  eventId?: number | null; roundLabel?: string | null; roundModel?: "subscription" | "revenue_rate" | null;
}
const isUnit = (l: Line) => l.pricingModel === "unit_rate";
const qty = (n: number | null | undefined) => Number(n ?? 1).toLocaleString("ja-JP", { maximumFractionDigits: 4 });
interface Preview {
  lines: Line[]; partyName?: string | null;
  origin?: { poNo?: string | null; poDate?: string | null } | null;
  settled?: { inspectionNo?: string | null; inspectedOn?: string | null; paidMinor?: number | null; paidOn?: string | null } | null;
}

const UP_REASONS = ["仕様の追加", "作業量の増加", "納期の短縮・特急対応", "追加の修正対応"];
const DOWN_REASONS = ["納品物の一部取りやめ（乙からの申出）", "仕様の縮小（乙と協議のうえ）", "納品物の瑕疵による減額（乙の責めに帰すべき事由）"];

const yen = (n: number) => `${Math.round(n).toLocaleString("ja-JP")}円`;
const today = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

export function FeeAmendmentDialog({ conditionIds, eventIds, documentId, onClose, onOpenDocument }: {
  conditionIds?: number[];
  /** conditionIds と同じ並びの回（定期払い・レベニューシェアの実績）。ほかの条件は null。 */
  eventIds?: Array<number | null>;
  documentId?: number;
  onClose: () => void;
  onOpenDocument?: (id: number) => void;
}) {
  const [data, setData] = useState<Preview | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [effectiveOn, setEffectiveOn] = useState(today());
  const [dueOn, setDueOn] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        if (documentId) {
          const d = await api.get<{ manualInputs: Record<string, any> }>(`/documents/${documentId}`);
          const amend = (d.manualInputs?._amend ?? {}) as Preview;
          setData(amend); setLines(amend.lines ?? []);
          setEffectiveOn(String(d.manualInputs?.["効力発生日"] ?? "") || today());
          setDueOn(String(d.manualInputs?.["支払期日"] ?? ""));
          setNote(String(d.manualInputs?.["特記事項"] ?? ""));
        } else if (conditionIds?.length) {
          const ev = eventIds?.some((x) => x) ? `&eventIds=${conditionIds.map((_, i) => eventIds[i] ?? "").join(",")}` : "";
          const p = await api.get<Preview>(`/fee-amendments/preview?conditionIds=${conditionIds.join(",")}${ev}`);
          setData(p); setLines(p.lines);
        }
      } catch (e) { setMsg((e as ApiError).message); }
    })();
  }, [documentId, conditionIds?.join(","), eventIds?.join(",")]);

  const diffs = lines.map((l) => l.afterMinor - l.beforeMinor);
  const diff = diffs.reduce((s, d) => s + d, 0);
  const up = diffs.some((d) => d > 0);
  const down = diffs.some((d) => d < 0);
  const kind = up && down ? "mixed" : up ? "up" : down ? "down" : "none";
  const tax = Math.ceil(Math.abs(diff) * 0.1);
  const problems = [
    kind === "none" ? "変更後の金額を入れてください" : null,
    kind === "mixed" ? "増額と減額は別々の変更合意書にしてください（相殺しないため）" : null,
    lines.some((l, i) => diffs[i] !== 0 && !l.reason.trim()) ? "理由を入れてください" : null
  ].filter(Boolean) as string[];

  const setLine = (i: number, patch: Partial<Line>) => setLines((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const body = { lines: lines.map((l) => ({ conditionId: l.conditionId, afterMinor: l.afterMinor, reason: l.reason,
                                                 ...(l.eventId ? { eventId: l.eventId } : {}),
                                                 ...(isUnit(l) ? { afterUnitMinor: l.afterUnitMinor ?? 0, afterQuantity: l.afterQuantity ?? 1 } : {}) })),
                     effectiveOn, dueOn, note };
      const id = documentId
        ? (await api.put<{ id: number }>(`/fee-amendments/${documentId}`, body)).id
        : (await api.post<{ id: number }>("/fee-amendments", body)).id;
      if (onOpenDocument) { onOpenDocument(id); onClose(); } else setDone(id);
    } catch (e) { setMsg((e as ApiError).message); } finally { setBusy(false); }
  }

  const title = kind === "down" ? "変更合意書兼請求書（減額・返還）" : kind === "up" ? "変更合意書兼支払通知書（増額）" : "報酬の変更合意書";
  return (
    <Modal title={documentId ? `${title}を直す` : `${title}を作る`} onClose={onClose} wide>
      {!data && !msg && <div className="faint">読み込み中…</div>}
      {data && (
        <div className="stack">
          <div className="faint">
            {data.partyName && <><b>{data.partyName}</b>　</>}
            原契約 {data.origin?.poNo ? <span className="code">{data.origin.poNo}</span> : "（発注書なし）"}
            {data.settled?.inspectionNo && <>　検収 <span className="code">{data.settled.inspectionNo}</span></>}
            {data.settled?.paidMinor ? <>　支払済 {yen(data.settled.paidMinor)}</> : null}
          </div>
          <table className="table">
            <thead><tr><th>品目・業務</th><th className="num">変更前（税抜）</th><th className="num">変更後（税抜）</th><th className="num">差額</th><th>理由</th></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={`${l.conditionId}:${l.eventId ?? ""}`}>
                  <td>{l.name}{isUnit(l) && <div className="faint">単価×数量</div>}
                    {l.eventId && <div className="faint">この回だけ（以後の回の{l.roundModel === "revenue_rate" ? "料率" : "金額"}は変わりません）</div>}</td>
                  <td className="num">{yen(l.beforeMinor)}
                    {isUnit(l) && <div className="faint">{yen(l.beforeUnitMinor ?? 0)} × {qty(l.beforeQuantity)}</div>}</td>
                  <td className="num">
                    {isUnit(l) ? (
                      <span className="row" style={{ gap: 4, justifyContent: "flex-end" }}>
                        <input type="number" min={0} step={1} style={{ width: 100, textAlign: "right" }} value={l.afterUnitMinor ?? 0}
                               aria-label={`${l.name} の変更後の単価`}
                               onChange={(e) => { const u = Math.max(0, Math.round(Number(e.target.value) || 0));
                                                  setLine(i, { afterUnitMinor: u, afterMinor: Math.round(u * Number(l.afterQuantity ?? 1)) }); }} />
                        ×
                        <input type="number" min={0} step="any" style={{ width: 64, textAlign: "right" }} value={l.afterQuantity ?? 1}
                               aria-label={`${l.name} の変更後の数量`}
                               onChange={(e) => { const q = Math.max(0, Number(e.target.value) || 0);
                                                  setLine(i, { afterQuantity: q, afterMinor: Math.round(Number(l.afterUnitMinor ?? 0) * q) }); }} />
                      </span>
                    ) : (
                      <input type="number" min={0} step={1} style={{ width: 120, textAlign: "right" }} value={l.afterMinor}
                             aria-label={`${l.name} の変更後の金額`}
                             onChange={(e) => setLine(i, { afterMinor: Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
                    )}
                    {isUnit(l) && <div className="faint">合計 {yen(l.afterMinor)}</div>}
                  </td>
                  <td className="num" style={{ color: diffs[i]! > 0 ? "var(--ok)" : diffs[i]! < 0 ? "var(--out)" : undefined, fontWeight: 700 }}>
                    {diffs[i]! > 0 ? "＋" : diffs[i]! < 0 ? "−" : ""}{yen(Math.abs(diffs[i]!))}
                  </td>
                  <td>
                    <input list={`amend-reasons-${i}`} style={{ width: "100%", minWidth: 240 }} value={l.reason} placeholder="理由（候補から選ぶか、書く）"
                           aria-label={`${l.name} の理由`} onChange={(e) => setLine(i, { reason: e.target.value })} />
                    <datalist id={`amend-reasons-${i}`}>
                      {(diffs[i]! < 0 ? DOWN_REASONS : UP_REASONS).map((r) => <option key={r} value={r} />)}
                    </datalist>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row" style={{ gap: 16, flexWrap: "wrap" }}>
            <label>効力発生日 <input type="date" value={effectiveOn} onChange={(e) => setEffectiveOn(e.target.value)} /></label>
            <label>{kind === "down" ? "お支払期限（返還）" : "支払予定日"} <input type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} /></label>
          </div>
          <label className="stack" style={{ gap: 2 }}>合意事項に足す一文（任意）
            <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          {kind !== "none" && kind !== "mixed" && (
            <div className="notice">
              {kind === "up"
                ? <>下段は<b>支払通知書（兼 仕入明細書）</b>：追加報酬 {yen(Math.abs(diff))} ＋ 消費税 {yen(tax)} ＝ <b>{yen(Math.abs(diff) + tax)}</b>（源泉徴収税計算前）。決定すると支払を起こします。</>
                : <>下段は<b>請求書（返還）</b>：減額分 {yen(Math.abs(diff))} ＋ 消費税 {yen(tax)} ＝ <b>{yen(Math.abs(diff) + tax)}</b>。ほかの支払と相殺せず、決定すると入金待ち（返還）を起こします。減額は相手の同意が前提です。</>}
              <div className="faint">決定すると、{lines.every((l) => l.eventId) ? "条件の月額・料率はそのままで、その回の差額" : "条件の金額を変更後に改定し（新しい版）、差額"}を「調整」の実績として記録します。消費税は概算（決定時は税区分ごとに計算）。</div>
            </div>
          )}
          {problems.length > 0 && <div className="faint" style={{ color: "var(--warn)" }}>{problems.join("。")}</div>}
          {done && <div>下書きを作りました（文書 #{done}）。文書の画面で開いて決定してください。</div>}
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy || problems.length > 0} onClick={() => void save()}>
              {documentId ? "直して保存" : "下書きを作って開く"}
            </button>
            <button className="btn" onClick={onClose}>やめる</button>
          </div>
        </div>
      )}
      {msg && <div className="alert">{msg}</div>}
    </Modal>
  );
}
