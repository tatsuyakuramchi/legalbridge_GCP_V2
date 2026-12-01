import { useEffect, useState } from "react";
import { api } from "./api.js";

/**
 * 売買基本契約の台帳（商品売買基本契約書の作成ツール＝GAS のスプレッドシート）を、契約の台帳に取り込む設定
 * （server/integrations/sale-ledger.ts）。契約書の作成・採番・クラウドサインは GAS のまま。アプリは台帳を読むだけ。
 */

interface Report {
  ran: boolean; reason?: string; preview: boolean; rows: number;
  created: Array<{ docNo: string; party: string; status: string }>;
  updated: Array<{ docNo: string; changes: string[] }>;
  unchanged: number;
  skipped: Array<{ docNo: string; row: number; reason: string }>;
}
const STATUS: Record<string, string> = { draft: "下書き", negotiating: "交渉中", executed: "締結済" };

export function SaleLedgerForm({ value, onSaved }: { value: unknown; onSaved: () => void }) {
  const v = (value && typeof value === "object" ? value : {}) as { enabled?: boolean; spreadsheetId?: string };
  const [enabled, setEnabled] = useState(Boolean(v.enabled));
  const [sheet, setSheet] = useState(v.spreadsheetId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  useEffect(() => { setEnabled(Boolean(v.enabled)); setSheet(v.spreadsheetId ?? ""); }, [v.enabled, v.spreadsheetId]);

  const save = async () => {
    setBusy(true); setError(null);
    try { await api.put("/settings/sale_ledger", { value: { enabled, spreadsheetId: sheet } }); setSaved(true); onSaved(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const run = async (preview: boolean) => {
    setBusy(true); setError(null);
    try { setReport(preview ? await api.get<Report>("/jobs/sale-ledger-sync/preview") : await api.post<Report>("/jobs/sale-ledger-sync", {})); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <div className="panel">
      <div className="panel-hd"><h2>売買基本契約の台帳（GAS）</h2>
        <span className="faint">商品売買基本契約書の作成ツールの台帳を読み、書類番号（ARC-PUR／ARC-SAL）で契約の台帳に登録・状態を合わせます。作成・採番・クラウドサインは GAS のまま</span></div>
      <div className="panel-bd stack">
        {error && <div className="alert">{error}</div>}
        <label className="stack">台帳のスプレッドシート（URL か ID）
          <input value={sheet} onChange={(e) => { setSheet(e.target.value); setSaved(false); }}
                 placeholder="https://docs.google.com/spreadsheets/d/…/edit" />
          <span className="faint" style={{ fontSize: 11.5 }}>アプリのサービスアカウントに、このスプレッドシートを閲覧者以上で共有してください（読むだけです）</span>
        </label>
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); setSaved(false); }} />
          毎朝取り込む（定期実行 /internal/jobs/sale-ledger-sync）
        </label>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn btn-sm primary" disabled={busy} onClick={() => void save()}>保存</button>
          {saved && <span className="faint">保存しました</span>}
          <span style={{ flex: 1 }} />
          <button className="btn btn-sm" disabled={busy} onClick={() => void run(true)}>試しに見る（書かない）</button>
          <button className="btn btn-sm" disabled={busy} onClick={() => void run(false)}>いま取り込む</button>
        </div>
        {report && (
          <div className="stack" style={{ gap: 6 }}>
            {!report.ran
              ? <div className="alert">{report.reason}</div>
              : <div className="faint">台帳 {report.rows} 行：{report.preview ? "取り込むと " : ""}新しく登録 {report.created.length}・合わせる {report.updated.length}・そのまま {report.unchanged}・取り込まない {report.skipped.length}</div>}
            {report.created.length > 0 && <table><tbody>{report.created.map((c) => <tr key={c.docNo}><td className="code">{c.docNo}</td><td>{c.party}</td><td>{STATUS[c.status] ?? c.status}</td><td className="faint">{report.preview ? "登録する" : "登録した"}</td></tr>)}</tbody></table>}
            {report.updated.length > 0 && <table><tbody>{report.updated.map((u) => <tr key={u.docNo}><td className="code">{u.docNo}</td><td>{u.changes.join("・")}</td></tr>)}</tbody></table>}
            {report.skipped.length > 0 && <table><tbody>{report.skipped.map((s) => <tr key={s.docNo}><td className="code">{s.docNo}</td><td className="faint">{s.row} 行目</td><td>{s.reason}</td></tr>)}</tbody></table>}
          </div>
        )}
      </div>
    </div>
  );
}
