/**
 * 再許諾先報告書V1（sublicense_register_v1）。
 *
 * 単独ボードゲーム契約V1（boardgame_license_v1）の再許諾先を、被許諾者から許諾者へ知らせる報告書。契約書とは別の 1 通。
 * 契約書の 02「再許諾」・03 が「再許諾先は、被許諾者が許諾者に交付する再許諾先報告書（本契約書の番号を記載した別の文書）
 * により知らせる」と受ける。報告書なので署名欄は無く、原契約の条件（料率など）を変えない。料率の列も置かない
 * （料率は原契約の取引モデルごとの料率による）。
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
  { name: "作成日", label: "報告日", type: "date", group: "I. 基本情報", required: true, dbField: "auto.today", noGuess: true },
  { name: "原契約番号", label: "原契約の番号", group: "I. 基本情報", required: true, noGuess: true,
    helpText: "この報告の対象の単独ボードゲーム契約の番号（例：ARC-ILT-2027-0012）" },
  { name: "原契約名", label: "原契約の名前", group: "I. 基本情報", noGuess: true,
    helpText: "空なら「ボードゲーム利用許諾契約書」" },
  { name: "対象製品", label: "対象製品", group: "I. 基本情報", noGuess: true,
    helpText: "原契約の対象製品の名前" },
  { name: "備考", label: "備考", type: "textarea", group: "I. 基本情報", noGuess: true,
    helpText: "報告に添える文（任意）。表の下に出る" },

  { name: "Licensor_氏名会社名", label: "宛先（許諾者）名称", group: "II. 宛先（許諾者）", required: true,
    dbField: "vendor.vendor_name", noGuess: true },
  { name: "許諾者種別", label: "宛先（許諾者）種別", type: "select", options: ["法人", "個人"],
    group: "II. 宛先（許諾者）", dbField: "vendor.entity_type", noGuess: true, helpText: "法人は「御中」、個人は「様」" },

  { name: "Licensee_氏名会社名", label: "報告者（被許諾者）名称", group: "III. 報告者（被許諾者）", required: true,
    dbField: "company.name", noGuess: true },
  { name: "Licensee_住所", label: "報告者（被許諾者）住所", type: "textarea", group: "III. 報告者（被許諾者）",
    dbField: "company.address", noGuess: true },
  { name: "Licensee_代表者名", label: "報告者（被許諾者）代表者名", group: "III. 報告者（被許諾者）",
    dbField: "company.rep", noGuess: true },
  { name: "Licensee_担当者", label: "報告者（被許諾者）担当者・連絡先", group: "III. 報告者（被許諾者）", noGuess: true,
    helpText: "問い合わせ先（任意）" },

  { name: SUBLICENSE_REGISTER_ROWS, label: "再許諾先", type: "array", group: "IV. 再許諾先" }
];

const text = (value: unknown) => (value == null ? "" : String(value).trim());
const list = (value: unknown): Data[] =>
  Array.isArray(value) ? value.filter((x): x is Data => Boolean(x) && typeof x === "object") : [];

/** 行を本文の形に。再許諾先の名前が無い行は落とす（足しただけの空の行）。 */
export function sublicenseRows(rows: unknown): Data[] {
  return list(rows)
    .filter((r) => text(r.partner))
    .map((r) => ({
      partner: text(r.partner),
      dealModel: text(r.deal_model),
      region: text(r.region),
      language: text(r.language),
      startDate: text(r.start_date),
      endDate: text(r.end_date),
      note: text(r.note)
    }));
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
  return {
    docNo: pick("書類番号"),
    issueDate: pick("作成日"),
    contractNo: pick("原契約番号"),
    contractTitle: pick("原契約名") || "ボードゲーム利用許諾契約書",
    productName: pick("対象製品"),
    remarks: pick("備考"),
    licensorName: pick("Licensor_氏名会社名"),
    /** 宛名の敬称。個人は「様」、それ以外は「御中」。 */
    licensorHonorific: pick("許諾者種別") === "個人" ? "様" : "御中",
    licenseeName: pick("Licensee_氏名会社名"),
    licenseeAddress: pick("Licensee_住所"),
    licenseeRep: pick("Licensee_代表者名"),
    licenseeContact: pick("Licensee_担当者"),
    rows: sublicenseRows(manual[SUBLICENSE_REGISTER_ROWS])
  };
}

/** 発行前の注意（発行は止めない）。 */
export function sublicenseRegisterWarnings(manual: Data = {}): string[] {
  const rows = sublicenseRows(manual[SUBLICENSE_REGISTER_ROWS]);
  return rows.length ? [] : ["再許諾先が 1 行もありません。「行を足す」で再許諾先を入れてください"];
}
