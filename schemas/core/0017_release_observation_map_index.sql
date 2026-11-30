-- Resolve observations for an exact production deployment without scanning unrelated feedback.
CREATE INDEX improvement_release_observations_version_lookup
ON improvement_release_observations (
  author_user_id,
  json_extract(release_json, '$.appId'),
  json_extract(release_json, '$.deploymentId'),
  created_at DESC,
  id DESC
);
