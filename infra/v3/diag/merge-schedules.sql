-- =====================================================================
-- 条件明細の予定明細を 1 回にまとめ、締め日・支払期日を入れ直す（お試しが既定）
--
--   例：CL-2026-01189 に予定が 4 回立っているのを 1 回にし、支払期日を 2026-12-20 にする。
--   ・まとめた 1 回の予定額は、既定でもとの予定額の合計。定額で「1 回分の額」にしたいときは -v amount=200000。
--   ・締め日（発生予定日）は既定で今日（東京）。取引の画面で「まだ到来していない」にならず、すぐ実績を入れられる。
--   ・定期の回なら、役務提供期間は最初の回の初めから最後の回の終わりまで。
--   ・決済の型が「回数固定」なら、回数を「済んだ回 ＋ 1」にする（済んだ回が無ければ「一回きり」）。
--     -v mode=once を付けると、型に関わらず「一回きり」にする（期間で決まる型は上限が契約期間から決まり、まとめても「1 / 4」と出るため）。
--   ・見出しは既定で最初の回のものを残す（作品名・版元が入っていることがある）。変えるときは -v label=一括。
--   まとめるのは、改訂の全版（取引の画面は改訂前の版に残った回も同じ条件の回として出す）の予定のうち、
--   実績（取り消し以外）の付いていない回だけ。実績の付いた回（済んだ回）はそのまま残す。
--   止めるもの：条件が見つからない・有効な版が 1 本でない・まとめる回が 2 回未満。
--   しないこと：支払条件の文・料率・決定済みの文書・支払。取り消した実績は予定とのつながりだけ外す（実績は残る）。
--   監査記録は sql:merge-schedules（condition.merge_schedules）。
--
--   ★ 使い方（リポジトリの最上位で）
--     お試し： psql -v no=CL-2026-01189 -v pay=2026-12-20 -f infra/v3/diag/merge-schedules.sql
--     書き込む：psql -v no=CL-2026-01189 -v pay=2026-12-20 -v write=1 -f infra/v3/diag/merge-schedules.sql
--     締め日を変えるとき：-v due=2026-12-01　額：-v amount=200000　型を一回きりに：-v mode=once　見出し：-v label=一括
--     何度流しても同じ（2 回目以降は「予定が 1 回なので、まとめるものはありません」。日付だけ直したいときは画面で）。
-- =====================================================================

\pset pager off
\if :{?write}
\else
  \set write 0
\endif
\if :{?no}
\else
  \echo '条件の番号を -v no=CL-2026-01189 のように渡してください'
  \quit
\endif
\if :{?pay}
\else
  \echo '支払期日を -v pay=2026-12-20 のように渡してください'
  \quit
\endif
\if :{?due}
\else
  \set due ''
\endif
\if :{?label}
\else
  \set label ''
\endif
\if :{?amount}
\else
  \set amount ''
\endif
\if :{?mode}
\else
  \set mode ''
\endif
SELECT set_config('fix.write', :'write', false) AS 書き込む, set_config('fix.no', :'no', false) AS 条件,
       set_config('fix.pay', :'pay', false) AS 支払期日, set_config('fix.due', :'due', false) AS 締め日,
       set_config('fix.label', :'label', false) AS 見出し, set_config('fix.amount', :'amount', false) AS 額,
       set_config('fix.mode', :'mode', false) AS 型;

DO $fix$
DECLARE
  dry     boolean := current_setting('fix.write') NOT IN ('1', 'true', 'yes');
  v_no    text := trim(current_setting('fix.no'));
  v_pay   date := current_setting('fix.pay')::date;
  v_due   date := COALESCE(NULLIF(trim(current_setting('fix.due')), '')::date,
                           (now() AT TIME ZONE 'Asia/Tokyo')::date);
  v_label text := NULLIF(trim(current_setting('fix.label')), '');
  v_amount bigint := NULLIF(regexp_replace(current_setting('fix.amount'), '[,\s円]', '', 'g'), '')::bigint;
  v_once  boolean := trim(current_setting('fix.mode')) = 'once';
  v_sum   bigint;
  c       record;
  keep    record;
  r       record;
  n       int;
  v_closed int;
  v_total bigint;
  v_from  date;
  v_to    date;
  v_ids   bigint[];
  v_drop  bigint[];
  v_seq   int;
  v_unlinked int := 0;
  v_mode  text;
  v_count int;
  plan    text := '';
BEGIN
  SELECT count(*) INTO n FROM v3.conditions WHERE condition_no = v_no AND status IN ('active', 'scheduled');
  IF n = 0 THEN RAISE EXCEPTION '条件 % の有効な版が見つかりません', v_no; END IF;
  IF n > 1 THEN RAISE EXCEPTION '条件 % の有効な版が % 本あります。どれか分からないので止めます', v_no, n; END IF;
  SELECT id, COALESCE(series_id, id) AS series, condition_no, name, status, settlement_mode, settlement_count, payment_terms INTO c
    FROM v3.conditions WHERE condition_no = v_no AND status IN ('active', 'scheduled');

  -- 改訂の全版の予定（この版と、置き換えられた前の版）。
  CREATE TEMP TABLE fix_rounds ON COMMIT DROP AS
  SELECT s.id, s.condition_id, s.seq, s.label, s.trigger_kind, s.planned_amount, s.due_on, s.pay_on,
         s.service_from, s.service_to,
         EXISTS (SELECT 1 FROM v3.condition_events e WHERE e.schedule_id = s.id AND e.status <> 'void') AS closed
    FROM v3.condition_schedules s
    JOIN v3.conditions x ON x.id = s.condition_id
   WHERE x.id = c.id OR (x.status = 'superseded' AND COALESCE(x.series_id, x.id) = c.series);

  plan := format(E'■ %s（%s・id %s）\n  いまの予定：', c.condition_no, COALESCE(c.name, ''), c.id);
  FOR r IN SELECT * FROM fix_rounds ORDER BY due_on NULLS LAST, (condition_id = c.id), seq, id LOOP
    plan := plan || format(E'\n    %s第%s回 %s　%s　締め日 %s　支払期日 %s　（%s）%s',
                           CASE WHEN r.condition_id = c.id THEN '' ELSE format('［前の版 id %s］', r.condition_id) END,
                           r.seq, COALESCE(r.label, ''), r.planned_amount,
                           COALESCE(r.due_on::text, '空'), COALESCE(r.pay_on::text, '空'), r.trigger_kind,
                           CASE WHEN r.closed THEN '　← 実績あり（そのまま）' ELSE '' END);
  END LOOP;

  SELECT count(*) FILTER (WHERE closed), count(*) FILTER (WHERE NOT closed),
         COALESCE(sum(planned_amount) FILTER (WHERE NOT closed), 0),
         min(COALESCE(service_from, due_on)) FILTER (WHERE NOT closed),
         max(COALESCE(service_to, due_on)) FILTER (WHERE NOT closed)
    INTO v_closed, n, v_sum, v_from, v_to
    FROM fix_rounds;
  v_total := COALESCE(v_amount, v_sum);
  IF v_once AND v_closed > 0 THEN
    RAISE EXCEPTION E'%\n実績のある回が % 回あるので「一回きり」にはできません（mode=once を外してください）', plan, v_closed;
  END IF;
  IF n < 2 THEN
    RAISE NOTICE E'%\nまとめる回（実績の無い回）が % 回なので、まとめるものはありません（日付だけ直すときは条件明細の予定明細で）', plan, n;
    RETURN;
  END IF;

  -- 残す 1 回：この版の、いちばん若い回。この版に無ければ前の版の最初の回をこの版へ移す。
  SELECT * INTO keep FROM fix_rounds WHERE NOT closed
   ORDER BY (condition_id = c.id) DESC, seq, id LIMIT 1;
  SELECT array_agg(id) INTO v_drop FROM fix_rounds WHERE NOT closed AND id <> keep.id;

  -- 取り消した実績は予定とのつながりだけ外す（予定を消せるように。実績は残る）。
  UPDATE v3.condition_events SET schedule_id = NULL WHERE schedule_id = ANY(v_drop);
  GET DIAGNOSTICS v_unlinked = ROW_COUNT;
  -- 「今回は無し」の印（royalty_round_skips）は予定と一緒に消える（ON DELETE CASCADE）。
  DELETE FROM v3.condition_schedules WHERE id = ANY(v_drop);

  -- 回の番号：この版に残る実績ありの回の次（無ければ 1）。
  SELECT COALESCE(max(seq), 0) + 1 INTO v_seq FROM v3.condition_schedules
   WHERE condition_id = c.id AND id <> keep.id;
  UPDATE v3.condition_schedules
     SET condition_id = c.id, seq = v_seq, planned_amount = v_total, due_on = v_due, pay_on = v_pay,
         label = COALESCE(v_label, label),
         service_from = CASE WHEN trigger_kind = 'periodic' THEN v_from ELSE service_from END,
         service_to   = CASE WHEN trigger_kind = 'periodic' THEN v_to   ELSE service_to   END
   WHERE id = keep.id;

  v_mode := c.settlement_mode; v_count := c.settlement_count;
  IF v_once THEN
    v_mode := 'once'; v_count := NULL;
    UPDATE v3.conditions SET settlement_mode = 'once', settlement_count = NULL WHERE id = c.id;
  ELSIF c.settlement_mode = 'fixed_count' THEN
    IF v_closed = 0 THEN v_mode := 'once'; v_count := NULL; ELSE v_count := v_closed + 1; END IF;
    UPDATE v3.conditions SET settlement_mode = v_mode, settlement_count = v_count WHERE id = c.id;
  END IF;

  INSERT INTO v3.audit_events (actor, action, target_type, target_id, detail)
  VALUES ('sql:merge-schedules', 'condition.merge_schedules', 'condition', c.id,
          jsonb_build_object('conditionNo', c.condition_no, 'kept', keep.id, 'removed', to_jsonb(v_drop),
                             'total', v_total, 'sumBefore', v_sum, 'dueOn', v_due, 'payOn', v_pay, 'label', v_label, 'seq', v_seq,
                             'settlementBefore', jsonb_build_object('mode', c.settlement_mode, 'count', c.settlement_count),
                             'settlementAfter', jsonb_build_object('mode', v_mode, 'count', v_count),
                             'unlinkedVoidEvents', v_unlinked));

  plan := plan || format(E'\n  まとめたあと：実績の無い %s 回 → 1 回（第%s回 %s）　%s　締め日 %s　支払期日 %s',
                         n, v_seq, COALESCE(v_label, COALESCE(keep.label, '見出しなし')), v_total, v_due, v_pay)
               || CASE WHEN v_amount IS NOT NULL AND v_amount <> v_sum
                       THEN format(E'\n    予定額は指定の %s（もとの合計は %s）', v_amount, v_sum) ELSE '' END
               || CASE WHEN keep.trigger_kind = 'periodic' THEN format(E'\n    役務提供期間 %s 〜 %s', v_from, v_to) ELSE '' END
               || CASE WHEN v_closed > 0 THEN format(E'\n  実績ありの回 %s 回はそのまま', v_closed) ELSE '' END
               || CASE WHEN v_mode IS DISTINCT FROM c.settlement_mode OR v_count IS DISTINCT FROM c.settlement_count
                       THEN format(E'\n  決済の型：%s%s → %s%s', c.settlement_mode,
                                   CASE WHEN c.settlement_count IS NULL THEN '' ELSE format('（%s 回）', c.settlement_count) END,
                                   CASE v_mode WHEN 'once' THEN '一回きり' ELSE v_mode END,
                                   CASE WHEN v_count IS NULL THEN '' ELSE format('（%s 回）', v_count) END)
                       ELSE '' END
               || CASE WHEN v_unlinked > 0 THEN format(E'\n  取り消した実績 %s 件の、予定とのつながりを外しました', v_unlinked) ELSE '' END
               || format(E'\n  （確かめ）支払条件の文はそのまま：%s', COALESCE(c.payment_terms, '空'));
  IF dry THEN
    RAISE EXCEPTION E'お試し：書き込みは取り消しました（write=1 を付けると書き込みます）。\n%', plan;
  END IF;
  RAISE WARNING E'書き込みました。\n%', plan;
END
$fix$;
