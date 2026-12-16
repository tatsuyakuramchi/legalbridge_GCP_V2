import { useEffect, useRef, type MutableRefObject, type ReactNode } from "react";

/**
 * 文書の画面をその場（ポップアップ）で開く枠。
 *
 * ほかの画面の文書番号を押すと文書の画面へ移っていたので、作品・台帳・一覧の「続き」に戻れなかった
 * （共著者の契約書を続けて決定する・続けて送るたびに、元の画面を開き直して探し直す）。
 * 元の画面は下に開いたままにして、文書の画面（直す・決定・送る）をこの枠の中に出す。閉じれば元の場所。
 *
 * 外側を押しても閉じない（入力の途中で消えないように）。Esc と「閉じる」は、保存していない変更があれば確かめる。
 */
export interface DocPopupHandle {
  /** 閉じる（確かめたあと）。 */
  close: () => void;
  /** 閉じてよいか。文書の画面が「保存していない変更」を見て入れる。 */
  guard: MutableRefObject<() => boolean>;
}

/** ポップアップを閉じたとき（中で決定・送付・無効化したかもしれない）。下の一覧が読み直す合図。 */
export const DOC_POPUP_CLOSED = "lb:doc-popup-closed";
export function useDocPopupClosed(reload: () => void): void {
  const fn = useRef(reload);
  fn.current = reload;
  useEffect(() => {
    const on = () => fn.current();
    window.addEventListener(DOC_POPUP_CLOSED, on);
    return () => window.removeEventListener(DOC_POPUP_CLOSED, on);
  }, []);
}

export function DocPopup({ handle, children }: { handle: DocPopupHandle; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => { if (d?.open) d.close(); };
  }, []);
  const tryClose = () => { if (handle.guard.current()) handle.close(); };
  return (
    <dialog ref={ref} className="lb-modal doc-popup" aria-label="文書"
            onCancel={(e) => {
              // 中で開いた小さな窓（送る前の確認など）の Esc はその窓のもの。
              if (e.target !== ref.current) return;
              e.preventDefault(); tryClose();
            }}>
      <div className="lb-modal-hd">
        <b>文書</b>
        <span className="faint">元の画面は下に開いたままです。閉じると続きに戻ります</span>
        <button className="btn btn-sm primary" onClick={tryClose}>← 閉じて元の画面へ</button>
      </div>
      <div className="lb-modal-bd doc-popup-bd">{children}</div>
    </dialog>
  );
}
