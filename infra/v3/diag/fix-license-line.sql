-- =====================================================================
-- 発注台帳の明細に入ってしまった利用許諾条件を外し、利用形態を直す（お試しが既定）
--
--   例：CL-2026-01194（Role&Roll 242 の受注者帰属の成果物の利用許諾）。案件から台帳を作ったとき、委託料の
--   CL-2026-01193 と一緒に業務明細の No.2（¥0・発注者に移転）として入っていた（#573 で入らないように直した）。
--   利用許諾条件は明細ではなく、発注書の「3. 利用許諾条件」に作品 × 受注者で L-n として出るもの。
--   また利用形態が既定の「自社製造・自社販売」のままで、L-1 の見出しがそうなっていた。
--
--   対象：条件番号 no の利用許諾条件（IN・有効／予定／下書きの 1 本）。
--   すること：
--     ① その条件を明細に持つ台帳（無効を除く）から行を外す。その行の欄（order_fields）も消し、残りの行の番号を詰める
--     ② 利用形態を usage にする（既定 pub_digital＝出版（電子））。条件名が「…｜取引モデル」の形なら、末尾を新しい取引モデルに
--   しないこと：許諾料の扱い・地域・言語・期間・計算の契機（下に今の値を出すので、違っていれば条件明細の画面で）・
--               決定済みの文書・実績・支払。
--   監査記録は sql:fix-license-line（condition.fix_license_line）。
--
--   ★ 使い方（リポジトリの最上位で）
--     お試し： psql -v no=CL-2026-01194 -f infra/v3/diag/fix-license-line.sql
--     書き込む：psql -v no=CL-2026-01194 -v write=1 -f infra/v3/diag/fix-license-line.sql
--     利用形態を変えるとき：-v usage=pub_print（紙）など。変えないとき：-v usage=keep
--     ローカル（infra\local）：docker compose run --rm ops sql /v3/diag/fix-license-line.sql no=CL-2026-01194 [write=1]
--     何度流しても同じ（2 回目以降は「外す行なし・利用形態はそのまま」）。
-- =====================================================================

\pset pager off
\if :{?no}
\else
  \echo '利用許諾条件の番号を -v no=CL-2026-01194 のように渡してください'
  \quit
\endif
\if :{?usage}
\else
  \set usage 'pub_digital'
\endif
\if :{?write}
\else
  \set write 0
\endif
SELECT set_config('fix.no', :'no', false) AS 条件, set_config('fix.usage', :'usage', false) AS 利用形態,
       set_config('fix.write', :'write', false) AS 書き込む;

DO $fix$
DECLARE
  dry      boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_no     text := btrim(current_setting('fix.no'));
  v_usage  text := btrim(current_setting('fix.usage'));
  c        record;
  r        record;
  n        int;
  v_label  text;
  v_name   text;
  v_lines  jsonb := '[]'::jsonb;
  v_fields int := 0;
  v_orders bigint[];
  plan     text := '';
BEGIN
  SELECT count(*) INTO n FROM v3.conditions WHERE condition_no = v_no AND status IN ('active', 'scheduled', 'draft');
  IF n = 0 THEN RAISE EXCEPTION '条件 % の有効な版が見つかりません', v_no; END IF;
  IF n > 1 THEN RAISE EXCEPTION '条件 % の有効な版が % 本あります。どれか分からないので止めます', v_no, n; END IF;
  SELECT x.id, x.condition_no, x.name, x.kind, x.direction, x.status, x.usage_type, x.license_fee_basis,
         x.work_id, x.counterparty_id, x.settlement_mode, x.settlement_cycle, x.statement_timing, x.term_start, x.term_end,
         x.exclusivity, w.title AS work_title, p.name AS party_name,
         (SELECT string_agg(s.label, '・' ORDER BY s.sort_order, s.label) FROM v3.condition_scopes s
           WHERE s.condition_id = x.id AND s.scope_type = 'region') AS regions,
         (SELECT string_agg(s.label, '・' ORDER BY s.sort_order, s.label) FROM v3.condition_scopes s
           WHERE s.condition_id = x.id AND s.scope_type = 'language') AS languages
    INTO c
    FROM v3.conditions x LEFT JOIN v3.works w ON w.id = x.work_id LEFT JOIN v3.parties p ON p.id = x.counterparty_id
   WHERE x.condition_no = v_no AND x.status IN ('active', 'scheduled', 'draft');
  IF c.kind <> 'license' OR c.direction <> 'in' THEN
    RAISE EXCEPTION '条件 % は利用許諾条件（IN）ではありません（種類 %・向き %）。止めます', v_no, c.kind, c.direction;
  END IF;
  IF v_usage <> 'keep' AND v_usage NOT IN ('in_house', 'sublicense', 'oem', 'pub_print', 'pub_digital', 'pub_sub_print', 'pub_sub_digital') THEN
    RAISE EXCEPTION '利用形態 % は使えません（pub_digital・pub_print・in_house など。変えないなら keep）', v_usage;
  END IF;

  plan := format(E'■ %s（%s・id %s・%s）\n  作品 %s ／ 相手先 %s\n  いま：利用形態 %s ／ 許諾料の扱い %s ／ 独占 %s\n        地域 %s ／ 言語 %s ／ 期間 %s 〜 %s\n        計算 決済の型 %s・周期 %s・契機 %s',
                 c.condition_no, c.name, c.id, c.status, COALESCE(c.work_title, '空'), COALESCE(c.party_name, '空'),
                 COALESCE(c.usage_type, '空'), COALESCE(c.license_fee_basis, '空'), COALESCE(c.exclusivity, '未設定'),
                 COALESCE(c.regions, '全世界'), COALESCE(c.languages, '全言語'),
                 COALESCE(c.term_start::text, '空'), COALESCE(c.term_end::text, '定めなし'),
                 COALESCE(c.settlement_mode, '空'), COALESCE(c.settlement_cycle, '空'), COALESCE(c.statement_timing, '空'));

  -- ① 台帳の明細から外す
  FOR r IN SELECT o.id, o.order_no, o.state, l.line_no FROM v3.order_lines l JOIN v3.orders o ON o.id = l.order_id
            WHERE l.condition_id = c.id AND o.state <> 'void' ORDER BY o.id LOOP
    v_lines := v_lines || jsonb_build_object('orderId', r.id, 'orderNo', r.order_no, 'state', r.state, 'lineNo', r.line_no);
    plan := plan || format(E'\n  ① 台帳 %s（%s）の明細 No.%s から外す%s', r.order_no, r.state, r.line_no,
                           CASE WHEN r.state <> 'drafting' THEN '　※ 発行済みの台帳。次に出す書面は変更になる' ELSE '' END);
  END LOOP;
  SELECT array_agg((x ->> 'orderId')::bigint) INTO v_orders FROM jsonb_array_elements(v_lines) x;
  IF v_orders IS NOT NULL THEN
    DELETE FROM v3.order_fields WHERE order_id = ANY(v_orders) AND condition_id = c.id;
    GET DIAGNOSTICS v_fields = ROW_COUNT;
    DELETE FROM v3.order_lines WHERE order_id = ANY(v_orders) AND condition_id = c.id;
    -- 残りの行の番号を詰める（1, 2, 3 …）。
    UPDATE v3.order_lines l SET line_no = z.rn
      FROM (SELECT order_id, condition_id, row_number() OVER (PARTITION BY order_id ORDER BY line_no, condition_id) AS rn
              FROM v3.order_lines WHERE order_id = ANY(v_orders)) z
     WHERE l.order_id = z.order_id AND l.condition_id = z.condition_id AND l.line_no <> z.rn;
    UPDATE v3.orders SET updated_at = now() WHERE id = ANY(v_orders);
    IF v_fields > 0 THEN plan := plan || format(E'\n     その行の欄 %s 件も消す', v_fields); END IF;
  ELSE
    plan := plan || E'\n  ① 明細に入っている台帳はありません（外す行なし）';
  END IF;

  -- ② 利用形態と条件名
  IF v_usage <> 'keep' AND c.usage_type IS DISTINCT FROM v_usage THEN
    v_label := CASE v_usage WHEN 'in_house' THEN '自社製造・自社販売' WHEN 'sublicense' THEN '再許諾' WHEN 'oem' THEN '自社製造・他社販売'
                            WHEN 'pub_print' THEN '紙出版' WHEN 'pub_digital' THEN '電子出版'
                            WHEN 'pub_sub_print' THEN '再許諾（紙）' WHEN 'pub_sub_digital' THEN '再許諾（電子）' END;
    -- 「作品名｜取引モデル」「作品名｜パート｜取引モデル」の形なら、末尾の取引モデルだけ入れ替える。
    v_name := CASE WHEN position('｜' IN c.name) > 0
                   THEN regexp_replace(c.name, '｜[^｜]*$', '｜' || v_label) ELSE c.name END;
    UPDATE v3.conditions SET usage_type = v_usage, name = v_name, updated_at = now() WHERE id = c.id;
    plan := plan || format(E'\n  ② 利用形態 %s → %s', COALESCE(c.usage_type, '空'), v_usage)
                 || CASE WHEN v_name <> c.name THEN format(E'\n     条件名 %s → %s', c.name, v_name) ELSE '' END;
  ELSE
    v_name := c.name;
    plan := plan || format(E'\n  ② 利用形態はそのまま（%s）', COALESCE(c.usage_type, '空'));
  END IF;

  -- 確かめ：付随する委託料（同じ作品 × 受注者の受注者帰属）。発注書ではこの品目の「利用許諾条件 L-n」になる。
  FOR r IN SELECT s.condition_no, s.name FROM v3.conditions s
            WHERE s.kind = 'service' AND s.deliverable_ownership = 'contractor' AND s.status IN ('active', 'scheduled', 'draft')
              AND s.work_id = c.work_id AND s.counterparty_id = c.counterparty_id ORDER BY s.condition_no LOOP
    plan := plan || format(E'\n  （確かめ）付随する委託料：%s %s', r.condition_no, r.name);
  END LOOP;

  IF v_orders IS NOT NULL OR (v_usage <> 'keep' AND c.usage_type IS DISTINCT FROM v_usage) THEN
    INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
    VALUES ('sql:fix-license-line', 'condition.fix_license_line', 'condition', c.id,
            jsonb_build_object('conditionNo', c.condition_no, 'removedLines', v_lines, 'removedFields', v_fields,
                               'usageBefore', c.usage_type, 'usageAfter', CASE WHEN v_usage = 'keep' THEN c.usage_type ELSE v_usage END,
                               'nameBefore', c.name, 'nameAfter', v_name));
  END IF;

  IF dry THEN
    RAISE EXCEPTION E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n%', plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;
