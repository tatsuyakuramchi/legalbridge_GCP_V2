import { useEffect, useState } from "react";
import { api } from "./api.js";

/**
 * 作成ツール（GAS）とのやり取りの設定。
 *   GasDirectoryForm  … 起票で選ぶ一覧（取引先・契約・条件・作品）をスプレッドシートに書き出す（server/integrations/gas-directory.ts）
 *   LicenseLedgerForm … ライセンス契約の台帳を契約・条件の台帳に取り込む（server/integrations/license-ledger.ts）
 * 起票・採番・書面の作成・クラウドサインは GAS。アプリは一覧を書き、台帳を読む。
 */

const obj = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, any>;

interface DirectoryReport {
  ran: boolean; reason?: string; preview: boolean; exportedAt?: string; note?: string;
  counts: { parties: number; agreements: number; conditions: number; works: number };
}

export function GasDirectoryForm({ value, onSaved }: { value: unknown; onSaved: () => void }) {
  const v = obj(value);
  const [enabled, setEnabled] = useState(Boolean(v.enabled));
  const [sheet, setSheet] = useState(String(v.spreadsheetId ?? ""));
  const [individuals, setIndividuals] = useState(v.includeIndividuals !== false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [report, setReport] = useState<DirectoryReport | null>(null);
  useEffect(() => { setEnabled(Boolean(v.enabled)); setSheet(String(v.spreadsheetId ?? "")); setIndividuals(v.includeIndividuals !== false); },
    [v.enabled, v.spreadsheetId, v.includeIndividuals]);

  const save = async () => {
    setBusy(true); setError(null);
    try { await api.put("/settings/gas_directory", { value: { enabled, spreadsheetId: sheet, includeIndividuals: individuals } }); setSaved(true); onSaved(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const run = async (preview: boolean) => {
    setBusy(true); setError(null);
    try { setReport(preview ? await api.get<DirectoryReport>("/jobs/gas-directory-export/preview") : await api.post<DirectoryReport>("/jobs/gas-directory-export", {})); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <div className="panel">
      <div className="panel-hd"><h2>作成ツール（GAS）用の一覧</h2>
        <span className="faint">取引先・契約・条件・作品の一覧をスプレッドシートに書き出します。売買基本契約・発注書・ライセンス契約の作成ツールが、起票のときにここから選びます</span></div>
      <div className="panel-bd stack">
        {error && <div className="alert">{error}</div>}
        <label className="stack">一覧のスプレッドシート（URL か ID）
          <input id="gas-directory-sheet" value={sheet} onChange={(e) => { setSheet(e.target.value); setSaved(false); }}
                 placeholder="https://docs.google.com/spreadsheets/d/…/edit" />
          <span className="faint" style={{ fontSize: 11.5 }}>アプリのサービスアカウントに<strong>編集者</strong>で共有してください。シート「取引先」「契約」「条件」「作品」「書き出し情報」を丸ごと入れ替えます（手で直しても次の書き出しで戻ります）</span>
        </label>
        <label className="row" style={{ gap: 6 }}>
          <input id="gas-directory-individuals" type="checkbox" checked={individuals} onChange={(e) => { setIndividuals(e.target.checked); setSaved(false); }} />
          個人の取引先も書き出す（住所とメールが載ります。スプレッドシートの共有先は起票する人だけに絞ってください。振込先は出しません）
        </label>
        <label className="row" style={{ gap: 6 }}>
          <input id="gas-directory-enabled" type="checkbox" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); setSaved(false); }} />
          毎朝書き出す（定期実行 /internal/jobs/gas-directory-export）
        </label>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn btn-sm primary" disabled={busy} onClick={() => void save()}>保存</button>
          {saved && <span className="faint">保存しました</span>}
          <span style={{ flex: 1 }} />
          <button className="btn btn-sm" disabled={busy} onClick={() => void run(true)}>件数を見る（書かない）</button>
          <button className="btn btn-sm" disabled={busy} onClick={() => void run(false)}>いま書き出す</button>
        </div>
        {report?.ran && report.note && <div className="alert">{report.note}</div>}
        {report && (!report.ran
          ? <div className="alert">{report.reason}</div>
          : <div className="faint">{report.preview ? "書き出すと " : "書き出しました："}取引先 {report.counts.parties}・契約 {report.counts.agreements}・条件 {report.counts.conditions}・作品 {report.counts.works}</div>)}
      </div>
    </div>
  );
}

interface LedgerReport {
  ran: boolean; reason?: string; preview: boolean; rows: number;
  created: Array<{ docNo: string; kind: string; party: string; status: string }>;
  updated: Array<{ docNo: string; changes: string[] }>;
  applied: Array<{ docNo: string; what: string[] }>;
  unchanged: number;
  skipped: Array<{ docNo: string; row: number; reason: string }>;
}
const STATUS: Record<string, string> = { draft: "下書き", negotiating: "交渉中", executed: "締結済" };
const STANDARD = { rateMinPct: 3, rateMaxPct: 10, mgMax: 0, agMax: 500000, termMaxYears: 5, allowExclusive: false, reviewTermination: true, reviewAmendment: true };
type Standard = typeof STANDARD;
const NUMBERS: Array<{ key: "rateMinPct" | "rateMaxPct" | "mgMax" | "agMax" | "termMaxYears"; label: string }> = [
  { key: "rateMinPct", label: "料率の下限（%）" }, { key: "rateMaxPct", label: "料率の上限（%）" },
  { key: "mgMax", label: "最低保証の上限（円）" }, { key: "agMax", label: "前払保証の上限（円）" }, { key: "termMaxYears", label: "期間の上限（年）" }];
const FLAGS: Array<{ key: "allowExclusive" | "reviewTermination" | "reviewAmendment"; label: string }> = [
  { key: "allowExclusive", label: "独占も範囲内にする（外すと、独占は法務が確認）" },
  { key: "reviewTermination", label: "解除合意は、すべて法務が確認する" },
  { key: "reviewAmendment", label: "条件を変える合意は、すべて法務が確認する" }];

export function LicenseLedgerForm({ value, onSaved }: { value: unknown; onSaved: () => void }) {
  const v = obj(value);
  const stored = JSON.stringify(v.standard ?? {});
  const [enabled, setEnabled] = useState(Boolean(v.enabled));
  const [sheet, setSheet] = useState(String(v.spreadsheetId ?? ""));
  const [standard, setStandard] = useState<Standard>({ ...STANDARD, ...obj(v.standard) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [report, setReport] = useState<LedgerReport | null>(null);
  useEffect(() => { setEnabled(Boolean(v.enabled)); setSheet(String(v.spreadsheetId ?? "")); setStandard({ ...STANDARD, ...obj(JSON.parse(stored)) }); },
    [v.enabled, v.spreadsheetId, stored]);

  const save = async () => {
    setBusy(true); setError(null);
    try { await api.put("/settings/license_ledger", { value: { enabled, spreadsheetId: sheet, standard } }); setSaved(true); onSaved(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const run = async (preview: boolean) => {
    setBusy(true); setError(null);
    try { setReport(preview ? await api.get<LedgerReport>("/jobs/license-ledger-sync/preview") : await api.post<LedgerReport>("/jobs/license-ledger-sync", {})); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <div className="panel">
      <div className="panel-hd"><h2>ライセンス契約の台帳（GAS）</h2>
        <span className="faint">ライセンス契約の作成ツールの台帳を読みます。個別条件書は契約と条件明細に、延長・条件変更・不更新・解除・再許諾先／OEM先の追加は元の契約に、締結済（通知書は通知済）になったときに 1 回だけ入れます</span></div>
      <div className="panel-bd stack">
        {error && <div className="alert">{error}</div>}
        <label className="stack">台帳のスプレッドシート（URL か ID）
          <input id="license-ledger-sheet" value={sheet} onChange={(e) => { setSheet(e.target.value); setSaved(false); }}
                 placeholder="https://docs.google.com/spreadsheets/d/…/edit" />
          <span className="faint" style={{ fontSize: 11.5 }}>アプリのサービスアカウントに閲覧者以上で共有してください（読むだけです）。シート「台帳」と「条件」を読みます</span>
        </label>
        <div className="stack" style={{ gap: 6 }}>
          <strong>標準の範囲</strong>
          <span className="faint" style={{ fontSize: 11.5 }}>範囲に収まる個別条件書と、条件を変えない延長・更新は、作成ツールが法務の確認なしでクラウドサインに送ります。範囲の外は法務の承認を通ります。一覧の「書き出し情報」に書き出し、作成ツールがそこから読みます</span>
          <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
            {NUMBERS.map((f) => (
              <label key={f.key} className="stack" style={{ width: 150 }}>{f.label}
                <input id={`license-ledger-${f.key}`} type="number" min={0} value={standard[f.key]}
                       onChange={(e) => { setStandard({ ...standard, [f.key]: Number(e.target.value) }); setSaved(false); }} />
              </label>))}
          </div>
          {FLAGS.map((f) => (
            <label key={f.key} className="row" style={{ gap: 6 }}>
              <input id={`license-ledger-${f.key}`} type="checkbox" checked={standard[f.key]}
                     onChange={(e) => { setStandard({ ...standard, [f.key]: e.target.checked }); setSaved(false); }} />
              {f.label}
            </label>))}
        </div>
        <label className="row" style={{ gap: 6 }}>
          <input id="license-ledger-enabled" type="checkbox" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); setSaved(false); }} />
          毎朝取り込む（定期実行 /internal/jobs/license-ledger-sync）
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
            {report.created.length > 0 && <table><tbody>{report.created.map((c) => <tr key={c.docNo}><td className="code">{c.docNo}</td><td>{c.kind}</td><td>{c.party}</td><td>{STATUS[c.status] ?? c.status}</td><td className="faint">{report.preview ? "登録する" : "登録した"}</td></tr>)}</tbody></table>}
            {report.updated.length > 0 && <table><tbody>{report.updated.map((u) => <tr key={u.docNo}><td className="code">{u.docNo}</td><td>{u.changes.join("・")}</td></tr>)}</tbody></table>}
            {report.applied.length > 0 && <table><tbody>{report.applied.map((a) => <tr key={a.docNo}><td className="code">{a.docNo}</td><td>{a.what.join("・")}</td><td className="faint">{report.preview ? "台帳に入れる" : "台帳に入れた"}</td></tr>)}</tbody></table>}
            {report.skipped.length > 0 && <table><tbody>{report.skipped.map((s) => <tr key={s.docNo}><td className="code">{s.docNo}</td><td className="faint">{s.row} 行目</td><td>{s.reason}</td></tr>)}</tbody></table>}
          </div>
        )}
      </div>
    </div>
  );
}

interface PoReport {
  ran: boolean; reason?: string; preview: boolean; rows: number;
  created: Array<{ orderNo: string; party: string; lines: number; total: number }>;
  updated: Array<{ orderNo: string; changes: string[] }>;
  unchanged: number;
  skipped: Array<{ orderNo: string; row: number; reason: string }>;
}

/** 企画の発注書の作成ツール（GAS）の台帳を、発注台帳と条件明細に取り込む（server/integrations/po-ledger.ts）。 */
export function PoLedgerForm({ value, onSaved }: { value: unknown; onSaved: () => void }) {
  const v = obj(value);
  const [enabled, setEnabled] = useState(Boolean(v.enabled));
  const [sheet, setSheet] = useState(String(v.spreadsheetId ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [report, setReport] = useState<PoReport | null>(null);
  useEffect(() => { setEnabled(Boolean(v.enabled)); setSheet(String(v.spreadsheetId ?? "")); }, [v.enabled, v.spreadsheetId]);

  const save = async () => {
    setBusy(true); setError(null);
    try { await api.put("/settings/po_ledger", { value: { enabled, spreadsheetId: sheet } }); setSaved(true); onSaved(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const run = async (preview: boolean) => {
    setBusy(true); setError(null);
    try { setReport(preview ? await api.get<PoReport>("/jobs/po-ledger-sync/preview") : await api.post<PoReport>("/jobs/po-ledger-sync", {})); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <div className="panel">
      <div className="panel-hd"><h2>企画の発注書の台帳（GAS）</h2>
        <span className="faint">発注書の作成ツールの台帳を読みます。発注 1 件を発注台帳に、品目 1 つを委託料の条件 1 本（請負・固定額・成果物は当社に帰属）に入れます。作品の台帳には当てません。訂正（版が上がる）は品目ごとに合わせ、取消は無効にします。取引先は作りません</span></div>
      <div className="panel-bd stack">
        {error && <div className="alert">{error}</div>}
        <label className="stack">台帳のスプレッドシート（URL か ID）
          <input id="po-ledger-sheet" value={sheet} onChange={(e) => { setSheet(e.target.value); setSaved(false); }}
                 placeholder="https://docs.google.com/spreadsheets/d/…/edit" />
          <span className="faint" style={{ fontSize: 11.5 }}>アプリのサービスアカウントに閲覧者以上で共有してください（読むだけです）。シート「台帳」「明細」「取引先」を読みます。発注先は、取引先のシートの「LegalBridge取引先ID」（無ければ登録番号・名前・メール）で当てます</span>
        </label>
        <label className="row" style={{ gap: 6 }}>
          <input id="po-ledger-enabled" type="checkbox" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); setSaved(false); }} />
          毎朝取り込む（定期実行 /internal/jobs/po-ledger-sync）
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
            {report.created.length > 0 && <table><tbody>{report.created.map((c) => <tr key={c.orderNo}><td className="code">{c.orderNo}</td><td>{c.party}</td><td>{c.lines} 品目</td><td>¥{c.total.toLocaleString()}</td><td className="faint">{report.preview ? "登録する" : "登録した"}</td></tr>)}</tbody></table>}
            {report.updated.length > 0 && <table><tbody>{report.updated.map((u) => <tr key={u.orderNo}><td className="code">{u.orderNo}</td><td>{u.changes.join("・")}</td></tr>)}</tbody></table>}
            {report.skipped.length > 0 && <table><tbody>{report.skipped.map((s) => <tr key={s.orderNo + s.row}><td className="code">{s.orderNo}</td><td className="faint">{s.row} 行目</td><td>{s.reason}</td></tr>)}</tbody></table>}
          </div>
        )}
      </div>
    </div>
  );
}
