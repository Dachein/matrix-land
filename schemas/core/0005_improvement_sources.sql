-- A source belongs to one private improvement per reporter. Source content is
-- only returned after rechecking access using the originating service.
CREATE TABLE IF NOT EXISTS improvement_sources (
 id TEXT PRIMARY KEY,
 signal_id TEXT NOT NULL REFERENCES improvement_signals(id),
 author_user_id TEXT NOT NULL REFERENCES users(id),
 kind TEXT NOT NULL CHECK(kind IN ('forum_topic','agent_run')),
 reference_json TEXT NOT NULL,
 snapshot_json TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(author_user_id, kind, reference_json)
);
CREATE INDEX IF NOT EXISTS improvement_sources_signal ON improvement_sources(signal_id, created_at, id);
