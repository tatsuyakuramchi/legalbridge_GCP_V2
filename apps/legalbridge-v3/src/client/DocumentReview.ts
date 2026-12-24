/** Preview identity covers all information sent to the existing renderer, including draft context.
 *  The local revision increments when edits are applied to the underlying ledger.
 */
export function documentReviewKey(request: object, ledgerRevision = 0): string {
  return JSON.stringify([ledgerRevision, request]);
}
export function isCurrentReview<T extends { key: string }>(value: T | null, expected: string): value is T {
  return value !== null && value.key === expected;
}
export function mayDecideDocument(args: {
  writable: boolean; busy: boolean; templateAvailable: boolean; specCurrent: boolean;
  previewCurrent: boolean; missing: number; statement: boolean; calculationCurrent: boolean;
  eventsReady: boolean;
}): boolean {
  return args.writable && !args.busy && args.templateAvailable && args.specCurrent && args.previewCurrent
    && args.missing === 0 && (!args.statement || args.calculationCurrent) && args.eventsReady;
}
/** A saved table must not resume a different set of source events for the same conditions. */
export function workbenchConditionKey(args:{conditionIds:number[];eventIds?:number[];matterId?:number|null;requestId?:number|null;templateKey?:string|null}) {
  const unique = (ids:number[]) => ids.join(".");
  const base = `c${unique(args.conditionIds)}-${args.matterId??0}-${args.templateKey??""}`;
  return base + (args.eventIds?.length ? `-e${unique(args.eventIds)}` : "") + (args.requestId ? `-q${args.requestId}` : "");
}
