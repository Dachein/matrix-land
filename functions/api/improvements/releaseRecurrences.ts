import type {ReleaseFollowUp} from '../../../src/shared/improvementRelease.ts';

export const recurrenceIndex = `CASE WHEN json_valid(intake_context_json) AND intake_kind='portal' THEN
  CASE WHEN json_extract(intake_context_json,'$.eventKind')='release.recurrence.reported' THEN
    json_extract(intake_context_json,'$.observationId') END END`;

export async function readReleaseRecurrences(db: D1Database, author: string, observationId: string) {
  const limit = 5;
  const {results=[]} = await db.prepare(`SELECT id,title,created_at AS receivedAt,'portal' AS source
    FROM improvement_signals WHERE author_user_id=? AND intake_kind='portal' AND (${recurrenceIndex})=?
      AND EXISTS(SELECT 1 FROM users WHERE id=author_user_id AND status='active')
    ORDER BY created_at DESC,id DESC LIMIT ?`).bind(author,observationId,limit+1).all<ReleaseFollowUp>();
  return {recurrences:results.slice(0,limit),moreRecurrences:results.length>limit};
}
