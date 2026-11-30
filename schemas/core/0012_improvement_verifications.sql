-- Human-confirmed expectations, candidate bundles and platform observations are
-- separate immutable records. Composite references cannot cross task/owner.
CREATE UNIQUE INDEX improvement_tasks_verification_identity
 ON improvement_tasks(id, signal_id, author_user_id);
CREATE TABLE improvement_verification_suites (
 id TEXT PRIMARY KEY,
 task_id TEXT NOT NULL,
 signal_id TEXT NOT NULL,
 author_user_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 1000),
 request_key TEXT NOT NULL,
 input_json TEXT NOT NULL,
 sha256 TEXT NOT NULL CHECK(length(sha256)=64),
 created_at TEXT NOT NULL,
 FOREIGN KEY(task_id,signal_id,author_user_id) REFERENCES improvement_tasks(id,signal_id,author_user_id),
 UNIQUE(task_id,revision), UNIQUE(author_user_id,request_key),
 UNIQUE(id,task_id,author_user_id)
);
CREATE TABLE improvement_verification_candidates (
 id TEXT PRIMARY KEY,
 task_id TEXT NOT NULL,
 signal_id TEXT NOT NULL,
 author_user_id TEXT NOT NULL,
 request_key TEXT NOT NULL,
 input_json TEXT NOT NULL,
 sha256 TEXT NOT NULL CHECK(length(sha256)=64),
 summary TEXT NOT NULL,
 actor_kind TEXT NOT NULL CHECK(actor_kind IN ('portal','mcp','runtime')),
 actor_context_json TEXT NOT NULL,
 created_at TEXT NOT NULL,
 FOREIGN KEY(task_id,signal_id,author_user_id) REFERENCES improvement_tasks(id,signal_id,author_user_id),
 UNIQUE(author_user_id,request_key), UNIQUE(id,task_id,author_user_id)
);
CREATE TABLE improvement_verification_requests (
 id TEXT PRIMARY KEY,
 task_id TEXT NOT NULL,
 signal_id TEXT NOT NULL,
 author_user_id TEXT NOT NULL,
 suite_id TEXT NOT NULL,
 candidate_id TEXT NOT NULL,
 request_key TEXT NOT NULL,
 created_at TEXT NOT NULL,
 expires_at TEXT NOT NULL CHECK(expires_at>created_at),
 FOREIGN KEY(task_id,signal_id,author_user_id) REFERENCES improvement_tasks(id,signal_id,author_user_id),
 FOREIGN KEY(suite_id,task_id,author_user_id) REFERENCES improvement_verification_suites(id,task_id,author_user_id),
 FOREIGN KEY(candidate_id,task_id,author_user_id) REFERENCES improvement_verification_candidates(id,task_id,author_user_id),
 UNIQUE(author_user_id,request_key)
);
CREATE TABLE improvement_verification_leases (
 request_id TEXT PRIMARY KEY REFERENCES improvement_verification_requests(id),
 token TEXT NOT NULL,
 lease_until TEXT NOT NULL,
 attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 3)
);
CREATE TABLE improvement_verification_results (
 request_id TEXT PRIMARY KEY REFERENCES improvement_verification_requests(id),
 result_json TEXT NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('passed','failed')),
 finished_at TEXT NOT NULL
);
CREATE INDEX improvement_verification_candidates_history ON improvement_verification_candidates(task_id,created_at DESC,id DESC);
CREATE INDEX improvement_verification_requests_history ON improvement_verification_requests(task_id,created_at DESC,id DESC);
CREATE INDEX improvement_verification_user_quota ON improvement_verification_requests(author_user_id,created_at);
CREATE TRIGGER improvement_verification_suites_immutable_update BEFORE UPDATE ON improvement_verification_suites
BEGIN SELECT RAISE(ABORT,'improvement_verification_immutable'); END;
CREATE TRIGGER improvement_verification_suites_immutable_delete BEFORE DELETE ON improvement_verification_suites
BEGIN SELECT RAISE(ABORT,'improvement_verification_immutable'); END;
CREATE TRIGGER improvement_verification_candidates_immutable_update BEFORE UPDATE ON improvement_verification_candidates
BEGIN SELECT RAISE(ABORT,'improvement_verification_immutable'); END;
CREATE TRIGGER improvement_verification_candidates_immutable_delete BEFORE DELETE ON improvement_verification_candidates
BEGIN SELECT RAISE(ABORT,'improvement_verification_immutable'); END;
CREATE TRIGGER improvement_verification_requests_immutable_update BEFORE UPDATE ON improvement_verification_requests
BEGIN SELECT RAISE(ABORT,'improvement_verification_immutable'); END;
CREATE TRIGGER improvement_verification_requests_immutable_delete BEFORE DELETE ON improvement_verification_requests
BEGIN SELECT RAISE(ABORT,'improvement_verification_immutable'); END;
CREATE TRIGGER improvement_verification_results_immutable_update BEFORE UPDATE ON improvement_verification_results
BEGIN SELECT RAISE(ABORT,'improvement_verification_immutable'); END;
CREATE TRIGGER improvement_verification_results_immutable_delete BEFORE DELETE ON improvement_verification_results
BEGIN SELECT RAISE(ABORT,'improvement_verification_immutable'); END;
-- Compare canonical UTC timestamps from the service to the database clock.
-- Expired reservations cannot permanently block merging an abandoned task.
CREATE TRIGGER improvement_verification_merge_guard BEFORE INSERT ON improvement_merges
WHEN EXISTS (
 SELECT 1 FROM improvement_verification_requests r
 WHERE r.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
 AND NOT EXISTS(SELECT 1 FROM improvement_verification_results v WHERE v.request_id=r.id)
 AND (r.signal_id=NEW.source_signal_id OR r.signal_id IN (
  SELECT source_signal_id FROM improvement_merges WHERE target_signal_id=NEW.source_signal_id
 ))
)
BEGIN SELECT RAISE(ABORT,'improvement_verification_active'); END;
