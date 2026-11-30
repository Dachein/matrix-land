CREATE TABLE ontology_models (
  key TEXT PRIMARY KEY,
  source_app_ref TEXT NOT NULL,
  current_version INTEGER NOT NULL DEFAULT 0 CHECK(current_version >= 0),
  label TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE ontology_versions (
  id TEXT PRIMARY KEY,
  model_key TEXT NOT NULL REFERENCES ontology_models(key),
  version INTEGER NOT NULL CHECK(version > 0),
  definition_json TEXT NOT NULL,
  digest TEXT NOT NULL,
  change_note TEXT NOT NULL,
  actor_user_id TEXT NOT NULL REFERENCES users(id),
  request_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(model_key,version),
  UNIQUE(actor_user_id,request_key)
);
CREATE INDEX idx_ontology_source ON ontology_models(source_app_ref,key);
CREATE TRIGGER ontology_versions_immutable_update BEFORE UPDATE ON ontology_versions BEGIN SELECT RAISE(ABORT,'ontology_version_immutable'); END;
CREATE TRIGGER ontology_versions_immutable_delete BEFORE DELETE ON ontology_versions BEGIN SELECT RAISE(ABORT,'ontology_version_immutable'); END;
