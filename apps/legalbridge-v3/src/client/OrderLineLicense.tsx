import { useEffect, useState } from "react";
import { api, ApiError } from "./api.js";
import { Modal } from "./Modal.js";
import { conditionUsageLabel } from "../server/core/condition-usage.js";
import { licenseFeeMissing, licensePayload, licensePeriodMissing, LicenseTermsSection, newLicenseDraft, type LicenseDraft }
  from "./LicenseTermsSection.js";

/**
 * 発注台帳の明細の行の「利用許諾条件」（2026-12-05）。
 *
 * 権利の帰属が受注者の品目には、同じ作品 × 受注者の利用許諾条件（IN）が付き、発注書の「利用許諾条件 L-n」になる。
 * 委託料を『業務委託（発注）』で登録すれば一緒にできるが、台帳に後から足した品目や、無効にしてしまったときに
 * 台帳から立て直せるよう、行ごとに今の利用許諾条件を出し、無ければ「＋ 利用許諾条件を作る」で作る。
 * 計算方法は 4 択（一括・一括＋ロイヤリティ・ロイヤリティ・業務委託料に含む）。利用許諾条件は明細の行にはならない。
 */
interface Companion {
  id: number; conditionNo: string | null; name: string; kind: string; status: string;
  usageType: string | null; licenseFeeBasis: string | null; feeLabel?: string | null;
}
interface Detail {
  id: number; name: string; kind: string; direction: string; deliverableOwnership?: string | null;
  work: { id: number; title: string } | null;
  counterparty: { id: number; name: string } | null;
  agreement: { id: number; agreementNo: string | null; title: string } | null;
  termStart: string | null; termEnd?: string | null; deliveryDue: string | null; flatAmount: number | null;
}
interface Agreement { id: number; agreementNo: string | null; title: string; counterparty?: { id: number } | null }

export function OrderLineLicense({ conditionId, locked, onChanged }: {
  conditionId: number; locked: boolean;
  /** 作ったあと（台帳の紙のプレビューを組み直す）。 */
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [rows, setRows] = useState<Companion[] | null>(null);
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    Promise.all([
      api.get<Detail>(`/conditions/${conditionId}`),
      api.get<{ companions: Companion[] }>(`/conditions/${conditionId}/companions`)
    ]).then(([d, c]) => { if (alive) { setDetail(d); setRows(c.companions.filter((x) => x.kind === "license")); } })
      .catch(() => { if (alive) { setDetail(null); setRows(null); } });
    return () => { alive = false; };
  }, [conditionId, tick]);
  if (!detail || !rows || detail.deliverableOwnership !== "contractor") return null;

  return (
    <div className="stack" style={{ gap: 2, marginTop: 4, fontSize: 11.5 }}>
      {rows.map((c) => (
        <div key={c.id} className="faint">
          許諾 <a className="code" href={`#/conditions/${c.id}`}>{c.conditionNo ?? `#${c.id}`}</a>
          {c.usageType ? ` ${conditionUsageLabel(c.usageType)}` : ""}
          {c.feeLabel ? `・${c.feeLabel}` : ""}
        </div>
      ))}
      {!rows.length && <span className="tag warn" style={{ fontSize: 11 }}>利用許諾条件なし</span>}
      {!locked && (
        <div>
          <button type="button" className="linky" onClick={() => setOpen(true)}>
            {rows.length ? "＋ 利用形態を足す" : "＋ 利用許諾条件を作る"}
          </button>
        </div>
      )}
      {open && (
        <LicenseDialog detail={detail} onClose={() => setOpen(false)}
          onCreated={() => { setOpen(false); setTick((t) => t + 1); onChanged(); }} />
      )}
    </div>
  );
}

function LicenseDialog({ detail, onClose, onCreated }: { detail: Detail; onClose: () => void; onCreated: () => void }) {
  const [lic, setLicDraft] = useState<LicenseDraft>(() => newLicenseDraft("included"));
  const [agreements, setAgreements] = useState<Agreement[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.get<{ agreements: Agreement[] }>("/agreements").then((a) => setAgreements(a.agreements)).catch(() => undefined);
  }, []);
  const partyId = detail.counterparty ? String(detail.counterparty.id) : "";
  const options = agreements.filter((a) => !partyId || String(a.counterparty?.id ?? "") === partyId);
  const baseAgreementId = detail.agreement ? String(detail.agreement.id) : "";
  const workId = detail.work ? String(detail.work.id) : "";
  const missing = [
    !workId ? "作品（先に品目の「＋ 作品を紐づける」で作品を付ける）" : null,
    lic.mode === "in_lieu" ? "計算方法（初版の利用許諾料を報酬として払う形は、条件明細の編集画面で）" : null,
    ...licenseFeeMissing(lic),
    licensePeriodMissing(lic)
  ].filter((m): m is string => Boolean(m));

  async function submit() {
    setBusy(true); setError(null);
    try {
      const body = licensePayload(lic, { workId, termStart: detail.termStart ?? "" });
      const r = await api.post<{ id: number; conditionNo: string | null; existed: boolean }>(
        `/conditions/${detail.id}/service-license`, body);
      if (r.existed) {
        setError(`同じ作品 × 受注者 × 利用形態の利用許諾条件 ${r.conditionNo ?? `#${r.id}`} がもうあります（新しくは作りませんでした）`);
        setBusy(false);
        return;
      }
      onCreated();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <Modal wide title={`利用許諾条件を作る：${detail.name}`} onClose={onClose}>
      <div className="stack" style={{ gap: 8 }}>
        <span className="faint">
          作品「{detail.work?.title ?? "（未設定）"}」× 受注者「{detail.counterparty?.name ?? "（未設定）"}」の利用許諾条件（IN）を作ります。
          台帳の明細の行にはならず、発注書の「利用許諾条件 L-n」として出ます。
        </span>
        <LicenseTermsSection draft={lic} onChange={(patch) => setLicDraft((d) => ({ ...d, ...patch }))}
          deliverables={[{ label: detail.name, name: detail.name, amount: Number(detail.flatAmount ?? 0), deliveryDue: detail.deliveryDue ?? "" }]}
          workId={workId} agreements={options} baseAgreementId={baseAgreementId}
          servicePeriod={{ start: detail.termStart ?? "", end: detail.termEnd ?? "" }} title={detail.name} allowInLieu={false} />
        {error && <div className="alert">{error}</div>}
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <button className="btn" disabled={busy || missing.length > 0} onClick={() => void submit()}>利用許諾条件を作る</button>
          <button className="btn btn-sm" type="button" onClick={onClose}>やめる</button>
          {missing.length > 0 && <span className="faint">あと：{missing.join("・")}</span>}
        </div>
      </div>
    </Modal>
  );
}
