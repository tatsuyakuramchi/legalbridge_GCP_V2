import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import {
  PUB_FEE_MODE_LABEL, hasLump, lumpRateText, lumpScheduleText, lumpTotal, yenText,
  type LumpInstallment, type PubFeeMode, type PubMediaKind
} from "../server/documents/pub-lump.js";

/**
 * 出版（紙・電子）の作者の条件の「一括払い」（infra/v3/244）の表示。
 *
 * 直すのは条件の編集（「直す」の ③ 料率・金額の「払い方」）と、出版の条件の登録。ここは今の払い方を見せるだけ。
 * 条件書には一覧・備考・第４条・第５条で出る。
 */
interface State {
  available: boolean; conditionId: number; media: PubMediaKind | null; currency: string;
  pricingModel: string | null; ratePct: number | null; mode: PubFeeMode; installments: LumpInstallment[];
}

export function PubLumpPanel({ conditionId, reloadKey }: { conditionId: number; reloadKey?: unknown }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    api.get<State>(`/conditions/${conditionId}/pub-lump`).then(setState).catch((e: ApiError) => setError(e.message));
  }, [conditionId, reloadKey]);

  if (error) return <div className="panel"><div className="panel-hd"><h2>払い方（一括払い）</h2></div><div className="panel-bd"><div className="alert">{error}</div></div></div>;
  if (!state || !state.media) return null;
  const media = state.media;
  const rateText = state.ratePct == null ? "料率なし" : `${Number(state.ratePct.toFixed(4))}%`;
  const total = lumpTotal(state.installments);
  return (
    <div className="panel">
      <div className="panel-hd">
        <h2>払い方（一括払い）</h2>
        <span className="faint">{media === "print" ? "紙" : "電子"}の許諾料。直すときは「直す」の ③ 料率・金額で</span>
      </div>
      <div className="panel-bd stack" style={{ gap: 4 }}>
        {!state.available && <span className="faint">一括払いの表がまだありません（infra/v3/244 を当てると使えます）</span>}
        {state.available && (<>
          <div><b>{PUB_FEE_MODE_LABEL[state.mode]}</b>
            {hasLump(state.mode) && <span style={{ marginLeft: 8 }}>条件書の一覧の欄：{lumpRateText(state.mode, rateText, yenText(total, state.currency))}</span>}
          </div>
          {hasLump(state.mode) && <div className="faint">備考：{lumpScheduleText(media, state.installments, state.currency)}</div>}
        </>)}
      </div>
    </div>
  );
}
