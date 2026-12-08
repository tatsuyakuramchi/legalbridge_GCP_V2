-- =====================================================================
-- 「（相手先未特定）」に入った契約の記録に、件名の人名から相手先を付ける（お試しが既定）
--
--   移行で相手先が見つからなかった契約の記録は、仮の取引先「（相手先未特定）」（parties.party_code = 'UNRESOLVED'）に
--   入っている。件名には旧システムの案件名のまま相手の名前が残っている（例：【納品・検収】大神貴寛｜検収書）。
--   このままだと取引先の画面に出てこない。仮の取引先は名寄せ（統合）に使えず、画面から契約の相手先も変えられない。
--
--   対象：相手先が「（相手先未特定）」で、件名が「【…】名前｜…」か「【…】名前_…」の形の契約の記録。
--   すること：
--     1. 件名の名前（【…】と ｜ または _ の間）が、取引先の名前か別名と、空白を除いて「ちょうど 1 人」一致すれば、
--        契約の相手先をその取引先にする。統合済み・「（相手先未特定）」・仮の取引先は候補にしない。
--        契約の履歴（agreement_versions）に版が立ち、監査 agreement.assign_party が残る。
--     2. その契約に載っている条件で、相手先（と受取人）が「（相手先未特定）」のものも同じ取引先にする。
--   しないこと（一覧の「直さないもの」に理由つきで出る。画面かデータの確認で直す）：
--     - 一致する取引先が 0 人・2 人以上のもの。
--     - 載っている「（相手先未特定）」の条件に実績か支払の割り当てがあるもの（相手先が変わると支払先が変わる）。
--     - 親の契約の相手先が、一致した取引先と違うもの。
--     文書・案件・名前（件名）は変えない。件名は画面で直す。
--
--   ★ 使い方（ファイルは書き換えない）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/assign-unresolved-party.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/assign-unresolved-party.sql
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/assign-unresolved-party.sql [write=1]
--     絞るとき：no=契約番号（その契約だけ。例 no=ARC-INS-2026-0003）。任意。
--     何度流しても同じ（2 回目以降は 0 件）。
-- =====================================================================

\pset pager off
\if :{?no}
\else
  \set no ''
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.no', :'no', false) AS 契約番号, set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry    boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_no   text := btrim(current_setting('fix.no'));
  v_unr  bigint;
  n_agr  int := 0;
  n_cond int := 0;
  r      record;
  v_ids  text;
  plan   text := '';
  skip   text := '';
BEGIN
  SELECT id INTO v_unr FROM v3.parties WHERE party_code = 'UNRESOLVED';
  IF v_unr IS NULL THEN
    RAISE EXCEPTION '「（相手先未特定）」の取引先（party_code = UNRESOLVED）がありません';
  END IF;
  IF v_no <> '' AND NOT EXISTS (SELECT 1 FROM v3.agreements WHERE agreement_no = v_no) THEN
    RAISE EXCEPTION '契約番号 % が見つかりません', v_no;
  END IF;

  DROP TABLE IF EXISTS pg_temp.aup;
  CREATE TEMP TABLE aup ON COMMIT DROP AS
  WITH cand AS (
    SELECT a.id, a.agreement_no, a.title, a.parent_id, COALESCE(a.kind, 'master') AS kind,
           btrim(substring(a.title FROM '^\s*【[^】]*】([^｜_＿]+)[｜_＿]')) AS who,
           regexp_replace(substring(a.title FROM '^\s*【[^】]*】([^｜_＿]+)[｜_＿]'), '[\s　]', '', 'g') AS key
      FROM v3.agreements a
     WHERE a.counterparty_id = v_unr
       AND a.title ~ '^\s*【[^】]*】[^｜_＿]+[｜_＿]'
       AND (v_no = '' OR a.agreement_no = v_no)
  ), hits AS (
    SELECT c.id, p.id AS party_id, p.name AS party
      FROM cand c JOIN v3.parties p
        ON p.id <> v_unr AND p.party_code IS DISTINCT FROM 'UNRESOLVED'
       AND p.status IS DISTINCT FROM 'merged' AND p.merged_into_id IS NULL
       AND (regexp_replace(p.name, '[\s　]', '', 'g') = c.key
            OR EXISTS (SELECT 1 FROM unnest(COALESCE(p.aliases, '{}'::text[])) al
                        WHERE regexp_replace(al, '[\s　]', '', 'g') = c.key))
     WHERE c.key <> ''
  )
  SELECT c.*,
         (SELECT count(DISTINCT h.party_id) FROM hits h WHERE h.id = c.id) AS n_hit,
         (SELECT min(h.party_id) FROM hits h WHERE h.id = c.id) AS party_id,
         (SELECT string_agg(DISTINCT h.party, '・') FROM hits h WHERE h.id = c.id) AS party,
         (SELECT pa.counterparty_id FROM v3.agreements pa WHERE pa.id = c.parent_id) AS parent_party,
         -- 載っている「（相手先未特定）」の条件の、実績・支払の割り当ての数
         (SELECT count(*) FROM v3.condition_events e JOIN v3.conditions x ON x.id = e.condition_id
           WHERE x.agreement_id = c.id AND x.counterparty_id = v_unr AND e.status <> 'void') AS n_events,
         (SELECT count(*) FROM v3.payment_allocations pa JOIN v3.conditions x ON x.id = pa.condition_id
           WHERE x.agreement_id = c.id AND x.counterparty_id = v_unr) AS n_alloc
    FROM cand c;

  FOR r IN SELECT * FROM aup ORDER BY agreement_no NULLS LAST, id
  LOOP
    IF r.n_hit <> 1 THEN
      skip := skip || format(E'\n  %s「%s」：「%s」に一致する取引先が%s', COALESCE(r.agreement_no, '#' || r.id::text), r.title, r.who,
                             CASE WHEN r.n_hit = 0 THEN 'いません' ELSE format('%s人います（%s）', r.n_hit, r.party) END);
      CONTINUE;
    END IF;
    IF r.n_events > 0 OR r.n_alloc > 0 THEN
      skip := skip || format(E'\n  %s「%s」：未特定の条件に実績 %s 件・支払の割り当て %s 件があります（支払先が変わるので止めました）',
                             COALESCE(r.agreement_no, '#' || r.id::text), r.title, r.n_events, r.n_alloc);
      CONTINUE;
    END IF;
    IF r.parent_party IS NOT NULL AND r.parent_party NOT IN (v_unr, r.party_id) THEN
      skip := skip || format(E'\n  %s「%s」：親の契約の相手先（%s）が %s と違います', COALESCE(r.agreement_no, '#' || r.id::text), r.title,
                             (SELECT name FROM v3.parties WHERE id = r.parent_party), r.party);
      CONTINUE;
    END IF;

    PERFORM set_config('lb.actor', 'sql:assign-unresolved-party', true),
            set_config('lb.reason', format('（相手先未特定）から件名の名前「%s」の取引先に付け替え', r.who), true);
    UPDATE v3.agreements SET counterparty_id = r.party_id, updated_at = now() WHERE id = r.id;
    WITH u AS (
      UPDATE v3.conditions
         SET counterparty_id = r.party_id,
             target_party_id = CASE WHEN target_party_id = v_unr THEN r.party_id ELSE target_party_id END,
             updated_at = now()
       WHERE agreement_id = r.id AND counterparty_id = v_unr
      RETURNING COALESCE(condition_no, '#' || id::text) AS no
    )
    SELECT string_agg(no, '・' ORDER BY no) INTO v_ids FROM u;
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:assign-unresolved-party', 'agreement.assign_party', 'agreement', r.id,
            jsonb_build_object('from', v_unr, 'to', r.party_id, 'party', r.party, 'name_in_title', r.who,
                               'conditions', COALESCE(v_ids, ''), 'via', 'sql_fix',
                               'reason', '（相手先未特定）に入った契約の記録に、件名の名前から相手先を付ける'));
    n_agr := n_agr + 1;
    n_cond := n_cond + COALESCE(array_length(string_to_array(v_ids, '・'), 1), 0);
    plan := plan || format(E'\n■ %s（%s）「%s」\n  → %s%s', COALESCE(r.agreement_no, '#' || r.id::text), r.kind, r.title, r.party,
                           CASE WHEN v_ids IS NULL THEN '' ELSE format('（条件 %s も）', v_ids) END);
  END LOOP;

  plan := format('相手先を付ける契約：%s 件（条件 %s 本）', n_agr, n_cond)
          || CASE WHEN plan = '' THEN E'\n  （直すものはありません）' ELSE plan END;
  IF skip <> '' THEN
    plan := plan || E'\n\n直さないもの（画面かデータを確かめて直してください）：' || skip;
  END IF;
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n\n' || plan;
  END IF;
  RAISE NOTICE E'書き込みました。\n\n%', plan;
END
$fix$;
