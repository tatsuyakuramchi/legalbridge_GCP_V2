import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 横に並んだ 2 つの欄の境目を、ドラッグで動かす（右の欄の幅を変える）。
 *
 * 発注台帳は左に入力、右に「いま発行すると」と紙のプレビューを置く。右が固定の 340px だと紙が読めず、
 * 広げると左の表が狭い。見る人と画面の幅で丁度よい割り方が違うので、境目をつまんで決めてもらう。
 * 決めた幅はこの端末のブラウザに覚える（key ごと）。ダブルクリックで元の幅に戻す。矢印キーでも動く。
 */
export function useResizableWidth(key: string, initial: number, min: number, max: number) {
  const clamp = useCallback((n: number) => Math.round(Math.min(max, Math.max(min, n))), [min, max]);
  const [width, setWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem(`lb.width.${key}`));
      return Number.isFinite(saved) && saved > 0 ? Math.round(Math.min(max, Math.max(min, saved))) : initial;
    } catch { return initial; }
  });
  const save = useCallback((n: number) => {
    try { window.localStorage.setItem(`lb.width.${key}`, String(n)); } catch { /* 覚えられなくても動かせる */ }
  }, [key]);
  const set = useCallback((n: number) => { const v = clamp(n); setWidth(v); save(v); }, [clamp, save]);
  const reset = useCallback(() => {
    setWidth(initial);
    try { window.localStorage.removeItem(`lb.width.${key}`); } catch { /* 同上 */ }
  }, [initial, key]);
  return { width, set, reset, min, max };
}

/** 境目のつまみ。右の欄の左端に置く（左へ引くと右の欄が広がる）。 */
export function ResizeHandle({ width, set, reset, min, max, label = "幅を変える" }: {
  width: number; set: (n: number) => void; reset: () => void; min: number; max: number; label?: string;
}) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => { if (start.current) set(start.current.w + (start.current.x - e.clientX)); };
    const up = () => { start.current = null; setDragging(false); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    // 引いている間は文字を選ばせない（表の文字が青くなる）。
    const prev = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.userSelect = prev;
    };
  }, [dragging, set]);
  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={width} aria-valuemin={min} aria-valuemax={max}
         tabIndex={0} title="ドラッグで幅を変える（ダブルクリックで元の幅。矢印キーでも動く）"
         onPointerDown={(e) => { start.current = { x: e.clientX, w: width }; setDragging(true); e.preventDefault(); }}
         onDoubleClick={reset}
         onKeyDown={(e) => {
           if (e.key === "ArrowLeft") { set(width + 24); e.preventDefault(); }
           if (e.key === "ArrowRight") { set(width - 24); e.preventDefault(); }
         }}
         style={{ cursor: "col-resize", alignSelf: "stretch", width: 10, margin: "0 -3px", display: "flex", justifyContent: "center", touchAction: "none" }}>
      <div style={{ width: 3, borderRadius: 2, background: dragging ? "var(--accent, #1f3a5f)" : "var(--line, #d5d8dc)" }} />
    </div>
  );
}
