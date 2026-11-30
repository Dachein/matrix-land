-- Private feedback intake and draft tasks. Execution requires a later runtime integration.
CREATE TABLE IF NOT EXISTS improvement_signals (
 id TEXT PRIMARY KEY,
 author_user_id TEXT NOT NULL REFERENCES users(id),
 request_key TEXT NOT NULL,
 title TEXT NOT NULL,
 description TEXT NOT NULL,
 subject_type TEXT NOT NULL CHECK(subject_type IN ('workspace','app','knowledge','agent')),
 subject_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received','proposed')),
 created_at TEXT NOT NULL,
 UNIQUE(author_user_id, request_key)
);
CREATE INDEX IF NOT EXISTS improvement_signals_author_created ON improvement_signals(author_user_id, created_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS improvement_tasks (
 id TEXT PRIMARY KEY,
 signal_id TEXT NOT NULL UNIQUE REFERENCES improvement_signals(id),
 author_user_id TEXT NOT NULL REFERENCES users(id),
 objective TEXT NOT NULL,
 acceptance_criteria TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status = 'draft'),
 created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS improvement_events (
 id TEXT PRIMARY KEY,
 signal_id TEXT NOT NULL REFERENCES improvement_signals(id),
 actor_user_id TEXT NOT NULL REFERENCES users(id),
 kind TEXT NOT NULL CHECK(kind IN ('signal.received','task.proposed')),
 created_at TEXT NOT NULL,
 UNIQUE(signal_id, kind)
);
