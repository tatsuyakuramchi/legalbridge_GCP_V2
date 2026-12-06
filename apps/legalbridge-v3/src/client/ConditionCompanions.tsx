import { useEffect, useState } from "react";
import { api } from "./api.js";
import { StatusTag } from "./labels.js";
import { conditionUsageLabel } from "../server/core/condition-usage.js";
import { LICENSE_FEE_BASIS_LABEL, type LicenseFeeBasis } from "../server/core/model.js";

/**
 * 業務委託の条件と、付随する利用許諾条件を互いに並べる（2026-12-05）。
 *
 * 受注者帰属の委託料には、同じ作品 × 受注者の利用許諾条件（IN）が付き、発注書の「利用許諾条件 L-n」になる。
 * 別々の条件明細なので、委託料の画面では付随する利用許諾条件を、利用許諾条件の画面では対象の委託料を出して、
 * 一体の取り決めだと分かるようにする。報酬に含むかどうかは利用許諾条件の「許諾料の扱い」で持つ（備考に書かない）。
 */
interface Companion {
  id: number; conditionNo: string | null; name: string; kind: string; status: string;
  usageType: string | null; licenseFeeBasis: string | null; covers: boolean; feeLabel?: string | null;
}

export function ConditionCompanions({ condition, onOpen }: {
  condition: { id: number; kind: string; direction: string; deliverableOwnership?: string | null };
  onOpen: (id: number) => void;
}) {
  const asService = condition.kind === "service";
  const asLicense = condition.kind === "license" && condition.direction === "in";
  const [rows, setRows] = useState<Companion[] | null>(null);
  useEffect(() => {
    if (!asService && !asLicense) { setRows(null); return; }
    let alive = true;
    setRows(null);
    api.get<{ companions: Companion[] }>(`/conditions/${condition.id}/companions`)
      .then((r) => { if (alive) setRows(r.companions); })
      .catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [condition.id, asService, asLicense]);
  if (!rows) return null;
  const contractor = condition.deliverableOwnership === "contractor";
  // 発注者帰属の委託料で何も付いていなければ、出す話が無い。
  if (asService && !contractor && !rows.length) return null;
  if (asLicense && !rows.length) return null;

  return (
    <div className="note" style={{ marginBottom: 8 }}>
      <b>{asService ? "付随する利用許諾条件" : "対象の業務委託（受注者帰属の委託料）"}</b>
      <span className="faint">　{asService
        ? "同じ作品 × 受注者の利用許諾条件。発注書ではこの品目の「利用許諾条件 L-n」として出ます"
        : "この利用許諾条件は、発注書ではこれらの品目の「利用許諾条件 L-n」として出ます"}</span>
      {asService && contractor && !rows.length && (
        <div className="tag warn" style={{ marginTop: 4 }}>
          受注者帰属ですが、付随する利用許諾条件がありません（発注書の利用許諾条件は「別途定める」になります）
        </div>
      )}
      {rows.map((c) => {
        const basis = c.licenseFeeBasis as LicenseFeeBasis | null;
        return (
          <div key={c.id} className="row" style={{ gap: 6, marginTop: 4, flexWrap: "wrap", alignItems: "center" }}>
            <span className="code">{c.conditionNo ?? `#${c.id}`}</span>
            <span>{c.name}</span>
            {c.kind === "license" && c.usageType && <span className="tag">{conditionUsageLabel(c.usageType)}</span>}
            {c.kind === "license" && basis && LICENSE_FEE_BASIS_LABEL[basis] && (
              <span className={`tag${basis === "included" || basis === "free" ? " ok" : ""}`}>許諾料：{c.feeLabel ?? LICENSE_FEE_BASIS_LABEL[basis]}</span>
            )}
            {c.covers && <span className="tag" title="対価を兼ねる対応（condition_fee_covers）">対価を兼ねる</span>}
            {c.status !== "active" && <StatusTag kind="condition" value={c.status} />}
            <button type="button" className="btn btn-sm" onClick={() => onOpen(c.id)}>開く</button>
          </div>
        );
      })}
      {/* 発注書が添えるのは、この品目の利用許諾条件の扱いが全部同じときだけ（po-sheet の licenseFeeNote）。 */}
      {asService && rows.length > 0 && rows.every((c) => c.licenseFeeBasis === "included") && (
        <small className="faint" style={{ display: "block", marginTop: 4 }}>
          許諾料が「業務委託報酬に含む」なので、発注書のこの品目の権利の帰属に「報酬に利用許諾の対価を含む」と自動で添えます（備考に書かなくてよい）
        </small>
      )}
    </div>
  );
}
