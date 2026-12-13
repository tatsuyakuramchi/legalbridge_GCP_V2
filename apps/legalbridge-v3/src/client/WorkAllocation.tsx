import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";
import type { MatrixWork } from "../server/works/matrix.js";
import { buildAllocation, ppmText, type AllocationCondition, type AllocationTable } from "../server/works/allocation.js";

/**
 * 作品ごとの「分配（支払先と率）」（works/allocation.ts）。作品の取得（IN）の許諾の条件明細を、
 * 支払先 × 取引モデル（紙・電子…）の 1 枚の表で見せる。共著の取り分は実質料率の内訳で。
 * 見え方だけでデータは変えない。社内の画面だけ（個別条件書には出さない）。
 */
export function AllocationView({ table, onOpenCondition, compact }: {
  table: AllocationTable; onOpenCondition?: (id: number) => void; compact?: boolean;
}) {
  if (!table.columns.length) return <div className="faint">取得（IN）の許諾の条件明細がありません</div>;
  const no = (id: number, text: string | null) => onOpenCondition
    ? <button className="linky code faint" onClick={() => onOpenCondition(id)}>{text ?? `#${id}`}</button>
    : <span className="code faint">{text ?? `#${id}`}</span>;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="tablewrap">
        <table className="table compact">
          <thead>
            <tr><th>役割</th><th>支払先</th>{table.columns.map((c) => <th key={c.usageType} className="num">{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {table.rows.map((r) => (
              <tr key={r.key}>
                <td>{r.role ?? <span className="faint">—</span>}</td>
                <td>{r.partyName}{r.targetName && <div className="faint">→ {r.targetName} 向け</div>}</td>
                {table.columns.map((col) => {
                  const x = r.cells[col.usageType];
                  if (!x) return <td key={col.usageType} className="num faint">—</td>;
                  return (
                    <td key={col.usageType} className="num">
                      <b>{x.text}</b>{!compact && <> {no(x.conditionId, x.conditionNo)}</>}
                      {x.scheduled && <div className="faint">→ {x.scheduled.text}（{x.scheduled.effectiveFrom ?? "?"} から・予約）</div>}
                      {x.shares.length > 0 && (
                        <div className="faint" style={{ textAlign: "left" }}>
                          【{x.distribution}】{x.shares.map((s) => `${s.partyName} ${ppmText(s.effectivePpm)}${s.via ? "［許諾者経由］" : ""}`).join("／")}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={2}>合計（料率）</th>
              {table.columns.map((col) => {
                const t = table.totals[col.usageType];
                return (
                  <th key={col.usageType} className="num">
                    {ppmText(t.ratePpm)}
                    {t.scheduledPpm !== null && t.scheduledPpm !== t.ratePpm && <div className="faint">予約後 {ppmText(t.scheduledPpm)}</div>}
                    {t.others > 0 && <div className="faint">ほか定額・単価 {t.others} 本</div>}
                  </th>
                );
              })}
            </tr>
          </tfoot>
        </table>
      </div>
      {table.warnings.map((w) => <div key={w} className="note warn">{w}</div>)}
    </div>
  );
}

/** 作品の画面（権利とお金の流れ）の欄。まとめて直すと同じ読み込み（/work-matrix）を使う。 */
export function WorkAllocationPanel({ workId, tick, onOpenCondition }: {
  workId: number; tick?: number; onOpenCondition?: (id: number) => void;
}) {
  const [work, setWork] = useState<MatrixWork | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    api.get<{ works: MatrixWork[] }>(`/work-matrix?ids=${workId}`)
      .then((r) => setWork(r.works[0] ?? null)).catch((e: ApiError) => setError(e.message));
  }, [workId, tick]);
  const table = useMemo(() => (work ? buildAllocation(work.conditions as AllocationCondition[]) : null), [work]);
  if (error) return <div className="alert">{error}</div>;
  if (!table || !table.columns.length) return null;
  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>分配（支払先と率）</h2>
        <span className="faint">この作品で当社が払う相手と料率（取得（IN）の条件明細の今の版）。共著の取り分は実質料率。社内の確認用で、個別条件書には出ません</span>
      </div>
      <div className="panel-bd"><AllocationView table={table} onOpenCondition={onOpenCondition} /></div>
    </div>
  );
}
