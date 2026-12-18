import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import { defaultTermsTemplate } from "./PartyTermsCompose.js";

/**
 * 出版の条件をすべて 1 通にまとめる（取引先 › 作る・送る。GET/POST /parties/:id/terms-bundle）。
 *
 * その人の出版の条件明細（その人が相手先の条件も、共著の取り分の条件も）を、選んだひな形の下書き 1 通に載せる。
 * 文書を選ぶ手間は無い：今ある決定済みの条件書・契約書は、まとめた下書きを決定したときに退き、
 * 開いている条件書・契約書の下書き（訂正版を含む）はいま捨てる。送付済みの文書も対象。番号は新しく取る。
 * 共著用の契約書を選んだときは、その人に取り分のある条件だけを載せる。
 */
interface Preview {
  master: { isV5: boolean } | null; total: number; conditions: number; works: number; shared: number; coauthored: boolean;
  already: boolean; replaced: string[]; drafts: number[];
}
const COAUTHOR_KEY = "pub_coauthor_license";

/** 確認の文（純粋関数）。 */
export function bundleConfirmText(label: string, p: Pick<Preview, "conditions" | "works" | "shared" | "replaced" | "drafts">): string {
  return [`出版の条件明細 ${p.conditions} 本（${p.works} 作品${p.shared ? `。うち共著の取り分 ${p.shared} 本` : ""}）を、「${label}」の下書き 1 通にまとめます。`, "",
    p.replaced.length ? `・決定したときに退く文書：${p.replaced.join("、")}` : "・退く決定済みの文書はありません",
    ...(p.drafts.length ? [`・いま捨てる下書き：${p.drafts.map((d) => `#${d}`).join("、")}（手で入れた内容は引き継ぎません）`] : []),
    "・番号は、決定のときに新しく取ります",
    "・計算書・支払はそのまま残ります"].join("\n");
}

export function TermsBundlePanel({ partyId, version, disabled, onMade, onError }: {
  partyId: number; version: number; disabled: boolean;
  onMade: (id: number, note: string) => void; onError: (message: string) => void;
}) {
  const [targets, setTargets] = useState<Array<{ templateKey: string; label: string }>>([]);
  const [key, setKey] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setKey(""); setPreview(null);
    Promise.all([
      api.get<{ templates: Array<{ templateKey: string; label: string }> }>("/document-templates"),
      api.get<Preview>(`/parties/${partyId}/terms-bundle`)
    ]).then(([t, base]) => {
      if (!live) return;
      const list = t.templates.filter((x) => /^pub_license_terms/.test(x.templateKey) || x.templateKey === COAUTHOR_KEY);
      setTargets(list);
      // 既定のひな形は、条件書を作るときと同じ決め方（基本契約の版・作品数・共著だけか）。
      const d = defaultTermsTemplate(list.map((x) => x.templateKey), base.master?.isV5 ?? false, base.works,
                                     { hasMaster: Boolean(base.master), coauthored: base.coauthored });
      setKey(base.total > 0 ? d ?? list[0]?.templateKey ?? "" : "");
      if (base.total === 0) setPreview(base);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [partyId]);
  useEffect(() => {
    if (!key) return;
    let live = true;
    api.get<Preview>(`/parties/${partyId}/terms-bundle?templateKey=${encodeURIComponent(key)}`)
      .then((p) => { if (live) setPreview(p); }).catch(() => undefined);
    return () => { live = false; };
  }, [partyId, key, version]);

  if (!preview || preview.total === 0) return null;
  // 文書が 1 通も無い人は、①「まだ作っていない書類」から作る。
  const nothing = preview.already || (preview.replaced.length === 0 && preview.drafts.length === 0) || preview.conditions === 0;
  const label = targets.find((t) => t.templateKey === key)?.label ?? key;

  async function run() {
    if (!preview || !window.confirm(bundleConfirmText(label, preview))) return;
    setBusy(true);
    try {
      const r = await api.post<{ id: number; works: number; replaced: string[]; discarded: number[] }>(
        `/parties/${partyId}/terms-bundle`, { templateKey: key });
      onMade(r.id, `出版の条件を 1 通にまとめた下書きを作りました（${r.works} 作品）。確かめて決定してください。`
        + (r.replaced.length ? `決定すると ${r.replaced.join("、")} が差し替え済みになります。` : ""));
    } catch (e) { onError(e instanceof ApiError ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>出版の条件をすべて 1 通にまとめる</h2>
        <span className="faint">この人の出版の条件明細（共著の取り分も、それ以外も）を、選んだひな形の 1 通にします。文書を選ぶ必要はありません</span>
      </div>
      <div className="panel-bd stack" style={{ gap: 6 }}>
        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span>ひな形</span>
          <select aria-label="まとめるひな形" value={key} disabled={busy || disabled} onChange={(e) => setKey(e.target.value)}>
            {targets.map((t) => <option key={t.templateKey} value={t.templateKey}>{t.label}</option>)}
          </select>
          <button className="btn btn-sm primary" style={{ marginLeft: "auto" }} disabled={disabled || busy || nothing || !key} onClick={() => void run()}>
            {busy ? "まとめています…" : `条件 ${preview.conditions} 本を 1 通にまとめる`}
          </button>
        </div>
        <div className="faint">
          {preview.already ? "もう 1 通にまとまっています。"
            : preview.conditions === 0 ? "このひな形に載せられる条件がありません（共著用の契約書は、取り分のある条件だけ）。"
            : nothing ? "まとめる文書がありません（文書が無い条件は ① から作ります）。"
            : <>条件 {preview.conditions} 本・{preview.works} 作品{preview.shared ? `（うち共著の取り分 ${preview.shared} 本）` : ""}。
                {preview.replaced.length > 0 && <> 決定で退く文書：{preview.replaced.join("、")}。</>}
                {preview.drafts.length > 0 && <> いま捨てる下書き：{preview.drafts.map((d) => `#${d}`).join("、")}。</>}</>}
          {key === COAUTHOR_KEY && preview.conditions < preview.total && <> 共著ではない条件 {preview.total - preview.conditions} 本は載りません（条件書のひな形なら一緒に載ります）。</>}
          {key !== COAUTHOR_KEY && !preview.master && <> 基本契約がありません（条件書は基本契約の下で出す紙です。基本契約が無い共著だけの人は、共著用の契約書を選んでください）。</>}
        </div>
      </div>
    </div>
  );
}
