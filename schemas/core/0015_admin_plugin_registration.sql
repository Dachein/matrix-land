-- Existing events describe installed packages. Keep their enable/disable history.
ALTER TABLE admin_plugin_events ADD COLUMN installed INTEGER NOT NULL DEFAULT 1
  CHECK (installed IN (0, 1) AND (installed = 1 OR enabled = 0));
ALTER TABLE admin_plugin_events ADD COLUMN operation TEXT NOT NULL DEFAULT 'toggle'
  CHECK (
    (operation = 'toggle' AND installed = 1)
    OR (operation = 'install' AND installed = 1 AND enabled = 0)
    OR (operation = 'remove' AND installed = 0 AND enabled = 0)
  );

-- An older host may still send a toggle during a rollout or rollback.
CREATE TRIGGER admin_plugin_events_toggle_requires_installation
BEFORE INSERT ON admin_plugin_events
WHEN NEW.operation = 'toggle' AND (
  SELECT installed FROM admin_plugin_events WHERE plugin_id = NEW.plugin_id ORDER BY revision DESC LIMIT 1
) = 0
BEGIN SELECT RAISE(ABORT, 'admin_plugin_not_installed'); END;
