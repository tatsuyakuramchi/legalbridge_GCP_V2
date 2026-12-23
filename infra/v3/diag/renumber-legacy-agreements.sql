-- =====================================================================
-- 古い形の契約番号（ARC- で始まらないもの。LIC-LO-…・ATT-…・CT-…）を、ARC-ILT-年-連番 に付け直す
--
--   すること
--     ・対象：基本契約・単体契約・個別契約で、番号が ARC- で始まらないもの（q= で絞れる）
--     ・新しい番号：prefix-年-連番（4 桁）。年は前の番号の中の年（無ければ締結日・発効日・登録日の年）。
--       連番は、その年の prefix の最大（契約・文書・旧番号・採番表のうち最大。予備系の 9000 番台は数えない）の続き。
--     ・前の番号は former_nos（旧番号）へ移す（検索・GAS 台帳の取り込みに当たる）。採番表も進める（次の採番とぶつからない）。
--     ・その下の「前の番号-Snn／-Tnn」は、頭を新しい番号に替える。
--   しないこと：文書（documents）の番号と、発行済みの紙（PDF）の中の番号。条件・期間・支払。
--     同じ番号を持つ文書があれば一覧に出す（文書は前の番号のまま。検索では契約の新しい番号からも当たる）。
--   先に 288_agreement_former_nos.sql を流しておく。
--
--   ★ 使い方（既定はお試しで、何も書き込まない）
--     お試し： docker compose run --rm ops sql /v3/diag/renumber-legacy-agreements.sql
--     書き込む：docker compose run --rm ops sql /v3/diag/renumber-legacy-agreements.sql write=1
--     絞る：q=LIC-LO（番号・件名・取引先名の一部）　頭を替える：prefix=ARC-ILT（既定）
--   何度流しても同じ（付け直したものは ARC- で始まるので、2 回目以降は 0 件）。
--   ★ 本番と予備系（ローカル）の両方がある場合：連番は流した DB の中で決まる。両方で同じ番号にするには、
--     片方で流して出た番号を、もう片方では diag/renumber-agreement.sql（old= new=）で 1 件ずつ入れる。
-- =====================================================================
\set ON_ERROR_STOP on
\pset pager off
\if :{?write}
\else
\set write 0
\endif
\if :{?q}
\else
\set q ''
\endif
\if :{?prefix}
\else
\set prefix 'ARC-ILT'
\endif
SET search_path = v3, public;
SELECT set_config('fix.q', :'q', false) AS 絞り込み, set_config('fix.prefix', :'prefix', false) AS 頭;

BEGIN;
DO $fix$
DECLARE
  v_q      text := btrim(current_setting('fix.q'));
  v_prefix text := btrim(current_setting('fix.prefix'));
  v_short  text;
BEGIN
  IF v_prefix !~ '^ARC-[A-Z]{2,5}$' THEN RAISE EXCEPTION 'prefix は ARC-ILT のような形にしてください（%）', v_prefix; END IF;
  v_short := substr(v_prefix, 5);

  CREATE TEMP TABLE renumbered ON COMMIT DROP AS
  WITH target AS (
    SELECT a.id, a.agreement_no AS old_no, a.kind, a.domain, a.title, p.name AS party, to_jsonb(a)->>'source_system' AS source,
           COALESCE(NULLIF(substring(a.agreement_no from '(20[0-9]{2})'), '')::int,
                    extract(year FROM COALESCE(a.executed_on, a.effective_on, a.created_at::date))::int) AS yr
      FROM agreements a JOIN parties p ON p.id = a.counterparty_id
     WHERE a.kind IN ('master', 'standalone', 'supplement') AND a.agreement_no IS NOT NULL AND a.agreement_no !~ '^ARC-'
       AND (v_q = '' OR a.agreement_no ILIKE '%' || v_q || '%' OR a.title ILIKE '%' || v_q || '%' OR p.name ILIKE '%' || v_q || '%')
  ), used AS (
    -- その年に使われている最大の連番（契約・旧番号・文書・採番表。9000 番台＝予備系の帯は数えない）。
    SELECT y.yr, GREATEST(
             COALESCE((SELECT max(substring(x.no from '[0-9]+$')::int) FROM (
                         SELECT agreement_no AS no FROM agreements
                         UNION ALL SELECT unnest(former_nos) FROM agreements
                         UNION ALL SELECT document_no FROM documents) x
                        WHERE x.no ~ ('^' || v_prefix || '-' || y.yr || '-[0-9]{4}$') AND substring(x.no from '[0-9]+$')::int < 9000), 0),
             COALESCE((SELECT max(s.current_value) FROM document_sequences s
                        WHERE s.prefix IN (v_prefix, v_short) AND s.year = y.yr AND s.current_value < 9000), 0)) AS top
      FROM (SELECT DISTINCT yr FROM target) y
  )
  SELECT t.id, t.old_no, t.kind, t.domain, t.title, t.party, t.source, t.yr,
         v_prefix || '-' || t.yr || '-' || lpad((u.top + row_number() OVER (PARTITION BY t.yr ORDER BY t.old_no, t.id))::text, 4, '0') AS new_no
    FROM target t JOIN used u ON u.yr = t.yr;

  -- 下の -Snn／-Tnn は、頭だけ替える。
  INSERT INTO renumbered (id, old_no, kind, domain, title, party, source, yr, new_no)
  SELECT k.id, k.agreement_no, k.kind, k.domain, k.title, r.party, to_jsonb(k)->>'source_system', r.yr,
         r.new_no || substr(k.agreement_no, length(r.old_no) + 1)
    FROM agreements k JOIN renumbered r ON k.parent_id = r.id
   WHERE left(k.agreement_no, length(r.old_no) + 1) = r.old_no || '-' AND substr(k.agreement_no, length(r.old_no) + 2) ~ '^[ST][0-9]+$'
     AND NOT EXISTS (SELECT 1 FROM renumbered x WHERE x.id = k.id);

  IF EXISTS (SELECT 1 FROM renumbered r JOIN agreements a ON a.agreement_no = r.new_no) THEN
    RAISE EXCEPTION '新しい番号が、もう使われています。もう一度流してください';
  END IF;

  UPDATE agreements a
     SET agreement_no = r.new_no,
         former_nos = CASE WHEN r.old_no = ANY(a.former_nos) THEN a.former_nos ELSE a.former_nos || r.old_no END,
         updated_at = now()
    FROM renumbered r WHERE a.id = r.id;

  -- 採番表を進める（アプリの次の採番が、いま振った番号を踏まないように）。
  UPDATE document_sequences s SET current_value = m.top
    FROM (SELECT yr, max(substring(new_no from '^' || v_prefix || '-[0-9]{4}-([0-9]{4})$')::int) AS top FROM renumbered GROUP BY yr) m
   WHERE s.prefix IN (v_prefix, v_short) AND s.year = m.yr AND s.current_value < m.top;
  INSERT INTO document_sequences (prefix, year, current_value)
  SELECT v_prefix, m.yr, m.top
    FROM (SELECT yr, max(substring(new_no from '^' || v_prefix || '-[0-9]{4}-([0-9]{4})$')::int) AS top FROM renumbered GROUP BY yr) m
   WHERE m.top IS NOT NULL
  ON CONFLICT (prefix, year) DO NOTHING;

  INSERT INTO audit_events (actor, action, target_type, target_id, detail)
  SELECT 'sql:renumber-legacy-agreements', 'agreement.renumber', 'agreement', r.id,
         jsonb_build_object('mode', 'sql_fix', 'from', r.old_no, 'to', r.new_no, 'reason', '古い形の番号を、いまの形に付け直す')
    FROM renumbered r;
END
$fix$;

\echo '--- 付け直す契約'
SELECT r.id, r.old_no AS 前の番号, r.new_no AS 新しい番号, r.kind AS 種類, COALESCE(r.domain, '（未設定）') AS 事業,
       COALESCE(r.source, '') AS 取り込み元, left(r.title, 30) AS 件名, r.party AS 取引先
  FROM renumbered r ORDER BY r.new_no;

\echo '--- 同じ番号を持つ文書（文書の番号は替えない。前の番号のまま残る）'
SELECT d.id, d.document_no AS 文書の番号, d.status AS 状態, r.new_no AS 契約の新しい番号
  FROM renumbered r JOIN documents d ON d.document_no = r.old_no ORDER BY d.id;

\if :write
COMMIT;
\echo '書き込みました。'
\else
ROLLBACK;
\echo 'お試しです。何も書き込んでいません。書き込むには write=1 を足してください。'
\endif
