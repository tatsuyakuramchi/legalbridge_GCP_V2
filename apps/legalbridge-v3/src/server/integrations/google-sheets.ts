import fs from "node:fs";
import { GoogleAuth } from "google-auth-library";

/**
 * Google スプレッドシートの読み書き（GAS の作成ツールとのやり取り用）。
 *   読む … 台帳（GAS が書く）。シートの名前を指定できる（無ければ 1 枚目）
 *   書く … 一覧（アプリが書く。取引先・契約・作品など）。シートが無ければ足し、中身を丸ごと入れ替える
 * 認証は Drive と同じ順番（鍵ファイル → 実行用のサービスアカウント）。書くシートは編集者で共有してもらう。
 */

/** 台帳を読む口（テストでは差し替える）。sheet を省くと 1 枚目。 */
export interface SheetValuesReader { values(spreadsheetId: string, sheet?: string): Promise<unknown[][]> }
/** 一覧を書く口（テストでは差し替える）。 */
export interface SheetValuesWriter { replace(spreadsheetId: string, sheet: string, values: unknown[][]): Promise<void> }

const BASE = "https://sheets.googleapis.com/v4/spreadsheets";
/** シート名を A1 記法に（' は '' に重ねる）。 */
export const a1 = (sheet: string, range: string) => `'${sheet.replace(/'/g, "''")}'!${range}`;

export class GoogleSheets implements SheetValuesReader, SheetValuesWriter {
  private readonly auth: GoogleAuth;
  constructor(keyFilePath = "", writable = false) {
    const keyFile = keyFilePath.trim();
    this.auth = new GoogleAuth({
      ...(keyFile && fs.existsSync(keyFile) ? { keyFile } : {}),
      scopes: [writable ? "https://www.googleapis.com/auth/spreadsheets" : "https://www.googleapis.com/auth/spreadsheets.readonly"]
    });
  }

  private async call(url: string, init: { method?: string; body?: unknown } = {}, what = "スプレッドシート"): Promise<any> {
    const client = await this.auth.getClient();
    const token = (await client.getAccessToken()).token;
    const res = await fetch(url, {
      method: init.method ?? "GET",
      headers: { Authorization: `Bearer ${token}`, ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(res.status === 403 || res.status === 404
        ? `${what}を開けません（${res.status}）。スプレッドシートをアプリのサービスアカウントに共有してください`
        : `${what}を開けません（${res.status} ${body.slice(0, 200)}）`);
    }
    return res.json();
  }

  async values(spreadsheetId: string, sheet?: string): Promise<unknown[][]> {
    const range = sheet ? a1(sheet, "A1:CZ") : "A1:CZ";
    const url = new URL(`${BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`);
    // 日付は表示の文字で受け取る。
    url.searchParams.set("valueRenderOption", "FORMATTED_VALUE");
    try { return ((await this.call(url.toString(), {}, "台帳")) as { values?: unknown[][] }).values ?? []; }
    catch (error) {
      // シートが無い（400 Unable to parse range）は、名前を添えて返す。
      if (sheet && /Unable to parse range/.test((error as Error).message)) throw new Error(`台帳にシート「${sheet}」がありません`);
      throw error;
    }
  }

  async replace(spreadsheetId: string, sheet: string, values: unknown[][]): Promise<void> {
    const id = encodeURIComponent(spreadsheetId);
    const meta = await this.call(`${BASE}/${id}?fields=sheets.properties.title`, {}, "一覧のスプレッドシート") as
      { sheets?: Array<{ properties?: { title?: string } }> };
    if (!(meta.sheets ?? []).some((s) => s.properties?.title === sheet)) {
      await this.call(`${BASE}/${id}:batchUpdate`, { method: "POST", body: { requests: [{ addSheet: { properties: { title: sheet } } }] } }, "一覧のスプレッドシート");
    }
    await this.call(`${BASE}/${id}/values/${encodeURIComponent(a1(sheet, "A:CZ"))}:clear`, { method: "POST", body: {} }, "一覧のスプレッドシート");
    // RAW：番号や電話を数や日付に読み替えさせない。
    await this.call(`${BASE}/${id}/values/${encodeURIComponent(a1(sheet, "A1"))}?valueInputOption=RAW`,
      { method: "PUT", body: { values } }, "一覧のスプレッドシート");
  }
}

/** URL を貼られても ID を取り出す（/spreadsheets/d/<ID>/）。読めなければ理由。 */
export function spreadsheetIdOf(input: unknown): { id: string; error?: string } {
  const raw = String(input ?? "").trim();
  const id = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(raw)?.[1] ?? raw;
  return id && !/^[A-Za-z0-9_-]{20,}$/.test(id) ? { id, error: `スプレッドシートの ID が読めません（${raw}）` } : { id };
}
