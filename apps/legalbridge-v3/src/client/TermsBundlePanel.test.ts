import { test } from "node:test";
import assert from "node:assert/strict";
import { bundleConfirmText, bundleSelectable, bundleSelection, type BundleRow } from "./TermsBundlePanel.js";

const doc = (id: number, templateKey: string, status: "issued" | "draft" = "issued") => ({ id, documentNo: status === "draft" ? null : `D-${id}`, status, templateKey });
const row = (id: number, over: Partial<BundleRow> = {}): BundleRow => ({
  id, conditionNo: `CL-${id}`, workId: id, workTitle: `作品${id}`, usageType: "pub_print", role: "own", sharePpm: null,
  counterpartyName: "代表", terms: [], ...over });

test("条件を選んでまとめる：選んだ条件の文書だけが退く。一部だけ選んだ文書と、選ばなかった条件の文書は残る", () => {
  const rows = [
    row(1, { terms: [doc(10, "pub_license_terms_v3"), doc(13, "pub_license_terms_v3", "draft")] }),
    row(2, { workId: 1, usageType: "pub_digital", terms: [doc(10, "pub_license_terms_v3")] }),
    row(3, { role: "share", sharePpm: 400000, terms: [doc(11, "pub_coauthor_license")] }),
    row(4, { role: "share", sharePpm: 500000, terms: [doc(12, "pub_license_terms_v3")] })
  ];
  // 共著用の契約書（条件 3）を残して、ほかを 1 通に。
  const s = bundleSelection(rows, new Set([1, 2, 4]), "pub_license_terms_v3");
  assert.deepEqual([s.conditionIds, s.works, s.shared], [[1, 2, 4], 2, 1]);
  assert.deepEqual([s.retire, s.keep, s.drafts], [["D-10", "D-12"], [], [13]]);
  // 文書の一部の条件だけ選ぶと、その文書は残る。
  assert.deepEqual(bundleSelection(rows, new Set([2, 4]), "pub_license_terms_v3").keep, ["D-10"]);
  // 共著用の契約書へは、取り分のある条件だけ。
  assert.equal(bundleSelectable(rows[0]!, "pub_coauthor_license"), false);
  assert.deepEqual(bundleSelection(rows, new Set([1, 3, 4]), "pub_coauthor_license").conditionIds, [3, 4]);
  const text = bundleConfirmText("条件書", s);
  assert.match(text, /選んだ条件明細 3 本（2 作品。うち共著の取り分 1 本）/);
  assert.match(text, /退く文書：D-10、D-12/);
  assert.match(text, /捨てる下書き：#13/);
  assert.match(text, /選ばなかった条件の文書は、そのまま残ります/);
});
