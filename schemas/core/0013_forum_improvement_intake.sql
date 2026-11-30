CREATE TABLE improvement_forum_intake_policy_events (
 user_id TEXT NOT NULL REFERENCES users(id),
 revision INTEGER NOT NULL CHECK(revision>0),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 locale TEXT NOT NULL CHECK(locale IN ('en','zh-CN')),
 request_key TEXT NOT NULL,
 base_revision INTEGER NOT NULL CHECK(base_revision>=0),
 created_at TEXT NOT NULL,
 PRIMARY KEY(user_id,revision),
 UNIQUE(user_id,request_key),
 CHECK(revision=base_revision+1)
);

CREATE TRIGGER improvement_forum_intake_policy_no_update
BEFORE UPDATE ON improvement_forum_intake_policy_events
BEGIN SELECT RAISE(ABORT,'improvement_forum_intake_policy_immutable'); END;

CREATE TRIGGER improvement_forum_intake_policy_no_delete
BEFORE DELETE ON improvement_forum_intake_policy_events
BEGIN SELECT RAISE(ABORT,'improvement_forum_intake_policy_immutable'); END;
