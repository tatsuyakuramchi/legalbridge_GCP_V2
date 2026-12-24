/**
 * 画面の場所を URL（ハッシュ）に写す（第 3 段）。
 *
 *   #/documents/123?step=party_check   文書 123 の送る流れ・相手方確認
 *   #/agreement-map/5?mode=tidy        取引先 5 の整理する
 *   #/ops/fixes                        運用 › 一括修正
 *   #/conditions/88                    条件明細 88
 *
 * 形は `#/<画面>[/<id>][?k=v&…]`。ブラウザの戻る・進むで画面が戻り、リンクを貼れば同じ場所が開く。
 * 作業テーブルの途中の状態は URL に入れない（このブラウザに残してあるので、開けば続きから）。
 *
 * 書くのは App（画面と選んだ行が変わったとき）。読むのは App（初回と戻る・進む）。
 * 画面の中の細かい段（送る流れの段）は、その部品が `replaceRouteParams` で足す。
 */

export interface Route {
  view: string;
  id?: number | null;
  params: Record<string, string>;
}

export function parseHash(hash: string): Route | null {
  const raw = hash.replace(/^#\/?/, "");
  if (!raw) return null;
  const [pathPart, query = ""] = raw.split("?", 2) as [string, string | undefined];
  const [view, idPart] = pathPart.split("/", 2) as [string, string | undefined];
  if (!view) return null;
  const params: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(query)) params[k] = v;
  const id = idPart && /^\d+$/.test(idPart) ? Number(idPart) : idPart ? null : undefined;
  // `#/ops/fixes` のように id の場所に名前が来る画面は、名前を params.sub に入れる。
  if (idPart && id === null) params.sub = idPart;
  return { view, id: id ?? undefined, params };
}

export function formatHash(route: Route): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(route.params)) if (v !== "" && k !== "sub") q.set(k, v);
  const sub = route.params.sub;
  const path = `#/${route.view}${route.id ? `/${route.id}` : sub ? `/${sub}` : ""}`;
  const qs = q.toString();
  return qs ? `${path}?${qs}` : path;
}

/** ハッシュの道の部分（? より前）。同じ場所かどうかはここで見る。 */
export const routePath = (hash: string): string => hash.replace(/^#\/?/, "").split("?", 1)[0] ?? "";

/** いまの場所のまま、問い合わせの部分だけ差し替える（履歴は増やさない）。空の値は消す。 */
export function replaceRouteParams(patch: Record<string, string | null | undefined>): void {
  if (typeof window === "undefined") return;
  const current = parseHash(window.location.hash);
  if (!current) return;
  const params = { ...current.params };
  for (const [k, v] of Object.entries(patch)) { if (v == null || v === "") delete params[k]; else params[k] = v; }
  const next = formatHash({ ...current, params });
  if (next !== window.location.hash) window.history.replaceState(window.history.state, "", next);
}

/** 場所を動かす（履歴に積む）。道が同じなら問い合わせだけ置き換える。 */
export function pushRoute(route: Route): void {
  if (typeof window === "undefined") return;
  const next = formatHash(route);
  const cur = window.location.hash;
  if (next === cur) return;
  if (routePath(next) === routePath(cur)) {
    // 同じ画面・同じ行。段などの細かい違いは履歴に積まない。
    window.history.replaceState(window.history.state, "", next);
  } else {
    window.history.pushState(deeper(window.history.state), "", next);
    announceDepth();
  }
}

/**
 * アプリの中で何歩進んだか（履歴の state に持つ）。画面の上の「← 前の画面へ戻る」を出すかどうかに使う。
 * ブラウザの履歴は「戻れるか」を教えてくれないので、進むたびに自分で数える。0 はアプリに入った場所。
 */
export const DEPTH_EVENT = "lb:route-depth";
export const depthOf = (state: unknown): number => {
  const n = Number((state as { lbDepth?: unknown } | null)?.lbDepth);
  return Number.isInteger(n) && n > 0 ? n : 0;
};
const deeper = (state: unknown): Record<string, unknown> =>
  ({ ...(state && typeof state === "object" ? state as Record<string, unknown> : {}), lbDepth: depthOf(state) + 1 });
const announceDepth = () => window.dispatchEvent(new Event(DEPTH_EVENT));
/** いまの場所の深さ（0 なら、アプリの中に戻る先は無い）。 */
export const routeDepth = (): number => (typeof window === "undefined" ? 0 : depthOf(window.history.state));

/** ハッシュを指して場所を動かす（履歴に積み、App に知らせる）。部品から別の画面へ飛ぶとき。 */
export function pushHash(hash: string): void {
  if (typeof window === "undefined" || hash === window.location.hash) return;
  window.history.pushState(deeper(window.history.state), "", hash);
  window.dispatchEvent(new PopStateEvent("popstate"));
  announceDepth();
}

/**
 * 作品のページの「許諾料の計算書」を開く（ボードゲームの許諾料の計算書の入口はここだけ。docs/royalty-map.md）。
 * ほかの画面の「計算書を作る」はここへ飛ぶ。履歴に積み、App に場所が動いたことを知らせる。
 */
export const WORK_ROYALTY_TAB = "royalty";
export function openWorkRoyalty(workId: number): void {
  if (typeof window === "undefined") return;
  pushHash(formatHash({ view: "works", id: workId, params: { tab: WORK_ROYALTY_TAB } }));
}
/** いまの URL が作品の「許諾料の計算書」を指しているか（作品の画面が開いた直後に読む）。 */
export const wantsWorkRoyalty = (): boolean =>
  typeof window !== "undefined" && parseHash(window.location.hash)?.params.tab === WORK_ROYALTY_TAB;

/** 作品横断の権利マッピングから、個別作品の地域×言語マトリクスへ。 */
export const WORK_MATRIX_TAB = "matrix";
export const WORK_RIGHTS_TAB = "rights";
/** 横断マップから引き継ぐ表示位置。判定や許諾データそのものは変更しない。 */
export interface WorkMatrixFocus {
  region?: string | null; language?: string | null; partyId?: number | null; includeEnded?: boolean;
}
export function workMatrixRoute(workId: number, focus?: WorkMatrixFocus): Route {
  const params: Record<string, string> = { tab: WORK_MATRIX_TAB };
  if (focus?.region) params.region = focus.region;
  if (focus?.language) params.language = focus.language;
  if (focus?.partyId && Number.isSafeInteger(focus.partyId) && focus.partyId > 0) params.party = String(focus.partyId);
  if (focus?.includeEnded) params.ended = "1";
  return { view: "works", id: workId, params };
}
export function openWorkMatrix(workId: number, focus?: WorkMatrixFocus): void {
  pushHash(formatHash(workMatrixRoute(workId, focus)));
}
export function openWorkRights(workId: number): void {
  pushHash(formatHash({ view: "works", id: workId, params: { tab: WORK_RIGHTS_TAB } }));
}
export function workMatrixTarget(hash = typeof window === "undefined" ? "" : window.location.hash):
  { workId: number; focus: WorkMatrixFocus } | null {
  const r = parseHash(hash);
  if (r?.view !== "works" || r.params.tab !== WORK_MATRIX_TAB || !r.id || !Number.isSafeInteger(r.id) || r.id < 1) return null;
  const party = Number(r.params.party);
  return { workId: r.id, focus: {
    region: r.params.region || null, language: r.params.language || null,
    partyId: Number.isSafeInteger(party) && party > 0 ? party : null,
    includeEnded: r.params.ended === "1"
  } };
}
export function wantsWorkMatrix(hash = typeof window === "undefined" ? "" : window.location.hash): boolean {
  const route = parseHash(hash);
  return route?.view === "works" && route.params.tab === WORK_MATRIX_TAB;
}

/**
 * 作品のページの「出版の台帳」を開く。共著者の計算書がまだの回から来たときは、その受取人と条件を添える
 * （出版の台帳がその受取人の計算書がまだの行を選び、受取人を選んだ状態にする）。
 */
export const WORK_PUB_TAB = "pub";
export interface PubLedgerFocus { conditionId: number | null; payeePartyId: number; nonce: number }
export function openWorkPubLedger(workId: number, focus?: { conditionId?: number | null; payeePartyId: number } | null): void {
  if (typeof window === "undefined") return;
  const params: Record<string, string> = { tab: WORK_PUB_TAB };
  if (focus) {
    params.payee = String(focus.payeePartyId);
    if (focus.conditionId) params.cond = String(focus.conditionId);
  }
  pushHash(formatHash({ view: "works", id: workId, params }));
}
/** いまの URL が作品の「出版の台帳」を指していれば、その作品と受取人（無ければ null）。 */
export function pubLedgerTarget(hash = typeof window === "undefined" ? "" : window.location.hash):
  { workId: number | null; focus: PubLedgerFocus | null } | null {
  const r = parseHash(hash);
  if (!r || r.view !== "works" || r.params.tab !== WORK_PUB_TAB) return null;
  const payee = Number(r.params.payee);
  const cond = Number(r.params.cond);
  return {
    workId: r.id ?? null,
    focus: payee > 0 ? { payeePartyId: payee, conditionId: cond > 0 ? cond : null, nonce: Date.now() } : null
  };
}

/** ボードゲームの取引モデル（自社製造・自社販売／自社製造・他社販売／再許諾）か。出版（紙・電子）は含めない。 */
export const isGameUsage = (usageType: string | null | undefined): boolean =>
  usageType === "in_house" || usageType === "oem" || usageType === "sublicense";
