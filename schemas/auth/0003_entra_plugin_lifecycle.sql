CREATE TABLE auth_identity_plugin_events (
 id TEXT NOT NULL UNIQUE,
 revision INTEGER PRIMARY KEY CHECK (revision > 0),
 enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
 plugin_version TEXT NOT NULL,
 base_revision INTEGER NOT NULL CHECK (base_revision >= 0),
 actor_user_id TEXT NOT NULL,
 request_key TEXT NOT NULL,
 reason TEXT NOT NULL,
 created_at TEXT NOT NULL,
 UNIQUE(actor_user_id,request_key),
 CHECK (revision=base_revision+1)
);
CREATE TRIGGER auth_identity_plugin_no_update BEFORE UPDATE ON auth_identity_plugin_events
BEGIN SELECT RAISE(ABORT,'identity_plugin_history_immutable'); END;
CREATE TRIGGER auth_identity_plugin_no_delete BEFORE DELETE ON auth_identity_plugin_events
BEGIN SELECT RAISE(ABORT,'identity_plugin_history_immutable'); END;
