import { useCallback, useState } from "react";

/**
 * 画面を離れても覚えておく状態（一覧の検索の言葉・絞り込み・開いていたタブ）。
 *
 * 画面を切り替えると部品が作り直され、useState の中身は消える。別の画面へ飛んで「戻る」と、
 * 検索の言葉も絞り込みも消えた一覧に戻っていた（探し直しになる）。ここに置いた値は、
 * このタブを開いている間は残る（再読み込みで消える。消えても困らないものだけ置く）。
 * key が null のときは覚えない（ふつうの useState と同じ）。
 */
const store = new Map<string, unknown>();

export function useKept<T>(key: string | null, initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() =>
    key !== null && store.has(key) ? (store.get(key) as T) : typeof initial === "function" ? (initial as () => T)() : initial);
  const set = useCallback((next: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const v = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      if (key !== null) store.set(key, v);
      return v;
    });
  }, [key]);
  return [value, set];
}

/** 覚えた値を見る・消す（テスト用）。 */
export const keptValue = (key: string): unknown => store.get(key);
export const clearKept = (): void => store.clear();
