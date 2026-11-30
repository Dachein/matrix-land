ALTER TABLE improvement_signals ADD COLUMN intake_kind TEXT NOT NULL DEFAULT 'portal' CHECK(intake_kind IN ('portal','mcp','runtime'));
ALTER TABLE improvement_signals ADD COLUMN intake_context_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE improvement_events ADD COLUMN actor_kind TEXT NOT NULL DEFAULT 'portal';
ALTER TABLE improvement_events ADD COLUMN actor_context_json TEXT NOT NULL DEFAULT '{}';
-- Bound only after an authenticated Portal session resolves its local user.
CREATE TABLE IF NOT EXISTS improvement_auth_subjects (
 auth_subject TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id),
 created_at TEXT NOT NULL
);
-- canonical target may change when whole groups are consolidated. The original
-- target and original reason remain immutable provenance for every merge.
CREATE TABLE IF NOT EXISTS improvement_merges (
 id TEXT PRIMARY KEY,
 source_signal_id TEXT NOT NULL UNIQUE REFERENCES improvement_signals(id),
 target_signal_id TEXT NOT NULL REFERENCES improvement_signals(id),
 original_target_id TEXT NOT NULL REFERENCES improvement_signals(id),
 author_user_id TEXT NOT NULL REFERENCES users(id),
 reason TEXT NOT NULL,
 actor_kind TEXT NOT NULL DEFAULT 'portal',
 actor_context_json TEXT NOT NULL DEFAULT '{}',
 created_at TEXT NOT NULL,
 CHECK(source_signal_id != target_signal_id)
);
CREATE INDEX IF NOT EXISTS improvement_merges_target ON improvement_merges(target_signal_id,created_at,id);
