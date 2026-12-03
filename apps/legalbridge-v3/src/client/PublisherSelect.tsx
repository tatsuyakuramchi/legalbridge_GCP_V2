import { useEffect, useState } from "react";
import { api } from "./api.js";
import { SearchSelect, searchParties } from "./SearchSelect.js";

/**
 * 版元を選ぶ（出版の作者の条件の「版元」＝対象の許諾先。2026-12）。
 *
 * 版元は数社に決まっているので、名前を打って探すのではなく、候補から選ぶ。候補は出版の条件で版元に選ばれている取引先と
 * 刊行物の版元（GET /publishers。使われている数の多い順）。候補に無い版元は「ほかの取引先を探す…」から探す。
 * 空は一律（版元を決めない）。
 */

export interface Publisher { id: number; name: string }

let cache: Promise<Publisher[]> | null = null;
/** 版元の候補（画面を開いている間は 1 回だけ読む）。 */
export function loadPublishers(): Promise<Publisher[]> {
  cache ??= api.get<{ publishers: Publisher[] }>("/publishers").then((r) => r.publishers).catch(() => { cache = null; return []; });
  return cache;
}
export function usePublishers(): Publisher[] {
  const [list, setList] = useState<Publisher[]>([]);
  useEffect(() => { let live = true; void loadPublishers().then((x) => { if (live) setList(x); }); return () => { live = false; }; }, []);
  return list;
}

/** 候補に、いま入っている版元とその作品で使われている相手（extra）を足す（純粋関数）。重ねない。 */
export function publisherOptions(base: Publisher[], extra: Publisher[], current: Publisher | null): Publisher[] {
  const out: Publisher[] = [];
  for (const p of [...(current ? [current] : []), ...extra, ...base]) if (p && !out.some((x) => x.id === p.id)) out.push(p);
  return out;
}

export function PublisherSelect({ value, valueLabel, onChange, extra = [], excludeId = null, emptyLabel = "一律（版元を決めない）", ariaLabel = "版元" }: {
  /** 取引先の id（文字列。空は一律）。 */
  value: string;
  /** いまの版元の名前（候補に無いとき表示に使う）。 */
  valueLabel?: string | null;
  onChange: (id: string, name: string | null) => void;
  /** 候補の頭に足す取引先（その作品の刊行物の版元など）。 */
  extra?: Publisher[];
  /** 候補から外す取引先（条件の相手先＝作者）。 */
  excludeId?: number | null;
  emptyLabel?: string;
  ariaLabel?: string;
}) {
  const base = usePublishers();
  const current = value ? { id: Number(value), name: valueLabel ?? `#${value}` } : null;
  const options = publisherOptions(base, extra, current).filter((p) => p.id !== excludeId);
  const [other, setOther] = useState(false);
  return (
    <span className="stack" style={{ gap: 4 }}>
      <select value={other ? "other" : value} aria-label={ariaLabel}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "other") { setOther(true); return; }
                setOther(false);
                onChange(v, v ? options.find((p) => String(p.id) === v)?.name ?? null : null);
              }}>
        <option value="">{emptyLabel}</option>
        {options.map((p) => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
        <option value="other">ほかの取引先を探す…</option>
      </select>
      {other && (
        <SearchSelect value="" search={searchParties} placeholder="取引先を探す（名前の一部）"
                      onChange={(v, o) => { if (v) { setOther(false); onChange(v, o?.label ?? null); } }} />
      )}
    </span>
  );
}
