-- =====================================================================
-- 225 業務委託約款（スポット契約用）第2版を部品 terms_spot_2026_r2 として登録する
--
--   本文：infra/v3/templates/terms_spot_2026_r2.html（第1版からの変更点と理由は docs/terms-spot-2026-r2.md）。
--   第1版（terms_spot_2026）は書き換えない。部品は描画のときの現行版が差し込まれるので、
--   同じキーの新しい版にすると、r6 までの発注書と、決定済みの発注書を描き直したときにも第2版が付いてしまう
--   （第2版は「署名で成立」「着手による承諾なし」を前提にしていて、r6 の本文と合わない）。
--   そこでキーを分け、発注書 r7（223）だけが {{> terms_spot_2026_r2}} を差し込む。
--
--   順番：この 225 → 223（発注書 r7）。223 は部品が無ければ止まる。
--
--   何度流しても同じ（本文が同じなら何もしない）。
--   実行: psql -v ON_ERROR_STOP=1 -f infra/v3/225_terms_spot_2026_r2.sql
--         docker compose run --rm ops sql /v3/225_terms_spot_2026_r2.sql
--   戻すとき: UPDATE v3.document_templates SET current_version_id = <前の版id>
--            WHERE template_key = 'terms_spot_2026_r2';（前の版id は NOTICE に出る）
--   （このファイルは infra/v3/tools/make-terms-sql.mjs が組み立てる）
-- =====================================================================

BEGIN;

DO $do$
DECLARE
  terms_html constant text := $terms${{!-- 業務委託基本契約約款（スポット契約用・2026年改正法対応版 第2版・全15条）。
     基本契約なしのとき、発注書の末尾に差し込む部品（template_key = terms_spot_2026_r2。第1版 terms_spot_2026 とはキーを分ける。登録は infra/v3/225）。
     第1版（全18条）からの変更点と理由は docs/terms-spot-2026-r2.md。 --}}
<section class="lb-standard-terms"
  style="break-before:page; page-break-before:always; font-size:8.8pt; line-height:1.5; color:#111;">
  <div style="text-align:center; margin:0 0 5mm;">
    <div style="font-size:13pt; font-weight:700; letter-spacing:.04em;">業務委託基本契約約款</div>
    <div style="margin-top:1mm; font-size:8.5pt; color:#444;">（スポット契約用・2026年改正法対応版 第2版）　発注書番号 {{#if DOCUMENT_NUMBER}}{{DOCUMENT_NUMBER}}{{else}}{{ORDER_NO}}{{/if}}</div>
  </div>
  <p style="margin:0 0 1.2mm;">本約款は、株式会社アークライト（以下「発注者」）が発注書を交付して業務を委託し、受注者がこれを受託する取引（以下「本契約」）に適用する。発注書、仕様書その他発注者が書面（電磁的方法を含む。以下同じ。）で明示したもの（以下「発注書等」）と本約款が異なるときは、発注書等による。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第1条（契約の成立と明示）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 本契約は、受注者が発注書に署名（電子契約サービスによる署名を含む。）した時に成立する。発注者が署名の前に発注を撤回するとき、および署名の前に発注者の求めにより受注者が業務を行ったときは、発注者は、受注者がそれまでに要した費用を負担する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 発注書等に内容を定められない事項があるときは、発注者は、その理由と定める予定日を発注書等に記載し、定まった後直ちに補充の書面で明示する。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第2条（契約形態と業務の遂行）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 業務の契約形態（請負または準委任）は、発注書等に業務ごとに定める。定めがないときは、成果物の納品を目的とする業務は請負、それ以外の業務は準委任とする。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 請負の業務では、受注者は成果物を完成させて納品し、報酬は成果物の受領に対して支払う。準委任の業務では、受注者は善良な管理者の注意をもって業務を行い、成果物の完成の義務を負わず、報酬は業務の提供（発注書等で成果に対して支払うと定めたときは、その成果の受領）に対して支払う。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">3. 受注者は、独立した事業者として発注書等に従って業務を行い、発注者の指揮命令を受けない。業務の内容についての発注者の指示（仕様の確定、修正の求め等）は、発注書等に記載の発注者の担当者が行い、担当者以外の者（発注者が業務を委託した第三者を含む。）の指示は、担当者が了承したものに限り発注者の指示とする。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第3条（修正と変更）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 報酬には、確定した仕様の範囲で行う軽微な修正を含む。受注者の責めに帰すべき事由による修正は、受注者の負担とする。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 発注者の都合による仕様の変更、提出物の作り直し、発注書等にない品目・案の追加（以下「変更等」）は、前項の修正に含まない。発注者は、変更等を求めるときはその旨を明らかにし、費用の額と納期の変更を受注者と協議して定め、書面で明示する。協議が調う前に受注者が行った作業の費用も、発注者が負担する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">3. 受注者は、報酬および変更等について協議を求めることができ、発注者はこれに応じる。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第4条（納品、受領および検査）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 受注者は、発注書等に定める期日、場所および方法で成果物を納品し、または役務を提供する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 発注者は、納品された日に成果物を受領する。ただし、発注書等で内容の確認のための提出と定めたものは、発注者の担当者が確認を終えて通知した日に受領し、通知がなくても納期に発注者の管理下にあるものは、納期に受領したものとする。役務は、提供を終えた日に受領する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">3. 発注者は、受領後、発注書等に定める期間（定めがなければ10営業日）内に検査し、結果を通知する。期間内に通知しないときは、検査に合格したものとみなす。成果物の所有権と危険は、検査の合格時に発注者に移る。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第5条（契約不適合）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 請負の業務の成果物が本契約の内容に適合しないとき（以下「不適合」）は、発注者は、相当の期間を定めて、受注者の費用で修補、代替物の引渡しまたは不足分の引渡し（以下「追完」）を請求できる。受注者は、発注者に不相当な負担を課さないときは、請求と異なる方法で追完できる。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 期間内に追完がないとき、追完が不能なとき、または受注者が追完を拒んだときは、発注者は、不適合の程度に応じた報酬の減額もしくは損害賠償を請求し、または本契約を解除できる（不適合が軽微なときの解除を除く。）。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">3. 発注者の指示または指定素材による不適合は、受注者が不適当であることを知りながら告げなかったときを除き、受注者は責任を負わない。この場合の修正は、第3条第2項の変更等とする。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">4. 前各項は、発注者が検査の合格後6か月以内に不適合を通知した場合に限る（受注者が不適合を知り、または重大な過失により知らなかったときを除く。）。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">5. 準委任の業務で受注者が第2条第2項の注意を怠ったときは、発注者は損害賠償を請求できる。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第6条（報酬の支払）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 発注者は、発注書等に定める報酬（消費税等を除く。）を、受領日から60日以内で発注書等に定める支払期日に、受注者の指定する口座へ振り込んで支払う。振込手数料は発注者の負担とする。手形その他、支払期日に代金の全額を現金で得ることが困難な方法では支払わない。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 発注者は、法令に従い源泉徴収税額を控除できる。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">3. 発注者が支払を遅延したときは、受領日から60日を経過した日から支払の日まで、年14.6％の遅延利息を支払う。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第7条（知的財産権）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 成果物の著作権（著作権法第27条および第28条の権利を含む。）その他の知的財産権は、発注書等に利用許諾型と定めたときを除き、報酬の支払と同時に受注者から発注者に移転し、その対価は報酬に含む。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 利用許諾型のときは、権利は受注者に留保し、受注者は発注書等に定める範囲で発注者に利用を許諾する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">3. 受注者は、従前から有する権利または第三者の権利を成果物に含めるときは事前に発注者に通知し、その扱いを協議する。成果物を実績として公開するときは、事前に発注者の承諾を得て、発注者が指定する日以降に行う。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">4. 発注者は、成果物の著作者の著作者人格権を尊重し、著作者の意思と成果物の趣旨に配慮する。発注者は、発注書等の定めまたは受注者の希望に従い著作者の氏名（筆名を含む。）を表示し、著作者の名誉または声望を害する方法で成果物を利用しない。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">5. 誤字脱字の訂正、表記の統一、サイズ・レイアウト・色調の調整、トリミングその他成果物の利用に通常必要な範囲の修正は、成果物の趣旨を損なわない範囲で行うことができる。これを超えて成果物の内容を実質的に変更するときは、発注者は受注者の事前の承諾を得る。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">6. 受注者以外に成果物の著作者（受注者の従業者、再委託先その他実際に創作した者）があるときは、受注者は、発注者が前2項に従って行う利用および修正に対する当該著作者の同意を得る。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第8条（権利の保証）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 受注者は、成果物が第三者の権利を侵害しないこと、および第三者の素材（画像、フォント、音源、生成AIの出力等）を含むときは発注書等に定める利用に必要な権利処理を済ませたことを保証する。これに反して紛争が生じたときは、受注者が自己の費用と責任で解決し、発注者の損害（合理的な弁護士費用を含む。）を賠償する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 発注者が提供または指定した素材（以下「指定素材」）は、発注者が必要な権利を有することを保証し、受注者は業務に必要な範囲で無償で使用できる。指定素材に起因する紛争は、発注者が自己の費用と責任で解決する。ただし、受注者が指示を超えて改変または使用したことによるものを除く。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第9条（生成AI）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 受注者は、成果物に生成AIの出力を含めるときは、発注書等に定めがある場合を除き、事前に発注者の承諾を得て、納品の際に用いたサービスと該当する箇所を通知する。承諾なく含めた成果物は、本契約の内容に適合しないものとする。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 受注者は、発注者の秘密情報、個人情報および指定素材を生成AIに入力しない。ただし、入力した情報が学習等に利用されない設定または契約のもとで、発注者の承諾を得たときを除く。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">3. 発注者は、受注者と別に合意して対価を定めた場合に限り、成果物を生成AIの学習に用い、または受注者の作風を模倣させる目的で生成AIに入力する。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第10条（秘密保持と個人情報）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 当事者は、本契約に関して知った相手方の秘密情報を、相手方の事前の書面による承諾なく第三者に開示せず、本契約の目的以外に使用しない。ただし、公知の情報、自己の責めによらず公知となった情報、および正当な権限を有する第三者から秘密保持義務を負わずに得た情報を除く。本項は本契約の終了後5年間効力を有する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 受注者は、個人情報を業務に必要な範囲でのみ扱い、法令に従い安全に管理し、漏えい等が生じたときは直ちに発注者に報告し、本契約の終了後は発注者の指示に従い返却または消去する。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第11条（再委託と譲渡）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 受注者は、発注者の事前の承諾なく、業務の全部または主要な部分を再委託しない。承諾を得たときも、再委託先に本契約と同等の義務を負わせ、その行為について責任を負う。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 当事者は、相手方の事前の書面による承諾なく、本契約上の地位または権利義務を譲渡し、または担保に供しない。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第12条（法令の遵守と受注者への配慮）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 発注者は、本契約が製造委託等に係る中小受託事業者に対する代金の支払の遅延等の防止に関する法律または特定受託事業者に係る取引の適正化等に関する法律の対象となるときは、これらの法律が定める義務を守り、禁止される行為をしない。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 発注者は、受注者が業務に関してハラスメントを受けないよう相談に応じる体制を整え、受注者から育児または介護との両立についての申出があったときは必要な配慮をする。相談窓口：ＫＡＤＯＫＡＷＡグループホットライン（https://koueki-tsuhou.com/sLMfZe8Pka9s/、kadokawa_group_hotline@dmsig.jp.nec.com、0120-996-206 平日8:30〜19:00・土曜8:30〜17:00）</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第13条（反社会的勢力の排除）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 当事者は、自ら（役員、実質的支配者および従業員を含む。）が暴力団、暴力団員その他の反社会的勢力に該当せず、これと関係を持たないこと、ならびに相手方に暴力的な要求、不当な要求、信用の毀損または業務の妨害をしないことを表明し、保証する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 相手方が前項に反したときは、催告なく本契約を解除でき、解除により相手方に生じた損害を賠償しない。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第14条（解除、中途解約および損害賠償）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 当事者は、相手方が本契約に違反し、相当の期間を定めて催告しても是正しないときは、本契約を解除できる。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 発注者は、書面で通知して本契約を中途で解約できる。この場合、発注者は、履行された部分の報酬と、受注者が解約までに要した費用を支払う。本契約が継続的業務委託として特定受託事業者に係る取引の適正化等に関する法律の対象となるときは、同法の定めに従い30日前までに予告し、求めがあれば理由を開示する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">3. 本契約に関する損害賠償は、故意または重大な過失による場合を除き、本契約の報酬額を上限とする。</p>

  <h3 style="font-size:9.4pt; margin:3.2mm 0 1mm; break-after:avoid;">第15条（雑則）</h3>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">1. 通知は、発注書等に記載の連絡先に、書面または電子メールで行う。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">2. 第5条、第7条から第10条まで、前条第3項および本条は、本契約の終了後も効力を有する。</p>
  <p style="margin:0 0 1mm; padding-left:1.2em; text-indent:-1.2em;">3. 本契約は日本法に準拠し、本契約に関する紛争は東京地方裁判所を第一審の専属的合意管轄裁判所とする。本約款に定めのない事項は、当事者が誠実に協議して定める。</p>
</section>
$terms$;
  partial_id bigint;
  partial_cur text;
  partial_from bigint;
  next_no int;
  new_id bigint;
BEGIN
  SELECT t.id, t.current_version_id, v.html_source INTO partial_id, partial_from, partial_cur
    FROM v3.document_templates t
    LEFT JOIN v3.document_template_versions v ON v.id = t.current_version_id
   WHERE t.template_key = 'terms_spot_2026_r2';
  IF partial_id IS NULL THEN
    INSERT INTO v3.document_templates (template_key, label, category, is_active)
    VALUES ('terms_spot_2026_r2', '業務委託約款（スポット契約用・第2版）', 'partial', true)
    RETURNING id INTO partial_id;
  END IF;
  IF partial_cur IS DISTINCT FROM terms_html THEN
    SELECT COALESCE(max(version_no), 0) + 1 INTO next_no
      FROM v3.document_template_versions WHERE template_id = partial_id;
    INSERT INTO v3.document_template_versions (template_id, version_no, html_source, variables, comment, created_by)
    VALUES (partial_id, next_no, terms_html, '[]'::jsonb, '225: 約款第2版（取適法・フリーランス法対応、署名で成立、全15条）', 'sql:225')
    RETURNING id INTO new_id;
    UPDATE v3.document_templates SET current_version_id = new_id, category = 'partial', is_active = true
     WHERE id = partial_id;
    RAISE NOTICE '225: 約款 terms_spot_2026_r2 前の版 id=% → 新しい版 id=%（版 %）', partial_from, new_id, next_no;
  ELSE
    RAISE NOTICE '225: 約款 terms_spot_2026_r2 は登録済み（本文も同じ）。何もしません';
  END IF;
END
$do$;

COMMIT;

-- 確かめ
SELECT t.template_key AS 部品, t.category AS 区分, v.version_no AS 版, length(v.html_source) AS 文字数,
       (strpos(v.html_source, '第15条') > 0) AS 全15条,
       (strpos(v.html_source, '生成AI') > 0) AS 生成AI条項
  FROM v3.document_templates t
  JOIN v3.document_template_versions v ON v.id = t.current_version_id
 WHERE t.template_key IN ('terms_spot_2026', 'terms_spot_2026_r2')
 ORDER BY 1;
