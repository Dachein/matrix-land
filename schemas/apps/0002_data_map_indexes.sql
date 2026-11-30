CREATE INDEX IF NOT EXISTS idx_apps_map_org_id ON apps_apps(org_id,id);
CREATE INDEX IF NOT EXISTS idx_mates_map_owner_id ON apps_mates(org_id,owner_user_id,id);
CREATE INDEX IF NOT EXISTS idx_app_versions_map_id ON apps_deployments(app_id,id);
CREATE INDEX IF NOT EXISTS idx_mate_versions_map_id ON apps_mate_releases(mate_id,id);
