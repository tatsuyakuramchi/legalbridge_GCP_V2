-- =====================================================================
-- 古い形だった 5 本の契約番号を、決め直す（2026-12-23。renumber-legacy-agreements.sql の付け直しのやり直し）
--
--   前回は 5 本とも ARC-ILT-2026-1011〜1015 になった（連番が飛び、個別条件書でないものも ILT になった）。
--   すること
--     ・個別条件書・利用許諾の 3 本（LIC-LO-2026-0001-W-2026-0001／-0002、LIC-LO-2026-0004-ILT-0001）
--         → ARC-ILT-2026-0048 から、空いている番号を順に（契約・文書・旧番号のどれにも無い番号）
--     ・業務委託契約書（CT-2026-00010）        → isa（既定 ARC-ISA）-2026-次の連番
--     ・出版と利用許諾の基本契約書（ATT-2026-00069）→ att（既定 ARC-PUB）-2026-次の連番
--     ・旧番号は、もとの番号（LIC-LO-…・CT-…・ATT-…）だけを残す。途中の ARC-ILT-2026-101x は紙に出ていないので残さない。
--     ・採番表は、振った番号より小さいときだけ進める。
--   しないこと：文書（documents）の番号、発行済みの紙の中の番号、条件・期間・支払。
--   契約は、もとの番号（いまの番号か旧番号）で探す。前回の付け直しをしていない DB でも同じ結果になる。
--
--   ★ 使い方（既定はお試しで、何も書き込まない）
--     お試し： docker compose run --rm ops sql /v3/diag/renumber-legacy-agreements-2.sql
--     書き込む：docker compose run --rm ops sql /v3/diag/renumber-legacy-agreements-2.sql write=1
--     頭を替える：att=ARC-LIC（基本契約をライセンスの頭に）　isa=ARC-SVC など　ilt_from=48
--   何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================
\set ON_ERROR_STOP on
\pset pager off
\if :{?write}
\else
\set write 0
\endif
\if :{?att}
\else
\set att 'ARC-PUB'
\endif
\if :{?isa}
\else
\set isa 'ARC-ISA'
\endif
\if :{?ilt_from}
\else
\set ilt_from 48
\endif
SET search_path = v3, public;
SELECT set_config('fix.att', :'att', false) AS 基本契約の頭, set_config('fix.isa', :'isa', false) AS 業務委託の頭,
       set_config('fix.ilt_from', :'ilt_from', false) AS 条件書の連番の始め;

BEGIN;
CREATE TEMP TABLE renumbered (id bigint, origin text, was text, new_no text, title text) ON COMMIT DROP;

DO $fix$
DECLARE
  t       record;
  v_id    bigint;
  v_cur   text;
  v_title text;
  v_n     int;
  v_new   text;
  v_short text;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      (1, 'LIC-LO-2026-0001-W-2026-0001', 'ARC-ILT', current_setting('fix.ilt_from')::int),
      (2, 'LIC-LO-2026-0001-W-2026-0002', 'ARC-ILT', current_setting('fix.ilt_from')::int),
      (3, 'LIC-LO-2026-0004-ILT-0001',    'ARC-ILT', current_setting('fix.ilt_from')::int),
      (4, 'CT-2026-00010',                btrim(current_setting('fix.isa')), NULL::int),
      (5, 'ATT-2026-00069',               btrim(current_setting('fix.att')), NULL::int)
    ) AS x(ord, origin, prefix, start_at) ORDER BY ord
  LOOP
    IF t.prefix !~ '^ARC-[A-Z]{2,5}$' THEN RAISE EXCEPTION '頭は ARC-ILT のような形にしてください（%）', t.prefix; END IF;
    SELECT a.id, a.agreement_no, a.title INTO v_id, v_cur, v_title
      FROM agreements a WHERE a.agreement_no = t.origin OR t.origin = ANY(a.former_nos) ORDER BY (a.agreement_no = t.origin) DESC LIMIT 1;
    IF v_id IS NULL THEN CONTINUE; END IF;
    -- もう決め直してある（もとの番号でも、前回の 101x でもない）なら触らない。
    IF v_cur <> t.origin AND v_cur !~ '^ARC-ILT-2026-10[0-9]{2}$' THEN CONTINUE; END IF;

    v_short := substr(t.prefix, 5);
    v_n := COALESCE(t.start_at, 1 + GREATEST(
      COALESCE((SELECT max(substring(x.no from '[0-9]+$')::int) FROM (
                  SELECT agreement_no AS no FROM agreements UNION ALL SELECT unnest(former_nos) FROM agreements
                  UNION ALL SELECT document_no FROM documents) x
                 WHERE x.no ~ ('^' || t.prefix || '-2026-[0-9]{4}$') AND substring(x.no from '[0-9]+$')::int < 9000), 0),
      COALESCE((SELECT max(s.current_value) FROM document_sequences s
                 WHERE s.prefix IN (t.prefix, v_short) AND s.year = 2026 AND s.current_value < 9000), 0)));
    LOOP
      v_new := t.prefix || '-2026-' || lpad(v_n::text, 4, '0');
      EXIT WHEN NOT EXISTS (SELECT 1 FROM agreements a WHERE a.agreement_no = v_new OR v_new = ANY(a.former_nos))
            AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.document_no = v_new);
      v_n := v_n + 1;
    END LOOP;

    UPDATE agreements a
       SET agreement_no = v_new,
           former_nos = (SELECT COALESCE(array_agg(f ORDER BY o), '{}') FROM unnest(a.former_nos) WITH ORDINALITY AS u(f, o)
                          WHERE f <> t.origin AND f !~ '^ARC-ILT-2026-10[0-9]{2}$') || t.origin,
           updated_at = now()
     WHERE a.id = v_id;
    UPDATE document_sequences s SET current_value = v_n
     WHERE s.prefix IN (t.prefix, v_short) AND s.year = 2026 AND s.current_value < v_n;
    INSERT INTO document_sequences (prefix, year, current_value) VALUES (t.prefix, 2026, v_n) ON CONFLICT (prefix, year) DO NOTHING;
    INSERT INTO renumbered VALUES (v_id, t.origin, v_cur, v_new, v_title);
    INSERT INTO audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:renumber-legacy-agreements-2', 'agreement.renumber', 'agreement', v_id,
            jsonb_build_object('mode', 'sql_fix', 'from', v_cur, 'to', v_new, 'origin', t.origin, 'reason', '古い形の番号の付け直しを、決め直す'));
  END LOOP;
END
$fix$;

\echo '--- 決め直す契約'
SELECT r.id, r.origin AS もとの番号, r.was AS いまの番号, r.new_no AS 新しい番号, a.former_nos AS 旧番号, left(r.title, 30) AS 件名
  FROM renumbered r JOIN agreements a ON a.id = r.id ORDER BY r.new_no;

\echo '--- 採番表（2026 年。この頭のもの）'
SELECT prefix AS 頭, current_value AS いまの値 FROM document_sequences
 WHERE year = 2026 AND (prefix LIKE '%ILT%' OR prefix LIKE '%ISA%' OR prefix LIKE '%' || substr(:'att', 5) || '%') ORDER BY 1;

\echo '--- ARC-ILT-2026 で 0048 以降を使っている文書・契約（連番が飛んだ理由を見る）'
SELECT '文書' AS 種類, d.document_no AS 番号, d.status AS 状態 FROM documents d WHERE d.document_no ~ '^ARC-ILT-2026-[0-9]{4}$' AND substring(d.document_no from '[0-9]+$')::int >= 48
UNION ALL
SELECT '契約', a.agreement_no, a.status FROM agreements a WHERE a.agreement_no ~ '^ARC-ILT-2026-[0-9]{4}$' AND substring(a.agreement_no from '[0-9]+$')::int >= 48
 ORDER BY 2 LIMIT 40;

\if :write
COMMIT;
\echo '書き込みました。'
\else
ROLLBACK;
\echo 'お試しです。何も書き込んでいません。書き込むには write=1 を足してください。'
\endif
