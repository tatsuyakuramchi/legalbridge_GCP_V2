-- =====================================================================
-- 契約の記録の名前（agreements.title）を、条件書に出してよい名前に直す（お試しが既定）
--
--   条件書は「両者間の{基本契約の名前}（以下「基本契約」という。）」と、選んだ契約の記録の名前をそのまま刷る
--   （ひな形に名前は書いていない。個別利用許諾条件書V5 の masterAgreement、出版の条件書の agreementTitle）。
--   名前が違っていると紙もそのまま違う。
--
--   (a) V5 の基本契約なのに旧版の名前
--         著作物利用許諾基本契約書V5（license_master_v5）の文書が載っている契約で、名前が「著作物利用許諾基本契約書」で
--         始まらないもの → 「著作物利用許諾基本契約書」。
--         例：ARC-LIC-2026-9007「出版等許諾基本契約書」（個別利用許諾条件書V5 に「両者間の出版等許諾基本契約書」と出ていた）。
--   (b) 移行で入った案件名のままの名前
--         先頭が【…】（【文書作成】【契約審査】など）か、末尾が _20260707 のような日付の名前から、
--         先頭の【…】・末尾の日付を取り、「相手先名｜」「相手先名_」の区切りのうち「契約」を含む最後の部分だけ残す。
--         例：【文書作成】曽我大樹_出版等許諾基本契約書_20260707 → 出版等許諾基本契約書
--             【契約審査】冒険支援株式会社｜出版等許諾基本契約書 → 出版等許諾基本契約書
--         「契約」を含む部分が無い名前は直さない（お試しの一覧の「直さないもの」に出る。画面で直す）。
--   しないこと：締結日は入れない（末尾の日付は案件を作った日のこともある。締結日は締結版の紙を見て画面で入れる）。
--               決定済みの文書（紙はそのまま。直すなら訂正版）。
--   直した契約は契約の履歴（agreement_versions）に版が立ち、監査 agreement.update が残る。
--
--   ★ 使い方（ファイルは書き換えない）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/fix-master-titles.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/fix-master-titles.sql
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/fix-master-titles.sql [write=1]
--     絞るとき：no=契約番号（その契約だけ。例 no=ARC-LIC-2026-9007）、only=a か only=b（片方だけ）。どちらも任意。
--     何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================

\pset pager off
\if :{?no}
\else
  \set no ''
\endif
\if :{?only}
\else
  \set only ''
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.no', :'no', false) AS 契約番号, set_config('fix.only', :'only', false) AS 直す種類,
       set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry    boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_no   text := btrim(current_setting('fix.no'));
  v_only text := lower(btrim(current_setting('fix.only')));
  v5     constant text := '著作物利用許諾基本契約書';
  n      int := 0;
  r      record;
  plan_a text := '';
  plan_b text := '';
  skip   text := '';
BEGIN
  IF v_only NOT IN ('', 'a', 'b') THEN
    RAISE EXCEPTION 'only は a か b です（%）', v_only;
  END IF;
  IF v_no <> '' AND NOT EXISTS (SELECT 1 FROM v3.agreements WHERE agreement_no = v_no) THEN
    RAISE EXCEPTION '契約番号 % が見つかりません', v_no;
  END IF;

  DROP TABLE IF EXISTS pg_temp.fmt;
  CREATE TEMP TABLE fmt ON COMMIT DROP AS
  WITH base AS (
    SELECT a.id, a.agreement_no, a.title, a.status, COALESCE(a.kind, 'master') AS kind, p.name AS party,
           EXISTS (SELECT 1 FROM v3.documents md
                     JOIN v3.document_template_versions mv ON mv.id = md.template_version_id
                     JOIN v3.document_templates mt ON mt.id = mv.template_id
                    WHERE md.agreement_id = a.id AND md.status <> 'void'
                      AND mt.template_key = 'license_master_v5') AS is_v5,
           -- 先頭の【…】と末尾の日付（_20260707・＿20260707・-20260707・空白 20260707）を取った名前。
           btrim(regexp_replace(regexp_replace(a.title, '^\s*(【[^】]*】\s*)+', ''),
                                '[_＿－\s-]*\d{8}\s*$', '')) AS stripped
      FROM v3.agreements a LEFT JOIN v3.parties p ON p.id = a.counterparty_id
     WHERE (v_no = '' OR a.agreement_no = v_no)
  ), cand AS (
    SELECT b.*,
           -- 区切り（｜ | _ ＿）で分けて「契約」を含む最後の部分。
           (SELECT btrim(s.part) FROM regexp_split_to_table(b.stripped, '[｜|_＿]') WITH ORDINALITY AS s(part, ord)
             WHERE s.part LIKE '%契約%' ORDER BY s.ord DESC LIMIT 1) AS cleaned
      FROM base b
  )
  SELECT c.id, c.agreement_no, c.title, c.status, c.kind, c.party,
         CASE WHEN c.is_v5 AND c.kind = 'master' AND btrim(c.title) NOT LIKE v5 || '%' THEN 'a'
              WHEN c.title ~ '^\s*【' OR c.title ~ '[_＿]\d{8}\s*$' THEN 'b' END AS fix,
         CASE WHEN c.is_v5 AND c.kind = 'master' AND btrim(c.title) NOT LIKE v5 || '%' THEN v5
              ELSE NULLIF(c.cleaned, '') END AS new_title
    FROM cand c
   WHERE (c.is_v5 AND c.kind = 'master' AND btrim(c.title) NOT LIKE v5 || '%')
      OR c.title ~ '^\s*【' OR c.title ~ '[_＿]\d{8}\s*$';

  FOR r IN SELECT * FROM fmt WHERE (v_only = '' OR fix = v_only) ORDER BY fix, agreement_no NULLS LAST, id
  LOOP
    IF r.new_title IS NULL OR r.new_title = r.title THEN
      skip := skip || format(E'\n  %s（%s）「%s」', COALESCE(r.agreement_no, '#' || r.id::text), COALESCE(r.party, '相手先なし'), r.title);
      CONTINUE;
    END IF;
    -- 契約の履歴（agreement_versions のトリガー）に、だれが・なぜを残す。
    PERFORM set_config('lb.actor', 'sql:fix-master-titles', true),
            set_config('lb.reason', CASE r.fix WHEN 'a' THEN '著作物利用許諾基本契約書V5 の基本契約の名前を直す'
                                               ELSE '移行で入った案件名のままの契約の名前を直す' END, true);
    UPDATE v3.agreements SET title = r.new_title, updated_at = now() WHERE id = r.id;
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:fix-master-titles', 'agreement.update', 'agreement', r.id,
            jsonb_build_object('fields', jsonb_build_array('title'), 'from', r.title, 'to', r.new_title,
                               'via', 'sql_fix', 'fix', r.fix,
                               'reason', CASE r.fix WHEN 'a' THEN '著作物利用許諾基本契約書V5 の基本契約の名前を直す'
                                                    ELSE '移行で入った案件名のままの契約の名前を直す' END));
    n := n + 1;
    IF r.fix = 'a' THEN
      plan_a := plan_a || format(E'\n■ %s（%s・%s・%s）\n    %s\n  → %s', COALESCE(r.agreement_no, '#' || r.id::text),
                                 COALESCE(r.party, '相手先なし'), r.kind, r.status, r.title, r.new_title);
    ELSE
      plan_b := plan_b || format(E'\n■ %s（%s・%s・%s）\n    %s\n  → %s', COALESCE(r.agreement_no, '#' || r.id::text),
                                 COALESCE(r.party, '相手先なし'), r.kind, r.status, r.title, r.new_title);
    END IF;
  END LOOP;

  plan_a := format('(a) V5 の基本契約の名前を「%s」に：', v5)
            || CASE WHEN plan_a = '' THEN E'\n  （直すものはありません）' ELSE plan_a END;
  plan_b := '(b) 案件名のままの名前を契約の名前だけに：'
            || CASE WHEN plan_b = '' THEN E'\n  （直すものはありません）' ELSE plan_b END;
  IF skip <> '' THEN
    plan_b := plan_b || E'\n\n直さないもの（「契約」を含む部分が無い。画面で名前を直してください）：' || skip;
  END IF;
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = format(E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。直す契約 %s 件\n\n', n)
                                    || plan_a || E'\n\n' || plan_b;
  END IF;
  RAISE NOTICE E'書き込みました。直した契約 % 件\n\n%\n\n%', n, plan_a, plan_b;
END
$fix$;
