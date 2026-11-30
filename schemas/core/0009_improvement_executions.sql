-- An immutable, explicitly confirmed execution request is separate from its
-- observed Runtime state. A completed run does not accept a delivery.
CREATE TABLE improvement_execution_requests (
 id TEXT PRIMARY KEY,
 signal_id TEXT NOT NULL REFERENCES improvement_signals(id),
 task_id TEXT NOT NULL REFERENCES improvement_tasks(id),
 author_user_id TEXT NOT NULL REFERENCES users(id),
 attempt INTEGER NOT NULL CHECK(attempt BETWEEN 1 AND 1000),
 mate_id TEXT NOT NULL,
 release_id TEXT NOT NULL,
 input_json TEXT NOT NULL,
 instruction TEXT NOT NULL,
 request_key TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(task_id,attempt),
 UNIQUE(author_user_id,request_key)
);
CREATE TABLE improvement_execution_dispatch (
 execution_id TEXT PRIMARY KEY REFERENCES improvement_execution_requests(id),
 runtime_task_id TEXT,
 terminal_status TEXT CHECK(terminal_status IN ('completed','failed','cancelled')),
 settled_at TEXT,
 updated_at TEXT NOT NULL,
 CHECK((terminal_status IS NULL) = (settled_at IS NULL))
);
CREATE TABLE improvement_execution_events (
 id TEXT PRIMARY KEY,
 execution_id TEXT NOT NULL REFERENCES improvement_execution_requests(id),
 kind TEXT NOT NULL CHECK(kind IN ('admitted','settled')),
 payload_json TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(execution_id,kind)
);
CREATE INDEX improvement_execution_history ON improvement_execution_requests(task_id,attempt DESC);
CREATE TRIGGER improvement_execution_request_immutable_update BEFORE UPDATE ON improvement_execution_requests
BEGIN SELECT RAISE(ABORT,'improvement_execution_immutable'); END;
CREATE TRIGGER improvement_execution_request_immutable_delete BEFORE DELETE ON improvement_execution_requests
BEGIN SELECT RAISE(ABORT,'improvement_execution_immutable'); END;
CREATE TRIGGER improvement_execution_event_immutable_update BEFORE UPDATE ON improvement_execution_events
BEGIN SELECT RAISE(ABORT,'improvement_execution_immutable'); END;
CREATE TRIGGER improvement_execution_event_immutable_delete BEFORE DELETE ON improvement_execution_events
BEGIN SELECT RAISE(ABORT,'improvement_execution_immutable'); END;
-- Reservations prevent a merge/start race even before Runtime returns an ID.
CREATE TRIGGER improvement_execution_merge_guard BEFORE INSERT ON improvement_merges
WHEN EXISTS (
 SELECT 1 FROM improvement_execution_requests r
 JOIN improvement_execution_dispatch d ON d.execution_id=r.id
 WHERE d.settled_at IS NULL AND (
  r.signal_id=NEW.source_signal_id OR r.signal_id IN (
   SELECT source_signal_id FROM improvement_merges WHERE target_signal_id=NEW.source_signal_id
  )
 )
)
BEGIN SELECT RAISE(ABORT,'improvement_execution_active'); END;
