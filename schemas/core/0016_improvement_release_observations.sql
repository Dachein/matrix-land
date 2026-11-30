-- Private observations link a human acceptance to a published Apps deployment.
CREATE TABLE improvement_release_observations (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES improvement_tasks(id),
  acceptance_id TEXT NOT NULL REFERENCES improvement_delivery_events(id),
  author_user_id TEXT NOT NULL REFERENCES users(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  request_key TEXT NOT NULL,
  input_json TEXT NOT NULL,
  release_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (task_id, revision),
  UNIQUE (author_user_id, request_key)
);

CREATE TRIGGER improvement_release_observations_no_update
BEFORE UPDATE ON improvement_release_observations
BEGIN SELECT RAISE(ABORT, 'improvement_release_observation_immutable'); END;

CREATE TRIGGER improvement_release_observations_no_delete
BEFORE DELETE ON improvement_release_observations
BEGIN SELECT RAISE(ABORT, 'improvement_release_observation_immutable'); END;
