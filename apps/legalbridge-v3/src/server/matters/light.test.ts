import test from "node:test";
import assert from "node:assert/strict";
import { dailyTaskSql, MATTER_TO_TASK, TASK_TO_MATTER } from "./light.js";
import { statusWhere } from "./ledger-service.js";

test("作業の状態と軽微な案件の状態は往復しても同じ（待ちは待ち、作業中は作業中）", () => {
  for (const s of ["todo", "doing", "blocked", "done"]) {
    assert.equal(MATTER_TO_TASK[TASK_TO_MATTER[s]], s, s);
  }
  assert.equal(TASK_TO_MATTER.blocked, "waiting", "作業の「待ち」は案件の「待ち」（停滞ではない）");
  assert.equal(MATTER_TO_TASK.blocked, "blocked", "案件の停滞は作業では待ち");
  assert.equal(MATTER_TO_TASK.canceled, "done");
});

test("デイリータスクは依頼から起こした作業で、軽微な案件に入っているもの（作業は必ず案件の中。272）", () => {
  const sql = dailyTaskSql("x");
  assert.match(sql, /x\.task_type = 'request'/);
  assert.doesNotMatch(sql, /request_id/, "作業は依頼を持たない（案件の origin_request_id。273）");
  assert.doesNotMatch(sql, /matter_id IS NULL/);
  assert.match(sql, /lm\.scale = 'light'/);
});

test("案件台帳の札：期限切れは終わっていないものだけ、完了はこの 7 日、既定は開いているもの＋最近の完了", () => {
  assert.equal(statusWhere("waiting"), "m.status = 'waiting'");
  assert.match(statusWhere("late"), /NOT IN \('done', 'canceled'\)/);
  assert.match(statusWhere("done"), /30 days/);
  assert.match(statusWhere("canceled"), /status = 'canceled'/);
  assert.equal(statusWhere("attention"), "m.status NOT IN ('done', 'canceled')", "要対応・取引中は段階で絞る");
  assert.match(statusWhere(null), /NOT IN \('done', 'canceled'\) OR/);
  assert.equal(statusWhere("all"), "TRUE");
});
