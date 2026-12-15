/**
 * 画集（対象著作物明細方式）の対象著作物の表。作成画面の別紙（cw_works）と、決定後の改訂明細（CollectedListPanel）で使う。
 * 点数が多いので 1 行 1 作品の詰めた表にし、Excel の範囲の貼り付け・CSV ファイルの取り込みで一度に入れられる。
 * 列は server/documents/pub-collected.ts の行（book_no・title・first_pub・holder・form・note）と一対一。
 */
import { useState } from "react";
import { FORM_OPTIONS, parseCollectedTable, workRow } from "../server/documents/pub-collected.js";

export type WorkRow = Record<string, unknown>;

const show = (v: unknown) => (v === null || v === undefined ? "" : String(v));

const COLS: Array<{ name: string; label: string; width: number; list?: string[] }> = [
  { name: "book_no", label: "書目", width: 48 },
  { name: "title", label: "著作物名", width: 220 },
  { name: "first_pub", label: "初出（媒体・番号・発行年）", width: 200 },
  { name: "holder", label: "権利者", width: 160 },
  { name: "form", label: "利用範囲", width: 140, list: FORM_OPTIONS },
  { name: "note", label: "備考", width: 140 }
];

export function CollectedWorksEditor({ rows, onChange, title = "対象著作物（別紙「対象著作物明細」）", hint, readOnly = false }: {
  rows: WorkRow[];
  onChange: (rows: WorkRow[]) => void;
  title?: string;
  hint?: string;
  readOnly?: boolean;
}) {
  const [paste, setPaste] = useState<string | null>(null);
  const [message, setMessage] = useState<string>("");

  const set = (i: number, name: string, value: string) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, [name]: value } : r)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    const next = [...rows]; [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const take = (src: string, mode: "append" | "replace") => {
    const r = parseCollectedTable(src);
    if (!r.works.length) { setMessage(["読める行がありませんでした。", ...r.problems].join(" ")); return; }
    const added = r.works.map(workRow);
    onChange(mode === "replace" ? added : [...rows.filter((x) => show(x.title).trim() !== ""), ...added]);
    setMessage(`${added.length} 行を${mode === "replace" ? "入れ替えました" : "足しました"}。${r.problems.join(" ")}`);
    setPaste(null);
  };
  const readFile = (file: File | undefined) => {
    if (!file) return;
    file.arrayBuffer().then((buf) => {
      // Excel の CSV（Shift_JIS）も読めるように、UTF-8 で化けたら Shift_JIS で読み直す。
      let textValue = new TextDecoder("utf-8").decode(buf);
      if (textValue.includes("�")) textValue = new TextDecoder("shift_jis").decode(buf);
      setPaste(textValue);
      setMessage(`${file.name} を読みました。下の内容を確かめて「足す」か「入れ替える」を押してください`);
    }).catch(() => setMessage("ファイルを読めませんでした"));
  };

  return (
    <div className="panel fsec">
      <div className="panel-hd">
        <h2>{title}</h2>
        <span className="faint">{rows.filter((r) => show(r.title).trim()).length} 点</span>
        {!readOnly && (
          <span className="row" style={{ marginLeft: "auto", gap: 6 }}>
            <button type="button" className="btn btn-sm" onClick={() => setPaste(paste === null ? "" : null)}>
              {paste === null ? "表から貼り付け" : "貼り付けをやめる"}
            </button>
            <label className="btn btn-sm" style={{ cursor: "pointer" }}>
              CSV を読む
              <input type="file" accept=".csv,.tsv,.txt,text/csv" style={{ display: "none" }}
                     onChange={(e) => { readFile(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
            <button type="button" className="btn btn-sm" onClick={() => onChange([...rows, { book_no: "1", form: "全体" }])}>行を足す</button>
          </span>
        )}
      </div>
      <div className="panel-bd stack" style={{ gap: 8 }}>
        <div className="faint">{hint ?? "画集・アンソロジーでは収録作品のリスト。1 行が 1 作品。書目は、作品を収録する対象出版物の No.（一覧の 1 行目なら 1）。No. は紙で 1 から振る。"
          + "Excel の範囲をコピーして「表から貼り付け」に貼るか、CSV を読む（1 行目が見出しならその並び、無ければ 書目・著作物名・初出・権利者・利用範囲・備考 の順）"}</div>
        {paste !== null && (
          <div className="stack" style={{ gap: 6 }}>
            <textarea rows={6} value={paste} placeholder={"書目\t著作物名\t初出\t権利者\t利用範囲\t備考\n1\t（著作物名）\t（媒体・番号・発行年）\t（権利者）\t全体\t"}
                      onChange={(e) => setPaste(e.target.value)} style={{ fontFamily: "monospace", fontSize: 12 }} />
            <span className="row" style={{ gap: 6 }}>
              <button type="button" className="btn btn-sm primary" disabled={!paste.trim()} onClick={() => take(paste, "append")}>足す</button>
              <button type="button" className="btn btn-sm" disabled={!paste.trim()} onClick={() => take(paste, "replace")}>入れ替える</button>
            </span>
          </div>
        )}
        {message && <div className="note">{message}</div>}
        {rows.length === 0 ? <div className="faint">作品がありません</div> : (
          <div className="tablewrap" style={{ maxHeight: 480, overflow: "auto" }}>
            <table style={{ width: "100%", minWidth: 1000 }}>
              <thead>
                <tr>
                  <th style={{ width: 36 }}>No.</th>
                  {COLS.map((c) => <th key={c.name} style={{ minWidth: c.width }}>{c.label}</th>)}
                  {!readOnly && <th style={{ minWidth: 84 }} />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="faint">{i + 1}</td>
                    {COLS.map((c) => (
                      <td key={c.name}>
                        {readOnly ? show(r[c.name]) : (
                          <input value={show(r[c.name])} style={{ width: "100%" }}
                                 list={c.list ? "cw-form-options" : undefined}
                                 onChange={(e) => set(i, c.name, e.target.value)} />
                        )}
                      </td>
                    ))}
                    {!readOnly && (
                      <td style={{ whiteSpace: "nowrap" }}>
                        <button type="button" className="linky" title="上へ" onClick={() => move(i, -1)} disabled={i === 0}>↑</button>
                        <button type="button" className="linky" title="下へ" onClick={() => move(i, 1)} disabled={i === rows.length - 1}>↓</button>
                        <button type="button" className="linky" onClick={() => onChange(rows.filter((_, j) => j !== i))}>外す</button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            <datalist id="cw-form-options">{FORM_OPTIONS.map((o) => <option key={o} value={o} />)}</datalist>
          </div>
        )}
      </div>
    </div>
  );
}
