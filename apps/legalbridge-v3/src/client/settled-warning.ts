/**
 * 清算済みの線（中間・最終清算）より前の日付の実績を入れたときの警告（止めない）。
 * サーバは実績に「清算後の追加」の印を付け、warning を返す。入れた人がその場で気づけるように出す。
 */
export function showSettledWarning(result: unknown): void {
  const warning = (result as { warning?: unknown } | null | undefined)?.warning;
  if (typeof warning === "string" && warning && typeof window !== "undefined") window.alert(warning);
}
