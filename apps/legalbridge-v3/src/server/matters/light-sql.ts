/**
 * 軽微な案件（案件台帳）の SQL の部品。何も読み込まない（読み込み時に SQL を組む定数から使うため）。
 * 説明は light.ts。
 */

/** 依頼から起こした作業の印（tasks.task_type）。 */
export const REQUEST_TASK = "request";

/**
 * デイリータスク（軽微な案件の作業）か。SQL の条件。alias は tasks の別名。
 * 依頼から起こした作業で、軽微な案件に入っているもの（作業は必ず案件の中にある。272）。
 */
export function dailyTaskSql(alias = "t"): string {
  return `${alias}.task_type = 'request' AND EXISTS (
            SELECT 1 FROM matters lm WHERE lm.id = ${alias}.matter_id AND lm.scale = 'light')`;
}

/**
 * 依頼が「デイリー」（軽微な案件で進めている）か。SQL の条件。alias は intake_requests の別名。
 * intake_requests.handling = 'direct' の代わり。
 */
export function lightRequestSql(alias = "r"): string {
  return `EXISTS (SELECT 1 FROM matters lrm WHERE lrm.id = ${alias}.matter_id AND lrm.scale = 'light')`;
}

/**
 * 依頼の扱い（API の handling）。受付済みで、案件が軽微なら direct、通常なら matter。SQL の式。
 */
export function handlingSql(alias = "r"): string {
  return `CASE WHEN ${alias}.state = 'accepted' AND ${alias}.matter_id IS NOT NULL
               THEN CASE WHEN ${lightRequestSql(alias)} THEN 'direct' ELSE 'matter' END END`;
}

/**
 * 依頼 → その依頼の作業（デイリータスク）。LEFT JOIN の句。依頼を起こした軽微な案件（origin_request_id）の
 * 依頼の作業。案件の別名は dm、作業の別名は引数。tasks.request_id の代わり。
 */
export function requestTaskJoin(requestAlias = "r", taskAlias = "t"): string {
  return `LEFT JOIN matters dm ON dm.origin_request_id = ${requestAlias}.id
          LEFT JOIN tasks ${taskAlias} ON ${taskAlias}.matter_id = dm.id AND ${taskAlias}.task_type = 'request'`;
}
