-- Index distinct version pairs from the immutable contract definitions.
CREATE TABLE ontology_model_dependencies (
  target_model_key TEXT NOT NULL,
  target_version INTEGER NOT NULL,
  source_model_key TEXT NOT NULL,
  source_version INTEGER NOT NULL,
  PRIMARY KEY(target_model_key,target_version,source_model_key,source_version),
  FOREIGN KEY(target_model_key,target_version) REFERENCES ontology_versions(model_key,version),
  FOREIGN KEY(source_model_key,source_version) REFERENCES ontology_versions(model_key,version)
);

INSERT INTO ontology_model_dependencies(target_model_key,target_version,source_model_key,source_version)
SELECT DISTINCT json_extract(relation.value,'$.targetModel.key'),
       json_extract(relation.value,'$.targetModel.version'), version.model_key, version.version
FROM ontology_versions AS version, json_each(version.definition_json,'$.relations') AS relation
WHERE json_type(relation.value,'$.targetModel')='object';

CREATE TRIGGER ontology_version_index_dependencies AFTER INSERT ON ontology_versions
BEGIN
  INSERT INTO ontology_model_dependencies(target_model_key,target_version,source_model_key,source_version)
  SELECT DISTINCT json_extract(relation.value,'$.targetModel.key'),
         json_extract(relation.value,'$.targetModel.version'), NEW.model_key, NEW.version
  FROM json_each(NEW.definition_json,'$.relations') AS relation
  WHERE json_type(relation.value,'$.targetModel')='object';
END;

CREATE TRIGGER ontology_dependencies_immutable_update BEFORE UPDATE ON ontology_model_dependencies
BEGIN SELECT RAISE(ABORT,'ontology_dependency_immutable'); END;

CREATE TRIGGER ontology_dependencies_immutable_delete BEFORE DELETE ON ontology_model_dependencies
BEGIN SELECT RAISE(ABORT,'ontology_dependency_immutable'); END;
