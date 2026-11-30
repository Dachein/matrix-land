-- Host-owned plugin admission policy. No provider credentials or plugin data here.
CREATE TABLE admin_plugin_events (
  plugin_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  plugin_version TEXT NOT NULL,
  base_revision INTEGER NOT NULL CHECK (base_revision >= 0),
  actor_user_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (plugin_id, revision),
  UNIQUE (plugin_id, actor_user_id, request_key),
  CHECK (revision = base_revision + 1)
);
CREATE TRIGGER admin_plugin_events_no_update BEFORE UPDATE ON admin_plugin_events
BEGIN SELECT RAISE(ABORT, 'admin_plugin_history_immutable'); END;
CREATE TRIGGER admin_plugin_events_no_delete BEFORE DELETE ON admin_plugin_events
BEGIN SELECT RAISE(ABORT, 'admin_plugin_history_immutable'); END;
