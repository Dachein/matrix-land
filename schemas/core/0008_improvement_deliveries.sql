-- Append-only delivery and human review history. These events do not execute code.
CREATE TABLE improvement_delivery_events (
 id TEXT PRIMARY KEY,
 signal_id TEXT NOT NULL REFERENCES improvement_signals(id),
 task_id TEXT NOT NULL REFERENCES improvement_tasks(id),
 author_user_id TEXT NOT NULL REFERENCES users(id),
 revision INTEGER NOT NULL CHECK(revision > 0),
 kind TEXT NOT NULL CHECK(kind IN ('submitted','accepted','rejected','reopened')),
 delivery_id TEXT NOT NULL REFERENCES improvement_delivery_events(id),
 payload_json TEXT NOT NULL,
 input_json TEXT NOT NULL,
 request_key TEXT NOT NULL,
 actor_kind TEXT NOT NULL CHECK(actor_kind IN ('portal','mcp','runtime')),
 actor_context_json TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(task_id,revision),
 UNIQUE(author_user_id,request_key)
);
CREATE INDEX improvement_delivery_history ON improvement_delivery_events(signal_id,revision DESC);
CREATE TRIGGER improvement_delivery_immutable_update BEFORE UPDATE ON improvement_delivery_events
BEGIN SELECT RAISE(ABORT,'improvement_delivery_immutable'); END;
CREATE TRIGGER improvement_delivery_immutable_delete BEFORE DELETE ON improvement_delivery_events
BEGIN SELECT RAISE(ABORT,'improvement_delivery_immutable'); END;
