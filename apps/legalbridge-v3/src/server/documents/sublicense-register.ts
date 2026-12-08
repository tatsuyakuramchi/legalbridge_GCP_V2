/**
 * 再許諾先一覧V1（sublicense_register_v1）。
 *
 * 単独ボードゲーム契約V1（boardgame_license_v1）の再許諾先を、契約書とは別の 1 通にしたもの。
 * 契約書の 02「再許諾」・03 が「再許諾先ごとに料率その他の条件を定めるときは、許諾者と被許諾者が署名した
 * 再許諾先一覧（本契約書の番号を記載した別の文書）による」と受ける。署名すると原契約の一部になり、
 * 原契約と異なるときは一覧が優先する。料率を定めず再許諾先を知らせるだけなら、署名欄を出さずに送ってよい。
 *
 * 行は人が入れる（再許諾先は条件明細から導けない）。列は client/LineItems.tsx の SUBLICENSE_REGISTER_COLUMNS。
 * 本文は infra/v3/templates/sublicense_register_v1.html、本番へは infra/v3/258 が運ぶ。
 */
import type { TemplateVariable } from "./binding.js";
import { FIXED_DEALS } from "./license-terms.js";

export const SUBLICENSE_REGISTER_V1_KEY = "sublicense_register_v1";
export const isSublicenseRegisterTemplate = (templateKey: string): boolean => templateKey === SUBLICENSE_REGISTER_V1_KEY;
/** 行の表の名前（LineItemsEditor の LINE_SECTIONS のキー）。 */
export const SUBLICENSE_REGISTER_ROWS = "slr_rows";
/** 取引モデルの選択肢（条件書の取引モデルと同じ名前）。 */
export const SUBLICENSE_DEAL_NAMES = FIXED_DEALS.map((d) => String(d.name));

type Data = Record<string, any>;

export const SUBLICENSE_REGISTER_V1_VARIABLES: TemplateVariable[] = [
  { name: "書類番号", label: "書類番号", group: "I. 基本情報", dbField: "auto.docNumber", noGuess: true },
  { name: "作成日", label: "作成日", type: "date", group: "I. 基本情報", required: true, dbField: "auto.today", noGuess: true },
  { name: "原契約番号", label: "原契約の番号", group: "I. 基本情報", required: true, noGuess: true,
    helpText: "この一覧が属する単独ボードゲーム契約の番号（例：ARC-ILT-2027-0012）" },
  { name: "原契約名", label: "原契約の名前", group: "I. 基本情報", noGuess: true,
    helpText: "空なら「ボードゲーム利用許諾契約書」" },
  { name: "対象製品", label: "対象製品", group: "I. 基本情報", noGuess: true,
    helpText: "原契約の対象製品の名前（見出しに出る）" },
  { name: "署名欄", label: "署名欄", type: "select", options: ["表示する", "表示しない"], default: "表示する",
    group: "I. 基本情報", noGuess: true,
    helpText: "再許諾先ごとの料率その他の条件を定めるときは「表示する」（署名で原契約の一部になる）。再許諾先を知らせるだけなら「表示しない」" },

  { name: "Licensor_氏名会社名", label: "許諾者 名称", group: "II. 許諾者", required: true,
    dbField: "vendor.vendor_name", noGuess: true },
  { name: "許諾者種別", label: "許諾者 種別", type: "select", options: ["法人", "個人"],
    group: "II. 許諾者", dbField: "vendor.entity_type", noGuess: true },
  { name: "Licensor_住所", label: "許諾者 住所", type: "textarea", group: "II. 許諾者",
    dbField: "vendor.address", noGuess: true },
  { name: "Licensor_代表者名", label: "許諾者 代表者名", group: "II. 許諾者",
    dbField: "vendor.vendor_rep_line", noGuess: true },

  { name: "Licensee_氏名会社名", label: "被許諾者 名称", group: "III. 被許諾者", required: true,
    dbField: "company.name", noGuess: true },
  { name: "Licensee_住所", label: "被許諾者 住所", type: "textarea", group: "III. 被許諾者",
    dbField: "company.address", noGuess: true },
  { name: "Licensee_代表者名", label: "被許諾者 代表者名", group: "III. 被許諾者",
    dbField: "company.rep", noGuess: true },

  { name: SUBLICENSE_REGISTER_ROWS, label: "再許諾先", type: "array", group: "IV. 再許諾先" }
];

const text = (value: unknown) => (value == null ? "" : String(value).trim());
const list = (value: unknown): Data[] =>
  Array.isArray(value) ? value.filter((x): x is Data => Boolean(x) && typeof x === "object") : [];

/** 行を本文の形に。再許諾先の名前が無い行は落とす（足しただけの空の行）。 */
export function sublicenseRows(rows: unknown): Data[] {
  return list(rows)
    .filter((r) => text(r.partner))
    .map((r) => {
      const rate = text(r.rate).replace(/%$/, "");
      return {
        partner: text(r.partner),
        dealModel: text(r.deal_model),
        region: text(r.region),
        language: text(r.language),
        rate: rate ? `${rate}%` : "",
        startDate: text(r.start_date),
        endDate: text(r.end_date),
        note: text(r.note)
      };
    });
}

/** 本文に渡す値。束縛（bound）→ 手入力の順で見る（呼ぶ側が { ...manual, ...bound } を渡す）。 */
export function sublicenseRegisterPatch(context: Data, manual: Data = {}): Data {
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const value = manual[key] ?? context[key];
      if (value != null && String(value).trim() !== "") return String(value).trim();
    }
    return "";
  };
  const rows = sublicenseRows(manual[SUBLICENSE_REGISTER_ROWS]);
  return {
    docNo: pick("書類番号"),
    issueDate: pick("作成日"),
    contractNo: pick("原契約番号"),
    contractTitle: pick("原契約名") || "ボードゲーム利用許諾契約書",
    productName: pick("対象製品"),
    showSignature: pick("署名欄") !== "表示しない",
    licensorName: pick("Licensor_氏名会社名"),
    licensorAddress: pick("Licensor_住所"),
    licensorRep: pick("Licensor_代表者名"),
    licensorIsCorp: pick("許諾者種別") !== "個人",
    licenseeName: pick("Licensee_氏名会社名"),
    licenseeAddress: pick("Licensee_住所"),
    licenseeRep: pick("Licensee_代表者名"),
    rows,
    /** 料率を定めた行があるか。あれば署名が要る（原契約の変更の合意になる）。 */
    hasRates: rows.some((r) => r.rate)
  };
}

/** 発行前の注意（発行は止めない）。 */
export function sublicenseRegisterWarnings(manual: Data = {}): string[] {
  const out: string[] = [];
  const rows = sublicenseRows(manual[SUBLICENSE_REGISTER_ROWS]);
  if (!rows.length) out.push("再許諾先が 1 行もありません。「行を足す」で再許諾先を入れてください");
  if (rows.some((r) => r.rate) && text(manual["署名欄"]) === "表示しない") {
    out.push("料率を定めた行があるのに署名欄を出していません。再許諾先ごとの料率は、両者の署名で原契約の一部になります（原契約 03）");
  }
  return out;
}
