CREATE INDEX idx_knowledge_objects_map_children
  ON knowledge_objects(namespace_id, parent_path, id) WHERE deleted_at IS NULL;
