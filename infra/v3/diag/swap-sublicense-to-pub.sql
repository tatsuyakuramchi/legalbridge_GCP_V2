-- =====================================================================
-- 出版の再許諾（IN）の条件を消して、同じ相手向けの出版（IN）の条件を足す（お試しが既定）
--
--   例：ミリタリー事典の作者の条件「再許諾（電子）（SBクリエイティブ株式会社）」を無効にし、
--       「電子出版（SBクリエイティブ株式会社）」（出版（電子）・対象の許諾先 SB）を足す。
--   なぜ：国内の版元に出させる本は相手がどこでも「出版」で持つ決まり（再許諾は翻訳版と、版元の先の第三者への
--         二次的な許諾だけ）。版元からの入金・電子書籍の売上の取込は「出版（電子）」に載り、「再許諾（電子）」には
--         載らないので、国内の版元向けの再許諾の条件はお金の載らない条件になる。
--
--   対象：題名に work を含む作品（統合済みを除く）の、取得（IN）の利用許諾・出版の再許諾（media=digital なら
--         再許諾（電子）、print なら再許諾（紙））・有効／予定の版で、対象の許諾先（無ければ条件名）に target を含むもの。
--         名前は全角・半角・大文字小文字・空白の違いを見ない。条件に対象の許諾先が入っていなければ、取引先を名前・別名で
--         探す（名寄せ済みなら名寄せ先）。1 件に決まらなければ止めて候補を出す（target_id= で選ぶ）。
--   すること（条件 1 本ごと）：
--     1. 足す：元の条件を写した出版の条件（番号は新しく採る。相手先・契約・期間・料率・支払条件・許諾範囲・取り分は元のまま）。
--        利用区分＝出版（電子／紙）、対象の許諾先＝その相手、条件名＝「作品名｜電子出版（相手）」、
--        算定の基礎＝元の値（空なら受領額。basis= で変えられる）。料率は rate=（%）で変えられる。
--        同じ作品・同じ作者・同じ相手向けの出版の条件がもうあれば足さない。
--     2. 消す：元の再許諾の条件を無効にする（画面の「削除（無効化）」と同じ。行は残り、条件明細の画面から取り消せる）。
--   しないこと：一律の出版（電子）の条件・実績・計算書・支払・決定済みの文書。
--   止めるもの：元の条件に生きた実績があるとき（実績は条件に付いたまま残るので、先に確かめる。
--               そのまま無効にするなら force=1。実績は新しい条件へは移さない）。
--
--   ★ 使い方（ファイルは書き換えない）
--     本番（Cloud Shell の psql。リポジトリの最上位で）：
--       お試し： psql -f infra/v3/diag/swap-sublicense-to-pub.sql
--       書き込む：psql -v write=1 -f infra/v3/diag/swap-sublicense-to-pub.sql
--     ローカル（infra\local。予備系の番号帯で振るので band=1 を付ける）：
--       docker compose run --rm ops sql /v3/diag/swap-sublicense-to-pub.sql band=1 [write=1]
--     変えられるもの（どれも任意）：
--       work=ミリタリー事典      作品の題名の一部（既定）
--       target=SBクリエイティブ  相手（対象の許諾先）の名前の一部（既定）
--       target_id=123            相手の取引先の id（名前で 1 件に決まらないとき）
--       media=digital            digital（電子。既定）／print（紙）
--       rate=70                  足す条件の料率（%）。省けば元の条件の料率
--       basis=receipts           足す条件の算定の基礎（receipts 受領額／list 価格 × 数）。省けば元の値、空なら受領額
--       force=1                  実績の付いた条件も無効にする
--       band=1                   予備系（ローカル）の番号帯（CL-年-9xxxx）で振る。本番では付けない
--     何度流しても同じ（2 回目以降は 0 件）。
--   流したあと：その作品の条件書・計算書の下書きは作り直す（決定済みの紙は変わらない）。
-- =====================================================================

\pset pager off
\if :{?work}
\else
  \set work 'ミリタリー事典'
\endif
\if :{?target}
\else
  \set target 'SBクリエイティブ'
\endif
\if :{?media}
\else
  \set media 'digital'
\endif
\if :{?rate}
\else
  \set rate ''
\endif
\if :{?basis}
\else
  \set basis ''
\endif
\if :{?force}
\else
  \set force 0
\endif
\if :{?band}
\else
  \set band 0
\endif
\if :{?target_id}
\else
  \set target_id ''
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.work', :'work', false) AS 作品, set_config('fix.target', :'target', false) AS 相手,
       set_config('fix.media', :'media', false) AS 媒体, set_config('fix.rate', :'rate', false) AS 料率,
       set_config('fix.basis', :'basis', false) AS 算定の基礎, set_config('fix.force', :'force', false) AS 実績があっても,
       set_config('fix.band', :'band', false) AS 予備系の番号帯, set_config('fix.target_id', :'target_id', false) AS 相手の_id,
       set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry       boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_force   boolean := current_setting('fix.force') IN ('1', 'true', 'yes');
  v_work    text := btrim(current_setting('fix.work'));
  v_target  text := btrim(current_setting('fix.target'));
  v_tnorm   text;
  v_tgiven  text := btrim(current_setting('fix.target_id'));
  v_cands   text;
  v_media   text := lower(btrim(current_setting('fix.media')));
  v_rate    text := btrim(current_setting('fix.rate'));
  v_basis   text := lower(btrim(current_setting('fix.basis')));
  v_old     text;
  v_new     text;
  v_label   text;
  v_mlabel  text;
  v_year    int := extract(year FROM now() AT TIME ZONE 'Asia/Tokyo')::int;
  v_band    boolean := current_setting('fix.band') IN ('1', 'true', 'yes');
  v_key     text;
  v_seq     int;
  v_no      text;
  v_id      bigint;
  v_tid     bigint;
  v_tname   text;
  v_ppm     int;
  v_name    text;
  v_share   bigint;
  v_dup     text;
  n         int;
  n_ev      int;
  n_doc     int;
  n_add     int := 0;
  n_void    int := 0;
  n_stop    int := 0;
  r         record;
  o         v3.conditions%ROWTYPE;
  plan      text := '';
BEGIN
  IF v_work = '' OR v_target = '' THEN RAISE EXCEPTION 'work と target は空にできません'; END IF;
  IF v_tgiven <> '' AND v_tgiven !~ '^[0-9]+$' THEN RAISE EXCEPTION 'target_id は取引先の id（数字）です：%', v_tgiven; END IF;
  IF v_tgiven <> '' AND NOT EXISTS (SELECT 1 FROM v3.parties WHERE id = v_tgiven::bigint AND merged_into_id IS NULL) THEN
    RAISE EXCEPTION 'target_id=% の取引先がありません（名寄せ済みの取引先は選べません）', v_tgiven;
  END IF;
  -- 名前は全角・半角・大文字小文字・空白の違いを見ないで比べる。
  v_tnorm := regexp_replace(lower(normalize(v_target, NFKC)), '\s', '', 'g');
  IF v_media NOT IN ('digital', 'print') THEN RAISE EXCEPTION 'media は digital（電子）か print（紙）です：%', v_media; END IF;
  IF v_basis NOT IN ('', 'receipts', 'list') THEN RAISE EXCEPTION 'basis は receipts（受領額）か list（価格 × 数）です：%', v_basis; END IF;
  IF v_rate <> '' AND (v_rate !~ '^[0-9]+(\.[0-9]+)?$' OR v_rate::numeric > 100) THEN
    RAISE EXCEPTION 'rate は 0〜100 の数字（%%）で渡してください：%', v_rate;
  END IF;
  v_old    := 'pub_sub_' || v_media;
  v_new    := 'pub_' || v_media;
  v_label  := CASE v_media WHEN 'digital' THEN '電子出版' ELSE '紙出版' END;
  v_mlabel := CASE v_media WHEN 'digital' THEN '電子' ELSE '紙' END;
  -- 予備系（ローカル）は band=1 で番号帯（9xxxx）から振る（core/numbering.ts の NUMBER_BAND=backup と同じ分け方）。
  -- 採番表の行では見分けない（本番の採番表にも予備系の行が入っていることがある）。
  v_key  := 'CL' || CASE WHEN v_band THEN '@backup' ELSE '' END;

  FOR r IN
    SELECT c.id, w.title, w.work_code, wp.name AS part_name,
           (SELECT tp.name FROM v3.parties tp WHERE tp.id = c.target_party_id) AS target_name,
           (SELECT p.name FROM v3.parties p WHERE p.id = c.counterparty_id) AS party_name
      FROM v3.conditions c
      JOIN v3.works w ON w.id = c.work_id
      LEFT JOIN v3.work_parts wp ON wp.id = c.work_part_id
     WHERE c.direction = 'in' AND c.kind = 'license' AND c.usage_type = v_old
       AND c.status IN ('active', 'scheduled')
       AND w.merged_into_id IS NULL AND w.title LIKE '%' || v_work || '%'
       AND (EXISTS (SELECT 1 FROM v3.parties tp WHERE tp.id = c.target_party_id
                       AND regexp_replace(lower(normalize(tp.name, NFKC)), '\s', '', 'g') LIKE '%' || v_tnorm || '%')
            OR (c.target_party_id IS NULL
                AND regexp_replace(lower(normalize(c.name, NFKC)), '\s', '', 'g') LIKE '%' || v_tnorm || '%'))
     ORDER BY w.work_code NULLS LAST, c.condition_no NULLS LAST, c.id
  LOOP
    SELECT * INTO o FROM v3.conditions WHERE id = r.id;
    plan := plan || format(E'\n■ %s　%s（%s・作者 %s）', COALESCE(o.condition_no, '#' || o.id::text), o.name,
                           COALESCE(r.work_code, '作品 #' || o.work_id::text), r.party_name);

    -- 相手（対象の許諾先）。条件に入っていればそれ。無ければ名前で 1 件に決まるもの。
    v_tid := o.target_party_id; v_tname := r.target_name;
    IF v_tid IS NULL AND v_tgiven <> '' THEN
      SELECT id, name INTO v_tid, v_tname FROM v3.parties WHERE id = v_tgiven::bigint;
    ELSIF v_tid IS NULL THEN
      -- 名前か別名に target を含む取引先。名寄せ済みなら名寄せ先まで辿る。
      WITH RECURSIVE hit AS (
        SELECT p.id, p.merged_into_id, 0 AS depth FROM v3.parties p
         WHERE regexp_replace(lower(normalize(p.name, NFKC)), '\s', '', 'g') LIKE '%' || v_tnorm || '%'
            OR EXISTS (SELECT 1 FROM unnest(p.aliases) a
                        WHERE regexp_replace(lower(normalize(a, NFKC)), '\s', '', 'g') LIKE '%' || v_tnorm || '%')
        UNION ALL
        SELECT p.id, p.merged_into_id, h.depth + 1 FROM hit h JOIN v3.parties p ON p.id = h.merged_into_id WHERE h.depth < 10
      ), root AS (SELECT DISTINCT h.id FROM hit h WHERE h.merged_into_id IS NULL)
      SELECT count(*), min(p.id), string_agg(format('id %s %s', p.id, p.name), '／' ORDER BY p.id)
        INTO n, v_tid, v_cands
        FROM root rt JOIN v3.parties p ON p.id = rt.id;
      IF n = 0 THEN
        plan := plan || format(E'\n    止めました：条件に対象の許諾先が入っておらず、「%s」の取引先も見つかりません（全角・半角、別名、名寄せ先も見ました）。'
                               || E'\n      取引先の画面で登録してから流し直すか、取引先の id を target_id= で渡してください', v_target);
        n_stop := n_stop + 1; CONTINUE;
      ELSIF n > 1 THEN
        plan := plan || format(E'\n    止めました：条件に対象の許諾先が入っておらず、「%s」の取引先が %s 件あります（%s）。target_id= で選んでください', v_target, n, v_cands);
        n_stop := n_stop + 1; CONTINUE;
      END IF;
      SELECT name INTO v_tname FROM v3.parties WHERE id = v_tid;
    END IF;

    SELECT count(*) INTO n_ev FROM v3.condition_events e WHERE e.condition_id = o.id AND e.status = 'active';
    SELECT count(DISTINCT d.id) INTO n_doc
      FROM v3.document_conditions dc JOIN v3.documents d ON d.id = dc.document_id
     WHERE dc.condition_id = o.id AND d.status IN ('issued', 'superseded');
    IF n_ev > 0 AND NOT v_force THEN
      plan := plan || format(E'\n    止めました：生きた実績が %s 件あります（無効にしても実績はこの条件に残ります）。確かめてから force=1 を付けてください', n_ev);
      n_stop := n_stop + 1; CONTINUE;
    END IF;

    -- 1. 足す。同じ作品・同じ作者・同じ相手向けの出版の条件がもうあれば足さない。
    SELECT string_agg(COALESCE(x.condition_no, '#' || x.id::text), '・') INTO v_dup
      FROM v3.conditions x
     WHERE x.work_id = o.work_id AND x.counterparty_id = o.counterparty_id AND x.direction = 'in' AND x.kind = 'license'
       AND x.usage_type = v_new AND x.work_part_id IS NOT DISTINCT FROM o.work_part_id
       AND x.target_party_id = v_tid AND x.status IN ('active', 'scheduled', 'draft');
    IF v_dup IS NOT NULL THEN
      plan := plan || format(E'\n    足さない：%s 向けの%sの条件がもうあります（%s）', v_tname, v_label, v_dup);
    ELSE
      v_ppm := CASE WHEN v_rate <> '' THEN round(v_rate::numeric * 10000)::int ELSE o.rate_ppm END;
      IF v_rate <> '' AND o.pricing_model <> 'revenue_rate' THEN
        plan := plan || E'\n    止めました：料率で計算する条件ではないので、rate は使えません（rate を外して流してください）';
        n_stop := n_stop + 1; CONTINUE;
      END IF;
      v_name := r.title || CASE WHEN r.part_name IS NOT NULL THEN '｜' || r.part_name ELSE '' END
                || '｜' || v_label || '（' || v_tname || '）';

      -- 番号：採番表の次。使われていれば進める（core/numbering.ts allocateNumber と同じ）。
      IF NOT EXISTS (SELECT 1 FROM v3.document_sequences WHERE prefix = v_key AND year = v_year) THEN
        INSERT INTO v3.document_sequences (prefix, year, current_value)
        VALUES (v_key, v_year, CASE WHEN v_band THEN 89999 ELSE COALESCE((
          SELECT max(((regexp_match(x.condition_no, '^CL-' || v_year || '-([0-9]+)$'))[1])::bigint)
            FROM v3.conditions x
           WHERE x.condition_no ~ ('^CL-' || v_year || '-[0-9]+$')
             AND ((regexp_match(x.condition_no, '^CL-' || v_year || '-([0-9]+)$'))[1])::bigint < 90000), 0) END)
        ON CONFLICT (prefix, year) DO NOTHING;
      END IF;
      LOOP
        UPDATE v3.document_sequences SET current_value = current_value + 1
         WHERE prefix = v_key AND year = v_year RETURNING current_value INTO v_seq;
        v_no := format('CL-%s-%s', v_year, lpad(v_seq::text, 5, '0'));
        EXIT WHEN NOT EXISTS (SELECT 1 FROM v3.conditions x WHERE x.condition_no = v_no);
      END LOOP;

      v_id := nextval('v3.conditions_id_seq');
      INSERT INTO v3.conditions
      SELECT (jsonb_populate_record(NULL::v3.conditions, to_jsonb(o) || jsonb_build_object(
                'id', v_id, 'condition_no', v_no, 'name', v_name, 'usage_type', v_new, 'target_party_id', v_tid,
                'rate_ppm', v_ppm, 'price_basis', COALESCE(NULLIF(v_basis, ''), o.price_basis, 'receipts'),
                'sublicense_kind', NULL, 'series_id', NULL, 'superseded_by_id', NULL, 'legacy_id', NULL,
                'closed_at', NULL, 'closed_reason', NULL, 'closed_by', NULL, 'closed_kind', NULL,
                'notes', concat_ws(E'\n', NULLIF(o.notes, ''),
                                   format('%s（再許諾（%s））から付け替え（国内の版元向けは出版で持つ）', COALESCE(o.condition_no, '#' || o.id::text), v_mlabel)),
                'created_at', now(), 'updated_at', now()))).*;

      -- 許諾範囲（媒体の範囲が無ければ足す）・取り分（系列でいちばん新しい組）・印税相当額の対応を写す。
      INSERT INTO v3.condition_scopes (condition_id, scope_type, code, label, sort_order)
      SELECT v_id, s.scope_type, s.code, s.label, s.sort_order FROM v3.condition_scopes s WHERE s.condition_id = o.id;
      INSERT INTO v3.condition_scopes (condition_id, scope_type, code, label, sort_order)
      SELECT v_id, 'media', v_media, v_mlabel, 99
       WHERE NOT EXISTS (SELECT 1 FROM v3.condition_scopes s WHERE s.condition_id = v_id AND s.scope_type = 'media');
      SELECT max(sh.condition_id) INTO v_share
        FROM v3.conditions x JOIN v3.condition_shares sh ON sh.condition_id = x.id
       WHERE COALESCE(x.series_id, x.id) = COALESCE(o.series_id, o.id);
      INSERT INTO v3.condition_shares (condition_id, party_id, share_ppm, sort_order, note, via_counterparty)
      SELECT v_id, sh.party_id, sh.share_ppm, sh.sort_order, sh.note, sh.via_counterparty
        FROM v3.condition_shares sh WHERE sh.condition_id = v_share;
      INSERT INTO v3.condition_fee_covers (license_condition_id, service_condition_id)
      SELECT v_id, f.service_condition_id FROM v3.condition_fee_covers f WHERE f.license_condition_id = o.id
      ON CONFLICT DO NOTHING;
      -- 案件に繋がっていれば、新しい条件も同じ案件に繋ぐ。
      INSERT INTO v3.matter_links (matter_id, target_type, target_ref, relation, snapshot)
      SELECT ml.matter_id, 'condition', v_id::text, ml.relation, jsonb_build_object('conditionNo', v_no, 'kind', 'license')
        FROM v3.matter_links ml WHERE ml.target_type = 'condition' AND ml.target_ref = o.id::text
      ON CONFLICT (matter_id, target_type, target_ref) DO NOTHING;

      INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
      VALUES ('sql:swap-sublicense-to-pub', 'condition.create', 'condition', v_id,
              jsonb_build_object('mode', 'sql_fix', 'name', v_name, 'direction', 'in', 'kind', 'license', 'conditionNo', v_no,
                                 'counterparty', r.party_name, 'pricingModel', o.pricing_model, 'usageType', v_new,
                                 'targetPartyId', v_tid, 'copiedFrom', o.id));
      n_add := n_add + 1;
      plan := plan || format(E'\n    足す：%s　%s（%s・対象の許諾先 %s・%s・算定の基礎 %s）', v_no, v_name,
                             CASE v_media WHEN 'digital' THEN '出版（電子）' ELSE '出版（紙）' END, v_tname,
                             CASE WHEN o.pricing_model = 'revenue_rate' THEN '料率 ' || trim(trailing '.' FROM trim(trailing '0' FROM (v_ppm / 10000.0)::numeric(9,4)::text)) || '%'
                                  ELSE '計算方式は元のまま' END,
                             CASE COALESCE(NULLIF(v_basis, ''), o.price_basis, 'receipts') WHEN 'receipts' THEN '受領額' WHEN 'list' THEN '価格 × 数' ELSE '供給価格' END);
    END IF;

    -- 2. 消す（無効化）。画面の「削除（無効化）」と同じ書き方。
    UPDATE v3.conditions
       SET status = 'void',
           notes = concat_ws(E'\n', NULLIF(notes, ''),
                             format('無効化：国内の版元（%s）向けは出版（%s）で持つため付け替え%s', v_tname, v_mlabel,
                                    CASE WHEN v_dup IS NULL THEN '（新しい条件 ' || v_no || '）' ELSE '（' || v_dup || '）' END)),
           updated_at = now()
     WHERE id = o.id;
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:swap-sublicense-to-pub', 'condition.void', 'condition', o.id,
            jsonb_build_object('mode', 'sql_fix', 'reason', format('国内の版元（%s）向けは出版（%s）で持つため付け替え', v_tname, v_mlabel),
                               'conditionNo', o.condition_no, 'was', o.status,
                               'replacedBy', CASE WHEN v_dup IS NULL THEN v_id END));
    n_void := n_void + 1;
    plan := plan || E'\n    消す：無効にする' ||
            CASE WHEN n_ev > 0 THEN format('（生きた実績 %s 件はこの条件に残ります）', n_ev) ELSE '' END ||
            CASE WHEN n_doc > 0 THEN format('（決定した文書 %s 件に載っています。文書は変わりません）', n_doc) ELSE '' END;
  END LOOP;

  plan := format('「%s」の作品の、%s 向けの再許諾（%s）の条件：足す %s 本・無効にする %s 本・止めた %s 本%s%s',
                 v_work, v_target, v_mlabel, n_add, n_void, n_stop,
                 CASE WHEN v_band THEN '（予備系の番号帯で振ります）' ELSE '' END,
                 CASE WHEN plan = '' THEN E'\n  （直すものはありません）' ELSE plan END);
  IF dry THEN
    RAISE EXCEPTION USING MESSAGE = E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n' || plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;

-- 流したあとの姿（その作品の出版まわりの作者の条件）。
SELECT w.work_code AS 作品コード, left(w.title, 24) AS 作品, c.condition_no AS 条件, left(c.name, 46) AS 条件名,
       c.usage_type AS 利用区分, (SELECT tp.name FROM v3.parties tp WHERE tp.id = c.target_party_id) AS 対象の許諾先,
       CASE WHEN c.rate_ppm IS NULL THEN NULL ELSE (c.rate_ppm / 10000.0)::numeric(7,2) END AS "料率%", c.price_basis AS 基礎, c.status AS 状態
  FROM v3.conditions c JOIN v3.works w ON w.id = c.work_id
 WHERE c.direction = 'in' AND c.kind = 'license' AND c.usage_type LIKE 'pub%'
   AND w.merged_into_id IS NULL AND w.title LIKE '%' || current_setting('fix.work') || '%'
   AND c.status IN ('active', 'scheduled', 'void')
 ORDER BY w.work_code NULLS LAST, c.usage_type, c.condition_no;
