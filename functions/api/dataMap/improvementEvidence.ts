import {objectRef, type ImprovementEvidenceKind, type MapObject} from '../../../src/shared/dataMap.ts';
import {HttpError} from '../http.ts';

type EventKind = 'improvement_delivery' | 'improvement_acceptance';
type EventRow = {
  id: string; taskId: string; signalId: string; deliveryId: string; revision: number;
  createdAt: string; status: 'submitted' | 'accepted'; verificationId: string | null; digest: string | null;
  submittedVerificationId: string | null; submittedDigest: string | null;
  executionId: string | null; executionRun: string | null;
};
type VerificationRow = {
  id: string; signalId: string; taskId: string; revision: number; suiteId: string;
  status: 'passed' | 'failed'; createdAt: string; digest: string;
};

const eventOwnership = `FROM improvement_delivery_events e
  JOIN improvement_tasks t ON t.id=e.task_id AND t.signal_id=e.signal_id AND t.author_user_id=e.author_user_id
  JOIN improvement_signals s ON s.id=t.signal_id AND s.author_user_id=t.author_user_id
  JOIN users u ON u.id=t.author_user_id AND u.status='active'`;

function evidenceNode(kind: ImprovementEvidenceKind, row: EventRow | VerificationRow): MapObject {
  return {
    ref: objectRef({kind, id:row.id}), kind,
    title: kind === 'improvement_verification' ? `v${row.revision} · ${row.id.slice(0,8)}` : `#${row.revision}`,
    status:row.status, source:'core', observedAt:row.createdAt
  };
}

export function improvementEvidenceSource(db: D1Database, userId: string) {
  async function verification(id: string) {
    const row = await db.prepare(`SELECT r.id, r.task_id AS taskId, r.signal_id AS signalId,
      s.id AS suiteId, s.revision, v.outcome AS status, v.finished_at AS createdAt, c.sha256 AS digest
      FROM improvement_verification_requests r
      JOIN improvement_tasks t ON t.id=r.task_id AND t.signal_id=r.signal_id AND t.author_user_id=r.author_user_id
      JOIN improvement_signals f ON f.id=t.signal_id AND f.author_user_id=t.author_user_id
      JOIN users u ON u.id=r.author_user_id AND u.status='active'
      JOIN improvement_verification_suites s ON s.id=r.suite_id AND s.task_id=r.task_id AND s.author_user_id=r.author_user_id
      JOIN improvement_verification_candidates c ON c.id=r.candidate_id AND c.task_id=r.task_id AND c.author_user_id=r.author_user_id
      JOIN improvement_verification_results v ON v.request_id=r.id
      WHERE r.id=? AND r.author_user_id=?`).bind(id,userId).first<VerificationRow>();
    if (!row) throw new HttpError(404,'data_map_object_not_found');
    return {row, node:evidenceNode('improvement_verification',row)};
  }

  return {
    verification,
    async event(kind: EventKind, id: string) {
      const acceptance = kind === 'improvement_acceptance';
      const row = await db.prepare(`SELECT e.id, e.task_id AS taskId, e.signal_id AS signalId,
        e.delivery_id AS deliveryId, e.revision, e.created_at AS createdAt, e.kind AS status,
        json_extract(e.payload_json, ?) AS verificationId, json_extract(e.payload_json, ?) AS digest,
        json_extract(d.payload_json, '$.report.verification.requestId') AS submittedVerificationId,
        json_extract(d.payload_json, '$.report.verification.candidateSha256') AS submittedDigest,
        json_extract(d.payload_json, '$.report.executionId') AS executionId,
        json_extract(d.payload_json, '$.report.run') AS executionRun
        ${eventOwnership}
        JOIN improvement_delivery_events d ON d.id=e.delivery_id AND d.kind='submitted'
          AND d.task_id=e.task_id AND d.signal_id=e.signal_id AND d.author_user_id=e.author_user_id
        WHERE e.id=? AND e.author_user_id=? AND e.kind=?
          AND ((e.kind='submitted' AND d.id=e.id) OR (e.kind='accepted' AND d.revision<e.revision
            AND e.actor_kind='portal' AND json_type(e.payload_json,'$.confirmed')='true'))`)
        .bind(acceptance ? '$.verifiedVerification.requestId' : '$.report.verification.requestId',
          acceptance ? '$.verifiedVerification.candidate.sha256' : '$.report.verification.candidateSha256',
          id,userId,acceptance ? 'accepted' : 'submitted').first<EventRow>();
      if (!row) throw new HttpError(404,'data_map_object_not_found');
      return {row, node:evidenceNode(kind,row)};
    },
    async latest(taskId: string) {
      return db.prepare(`SELECT e.id, e.kind, e.delivery_id AS deliveryId ${eventOwnership}
        WHERE e.task_id=? AND e.author_user_id=? ORDER BY e.revision DESC LIMIT 1`)
        .bind(taskId,userId).first<{id:string;kind:string;deliveryId:string}>();
    },
    async referencedVerification(event: EventRow) {
      if (event.verificationId!==event.submittedVerificationId||event.digest!==event.submittedDigest) {
        throw new HttpError(502,'data_map_evidence_invalid');
      }
      if (event.verificationId === null && event.digest === null) return null;
      if (!event.verificationId || !event.digest) throw new HttpError(502,'data_map_evidence_invalid');
      const result = await verification(event.verificationId);
      if (result.row.taskId !== event.taskId || result.row.signalId !== event.signalId || result.row.digest !== event.digest ||
        (event.status === 'accepted' && result.row.status !== 'passed')) throw new HttpError(502,'data_map_evidence_invalid');
      return result.node;
    }
  };
}
