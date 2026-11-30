import { workspaceModulesFromEnv } from '../../../src/shared/workspaceModules.ts';

/**
 * Append to the batch that inserts the forum topic. The latest opt-in and
 * active author are checked in that same transaction, after the topic insert.
 */
export function appendForumImprovementIntake(
  statements: D1PreparedStatement[],
  db: D1Database,
  env: {WORKSPACE_MODULES_JSON?: string},
  topic: {id: string; type?: string; anonymous?: boolean; authSubject?: string}
) {
  if (topic.anonymous || (topic.type !== 'help' && topic.type !== 'idea')) return;
  if (!workspaceModulesFromEnv(env).includes('discussions')) return;

  const signalId = crypto.randomUUID();
  const reference = JSON.stringify({kind:'forum_topic',topicId:topic.id});
  statements.push(
    db.prepare(`INSERT INTO improvement_signals
      (id,author_user_id,request_key,title,description,subject_type,subject_id,created_at,intake_kind,intake_context_json)
      SELECT ?,t.author_user_id,?,
        CASE WHEN p.locale='zh-CN' THEN
          CASE t.topic_type WHEN 'idea' THEN '论坛改进建议' ELSE '论坛求助反馈' END
        ELSE
          CASE t.topic_type WHEN 'idea' THEN 'Forum improvement idea' ELSE 'Forum help request' END
        END,
        CASE WHEN p.locale='zh-CN' THEN '查看关联的论坛原帖，再决定是否起草改进任务。'
        ELSE 'Review the linked discussion before drafting an improvement task.' END,
        'workspace','current',strftime('%Y-%m-%dT%H:%M:%fZ','now'),
        CASE t.source WHEN 'mcp' THEN 'mcp' ELSE 'portal' END,
        json_object('eventKind','forum.feedback.created','topicId',t.id,'policyRevision',p.revision)
      FROM forum_topics t
      JOIN users u ON u.id=t.author_user_id AND u.status='active'
      JOIN improvement_forum_intake_policy_events p ON p.user_id=t.author_user_id
        AND p.revision=(SELECT MAX(revision) FROM improvement_forum_intake_policy_events WHERE user_id=t.author_user_id)
      WHERE t.id=? AND t.status='open' AND t.is_anonymous=0 AND t.topic_type IN ('help','idea')
        AND p.enabled=1
        AND t.author_user_id=COALESCE(
          (SELECT user_id FROM improvement_auth_subjects WHERE auth_subject=?),?,t.author_user_id
        )
        AND NOT EXISTS(SELECT 1 FROM improvement_sources
          WHERE author_user_id=t.author_user_id AND kind='forum_topic' AND reference_json=?)
      ON CONFLICT(author_user_id,request_key) DO NOTHING`).bind(
        signalId,'forum-event.'+topic.id,topic.id,topic.authSubject??null,topic.authSubject??null,reference
      ),
    db.prepare(`INSERT INTO improvement_events
      (id,signal_id,actor_user_id,kind,created_at,actor_kind,actor_context_json)
      SELECT ?,id,author_user_id,'signal.received',created_at,intake_kind,intake_context_json
      FROM improvement_signals WHERE id=?`).bind(crypto.randomUUID(),signalId),
    db.prepare(`INSERT INTO improvement_sources
      (id,signal_id,author_user_id,kind,reference_json,snapshot_json,created_at)
      SELECT ?,id,author_user_id,'forum_topic',?,?,created_at
      FROM improvement_signals WHERE id=?`).bind(
        crypto.randomUUID(),reference,JSON.stringify({projection:'live_forum_topic'}),signalId
      )
  );
}
