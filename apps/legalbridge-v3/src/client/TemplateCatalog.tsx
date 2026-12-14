import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api.js";

/**
 * 監査・設定 › ひな形。このシステムから出せる文書のひな形の一覧（DB の document_templates。止めたものも出す）と、
 * ひな形ごとのサンプル PDF（条件明細を選ばずに描き、空いた欄は〔欄の名前〕、全ページに「見本」。
 * server/documents/template-catalog.ts）。
 */
interface Entry {
  templateKey: string; label: string; category: string | null; numberPrefix: string | null; active: boolean;
  group: string; use: string; legacy: boolean; sample: boolean;
  versionNo: number | null; versionCount: number; updatedAt: string | null;
  issuedCount: number; lastIssuedAt: string | null;
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");

export function TemplateCatalog() {
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [showLegacy, setShowLegacy] = useState(true);

  useEffect(() => {
    api.get<{ templates: Entry[] }>("/template-catalog")
      .then((r) => setRows(r.templates))
      .catch((e) => setError(e instanceof ApiError ? e.message : String(e)));
  }, []);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const shown = (rows ?? []).filter((r) => (showLegacy || !r.legacy)
      && (!needle || `${r.label} ${r.templateKey} ${r.use} ${r.numberPrefix ?? ""}`.toLowerCase().includes(needle)));
    const by = new Map<string, Entry[]>();
    for (const r of shown) by.set(r.group, [...(by.get(r.group) ?? []), r]);
    return [...by.entries()];
  }, [rows, q, showLegacy]);

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="panel">
        <div className="panel-hd">
          <h2>ひな形</h2>
          <span className="faint">{rows ? `${rows.length} 件（有効 ${rows.filter((r) => r.active).length}）` : "読み込んでいます…"}</span>
        </div>
        <div className="panel-bd row" style={{ gap: 12, flexWrap: "wrap" }}>
          <input placeholder="名前・キー・採番・使う場面で探す" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 280 }} />
          <label className="row" style={{ gap: 4 }}>
            <input type="checkbox" checked={showLegacy} onChange={(e) => setShowLegacy(e.target.checked)} />旧方式も出す
          </label>
          <span className="faint">サンプル PDF は条件明細を選ばずに描きます。空いた欄は〔欄の名前〕、全ページに「見本」が入ります。何も保存しません。</span>
        </div>
      </div>
      {error && <div className="alert">{error}</div>}
      {groups.map(([group, list]) => (
        <div key={group} className="panel">
          <div className="panel-hd"><h2>{group}</h2><span className="faint">{list.length} 件</span></div>
          <div className="tablewrap">
            <table>
              <thead><tr>
                <th>ひな形</th><th>使う場面</th><th>採番</th><th>版・更新日</th><th>決定済み</th><th>状態</th><th></th>
              </tr></thead>
              <tbody>
                {list.map((r) => (
                  <tr key={r.templateKey}>
                    <td><b>{r.label}</b><div className="faint code">{r.templateKey}</div></td>
                    <td>{r.use || <span className="faint">—</span>}</td>
                    <td className="code">{r.numberPrefix ? `ARC-${r.numberPrefix}` : "—"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{r.versionNo != null ? `第${r.versionNo}版` : "—"}<div className="faint">{day(r.updatedAt)}（全 {r.versionCount} 版）</div></td>
                    <td style={{ whiteSpace: "nowrap" }}>{r.issuedCount} 件{r.lastIssuedAt && <div className="faint">最終 {day(r.lastIssuedAt)}</div>}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <span className={`tag ${r.active ? "" : "out"}`}>{r.active ? "有効" : "停止"}</span>
                      {r.legacy && <span className="tag" style={{ marginLeft: 4 }}>旧方式</span>}
                    </td>
                    <td>
                      {r.sample
                        ? <a className="btn btn-sm" style={{ whiteSpace: "nowrap" }} href={`/api/v3/template-catalog/${encodeURIComponent(r.templateKey)}/sample.pdf`}
                             target="_blank" rel="noreferrer">サンプル PDF</a>
                        : <span className="faint">単独では出ない</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}
