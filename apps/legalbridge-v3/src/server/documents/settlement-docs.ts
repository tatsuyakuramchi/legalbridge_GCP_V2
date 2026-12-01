/**
 * 実績を「決済する」文書かどうか。
 *
 * 実績（納品・検収・売上）の出どころは発注書だが、その実績に基づいて作るのは
 * 検収書・納品書（業務委託）や利用許諾料計算書（許諾）で、支払はそこから起こる。
 * 実績が結びつく（document_id を持つ）のはこの決済文書だけ。発注書や条件書を
 * 実績から作っても、その文書が実績を占有してはいけない。占有すると、本来の
 * 検収書・計算書が「別の文書に結びついている」と弾かれて作れなくなる。
 *
 * ひな形の鍵で見る。案件の支払タブ（MatterPayments）が使う判定と同じにしてある。
 */
import { isQuasiMandate } from "../conditions/time-settlement.js";

export const SETTLEMENT_TEMPLATE_PATTERN = /inspection|acceptance|delivery|statement|royalty|completion/;

/**
 * 役務提供完了通知書（A-073）。準委任で時間精算（月間包括枠＋実績時間）の委託料の決済文書。
 * 検収書の役務提供版：成果物の検収ではなく、その月の役務の提供が完了したことを確認する。
 */
export const SERVICE_COMPLETION_KEY = "service_completion_notice";

/**
 * 利用許諾料計算書のひな形。従来の計算書と、出版（紙・電子）専用の計算書
 * （本文に作品ごとの要約、別紙に報告月・書店ごとの明細。royalty/statement-issue.ts）。
 * 計算書かどうかはここで見る（鍵を 1 つに決め打ちすると、出版の計算書が
 * 送付・経理提出・工程表から漏れる）。
 */
export const ROYALTY_STATEMENT_KEYS = ["royalty_statement", "royalty_statement_pub"];
export const isRoyaltyStatementKey = (templateKey: string | null | undefined): boolean =>
  ROYALTY_STATEMENT_KEYS.includes(String(templateKey ?? ""));

export function settlesEvents(templateKey: string | null | undefined): boolean {
  return SETTLEMENT_TEMPLATE_PATTERN.test(String(templateKey ?? ""));
}

/**
 * 条件ごとに、実績を決済する文書の呼び名とひな形。
 *   許諾・製品 … 計算書
 *   委託料で 準委任（契約形式） … 役務提供完了通知書
 *     （準委任は仕事の完成を約束しないので「検収」は無い。役務の提供が完了したことを通知する）
 *   それ以外の業務委託（請負など） … 検収書
 * ひな形は契約の種類だけで決める（2026-12-01 の決定：検収書は請負、役務提供完了通知書は準委任）。
 * 算定方式（固定・定期払い・売上連動・時間精算）では変えない。請負で時間精算の発注は検収書で、
 * 包括枠・超過・控除は明細の行に分けて出す（template-context.ts の timeSettledLines）。
 * 種類の文字だけを渡す古い呼び方も通す（契約形式は見ない＝検収書）。timeSettlement は呼ぶ側のために残すが見ない。
 */
export function settlementDocFor(
  c: string | null | undefined
    | { kind: string | null | undefined; timeSettlement?: boolean | null; contractForm?: string | null }
): { label: string; templateKey: string } {
  const kind = typeof c === "string" || c === null || c === undefined ? c : c.kind;
  const quasi = typeof c === "object" && c !== null ? isQuasiMandate(c.contractForm) : false;
  if (kind === "license" || kind === "product") return { label: "計算書", templateKey: "royalty_statement" };
  if (kind === "service" && quasi) return { label: "役務提供完了通知書", templateKey: SERVICE_COMPLETION_KEY };
  return { label: "検収書", templateKey: "inspection_certificate" };
}

/** 決済文書に載せる条件（ひな形の決め方に要るものだけ）。 */
export interface SettlementCondition {
  id: number; name?: string | null; kind: string | null | undefined; contractForm?: string | null;
  counterpartyId?: number | null; counterpartyName?: string | null;
}

/**
 * ひな形と契約の種類が合わない条件（2026-12-01：検収書は請負だけ、役務提供完了通知書は準委任だけ）。
 * 見るのは委託料（kind = service）の条件だけ。実費・手数料の条件は委託料の紙に一緒に載るので見ない。
 * 国内の 2 つのひな形だけが対象（海外向けの検収書・計算書は別）。合っていれば null、合わなければ断る文。
 */
export function contractTypeMismatch(templateKey: string, conditions: SettlementCondition[]): string | null {
  if (templateKey !== "inspection_certificate" && templateKey !== SERVICE_COMPLETION_KEY) return null;
  const wrong = conditions.filter((c) => c.kind === "service"
    && settlementDocFor({ kind: c.kind, contractForm: c.contractForm ?? null }).templateKey !== templateKey);
  if (!wrong.length) return null;
  const names = wrong.slice(0, 3).map((c) => c.name || `条件 ${c.id}`).join("・") + (wrong.length > 3 ? ` ほか ${wrong.length - 3} 件` : "");
  return templateKey === SERVICE_COMPLETION_KEY
    ? `役務提供完了通知書は準委任の条件だけに使います。${names} は準委任ではないので、検収書で作ってください（準委任なら条件明細の契約形式を「準委任」にする）`
    : `検収書は請負の条件だけに使います。${names} は準委任なので、役務提供完了通知書で作ってください`;
}

/**
 * 選んだ条件を、決済文書 1 通ずつのまとまりに分ける：相手先 × ひな形（＝契約の種類）。
 * 請負と準委任を一緒に選んだら、検収書と役務提供完了通知書の 2 通になる。
 * 委託料でない条件（実費・手数料）は、同じ相手先の最初のまとまりに付ける（委託料が無ければ検収書）。
 */
export function settlementGroups(conditions: SettlementCondition[]): Array<{
  templateKey: string; label: string; counterpartyId: number | null; counterpartyName: string | null; conditionIds: number[];
}> {
  const groups = new Map<string, { templateKey: string; label: string; counterpartyId: number | null; counterpartyName: string | null; conditionIds: number[] }>();
  const extras: SettlementCondition[] = [];
  for (const c of conditions) {
    if (c.kind !== "service") { extras.push(c); continue; }
    const doc = settlementDocFor({ kind: c.kind, contractForm: c.contractForm ?? null });
    const key = `${c.counterpartyId ?? 0}:${doc.templateKey}`;
    const g = groups.get(key) ?? { ...doc, counterpartyId: c.counterpartyId ?? null, counterpartyName: c.counterpartyName ?? null, conditionIds: [] };
    g.conditionIds.push(c.id); groups.set(key, g);
  }
  for (const c of extras) {
    const home = [...groups.values()].find((g) => g.counterpartyId === (c.counterpartyId ?? null));
    if (home) { home.conditionIds.push(c.id); continue; }
    const doc = settlementDocFor(c.kind);
    const key = `${c.counterpartyId ?? 0}:${doc.templateKey}`;
    const g = groups.get(key) ?? { ...doc, counterpartyId: c.counterpartyId ?? null, counterpartyName: c.counterpartyName ?? null, conditionIds: [] };
    g.conditionIds.push(c.id); groups.set(key, g);
  }
  return [...groups.values()];
}
