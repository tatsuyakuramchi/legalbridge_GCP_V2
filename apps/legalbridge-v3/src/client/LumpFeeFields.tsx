import {
  PUB_FEE_MODES, PUB_FEE_MODE_LABEL, RELEASE_LABEL, hasLump, hasRoyalty, lumpProblem, lumpRateText, lumpScheduleText, lumpTotal,
  readPubFeeMode, yenText, type LumpInstallment, type LumpPayRule, type PubFeeMode, type PubMediaKind
} from "../server/documents/pub-lump.js";

/**
 * 出版（紙・電子）の作者の条件の払い方と一括の回（infra/v3/244）を入れる欄。
 * 条件の登録（出版の条件を登録）と、条件の編集（直す）の両方で使う。値は親が持つ（LumpDraft）。
 */
export interface LumpRow { amount: string; payRule: LumpPayRule; payOn: string }
export interface LumpDraft { mode: PubFeeMode; rows: LumpRow[] }

export const EMPTY_LUMP: LumpDraft = { mode: "royalty", rows: [] };
const blankRow = (payRule: LumpPayRule = "after_release"): LumpRow => ({ amount: "", payRule, payOn: "" });

export const lumpDraftOf = (mode: unknown, installments: LumpInstallment[] = []): LumpDraft => ({
  mode: readPubFeeMode(mode),
  rows: installments.map((i) => ({ amount: String(i.amount), payRule: i.payRule, payOn: i.payOn ?? "" }))
});

/** 一括の回（主単位）。ロイヤリティだけなら空。 */
export function lumpDraftInstallments(d: LumpDraft): LumpInstallment[] {
  if (!hasLump(d.mode)) return [];
  return d.rows.map((r, i) => ({
    seq: i + 1, amount: Number(r.amount.replace(/[,，\s円]/g, "")) || 0, payRule: r.payRule,
    payOn: r.payRule === "on_date" ? (r.payOn || null) : null
  }));
}

/** 保存する形（PUT /conditions/:id/pub-lump、出版の条件の登録の feeMode／lumpInstallments）。 */
export const lumpDraftPayload = (d: LumpDraft) => ({
  mode: d.mode,
  installments: lumpDraftInstallments(d).map(({ amount, payRule, payOn }) => ({ amount, payRule, payOn }))
});

/** 変わったかの比べ用。 */
export const lumpDraftKey = (d: LumpDraft): string => JSON.stringify(lumpDraftPayload(d));

/** 保存の前の確かめ。rate は料率の欄の値（空なら null）。 */
export const lumpDraftProblem = (d: LumpDraft, rate: number | null): string | null =>
  lumpProblem(d.mode, lumpDraftInstallments(d), rate != null && rate > 0);

const rateTextOf = (rate: number | null) => rate == null || !(rate > 0) ? "料率なし" : `${Number(rate.toFixed(4))}%`;

/** 1 行の要約（「一括 300,000円」「15%（一括 50,000円を前払い）」「ロイヤリティ」）。 */
export function lumpDraftSummary(d: LumpDraft, rate: number | null, currency = "JPY"): string {
  if (!hasLump(d.mode)) return PUB_FEE_MODE_LABEL.royalty;
  return lumpRateText(d.mode, rateTextOf(rate), yenText(lumpTotal(lumpDraftInstallments(d)), currency));
}

export function LumpFeeFields(
  { name, media, currency = "JPY", rate, value, onChange }:
  { name: string; media: PubMediaKind; currency?: string; rate: number | null; value: LumpDraft; onChange: (next: LumpDraft) => void }
) {
  const release = RELEASE_LABEL[media];
  const installments = lumpDraftInstallments(value);
  const problem = lumpDraftProblem(value, rate);
  const setRows = (rows: LumpRow[]) => onChange({ ...value, rows });
  const setRow = (i: number, patch: Partial<LumpRow>) => setRows(value.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const unit = currency === "JPY" ? "円" : currency;

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row" style={{ flexWrap: "wrap", gap: 12 }} role="radiogroup" aria-label={`${media === "print" ? "紙" : "電子"} 払い方`}>
        {PUB_FEE_MODES.map((m) => (
          <label key={m} className="row" style={{ gap: 4 }}>
            <input type="radio" name={`pub-fee-${name}`} checked={value.mode === m}
                   onChange={() => onChange({ mode: m, rows: hasLump(m) && !value.rows.length ? [blankRow()] : value.rows })} />
            {PUB_FEE_MODE_LABEL[m]}
          </label>
        ))}
      </div>
      {value.mode === "lump" && <small className="faint">計算方式が「定額」（一括の合計）になります。料率による許諾料は発生しません（料率は空でよい）</small>}
      {value.mode === "lump_advance" && <small className="faint">一括の合計を前払保証として持ちます。計算書でロイヤリティから差し引き、超えた分だけを払います</small>}
      {value.mode === "lump_separate" && <small className="faint">一括とは別に、料率によるロイヤリティも払います</small>}

      {hasLump(value.mode) && (
        <div className="tablewrap"><table>
          <thead><tr><th style={{ whiteSpace: "nowrap" }}>回</th><th className="num">金額（税抜・{unit}）</th><th>支払時期</th><th /></tr></thead>
          <tbody>{value.rows.map((r, i) => (
            <tr key={i}>
              <td style={{ whiteSpace: "nowrap" }}>{i + 1}回目</td>
              <td className="num"><input value={r.amount} inputMode="numeric" aria-label={`${i + 1}回目の金額`}
                                         style={{ width: 130, textAlign: "right" }}
                                         onChange={(e) => setRow(i, { amount: e.target.value })} /></td>
              <td>
                <select value={r.payRule} aria-label={`${i + 1}回目の支払時期`}
                        onChange={(e) => setRow(i, { payRule: e.target.value as LumpPayRule })}>
                  <option value="after_release">{release}を含む月の翌月末日</option>
                  <option value="on_date">期日を指定</option>
                </select>
                {r.payRule === "on_date" && (
                  <input type="date" value={r.payOn} aria-label={`${i + 1}回目の期日`} style={{ marginLeft: 8 }}
                         onChange={(e) => setRow(i, { payOn: e.target.value })} />
                )}
              </td>
              <td style={{ whiteSpace: "nowrap" }}>{value.rows.length > 1 && (
                <button type="button" className="linky" onClick={() => setRows(value.rows.filter((_, j) => j !== i))}>外す</button>
              )}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {hasLump(value.mode) && (
        <div className="row" style={{ gap: 12 }}>
          <button type="button" className="btn btn-sm" onClick={() => setRows([...value.rows, blankRow("on_date")])}>回を足す</button>
          <span>合計 {yenText(lumpTotal(installments), currency)}</span>
        </div>
      )}
      {hasLump(value.mode) && !problem && (
        <small className="faint">
          条件書の一覧の欄：{lumpRateText(value.mode, rateTextOf(rate), yenText(lumpTotal(installments), currency))}
          ／備考：{lumpScheduleText(media, installments, currency)}
        </small>
      )}
      {problem && <div className="note warn">{problem}</div>}
      {!hasLump(value.mode) && hasRoyalty(value.mode) && <small className="faint">料率によるロイヤリティだけ（これまでどおり）</small>}
    </div>
  );
}
