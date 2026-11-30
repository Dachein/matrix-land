-- User-owned, opt-in collection policy. Changing the policy starts a new window;
-- old queued events are not retroactively collected after enabling again.
CREATE TABLE improvement_intake_policy_events (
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
CREATE TRIGGER improvement_intake_policy_no_update BEFORE UPDATE ON improvement_intake_policy_events
BEGIN SELECT RAISE(ABORT,'improvement_intake_policy_immutable'); END;
CREATE TRIGGER improvement_intake_policy_no_delete BEFORE DELETE ON improvement_intake_policy_events
BEGIN SELECT RAISE(ABORT,'improvement_intake_policy_immutable'); END;
CREATE TABLE improvement_runtime_receipts (
 user_id TEXT NOT NULL REFERENCES users(id),
 mate_id TEXT NOT NULL,
 task_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 signal_id TEXT NOT NULL UNIQUE REFERENCES improvement_signals(id),
 policy_revision INTEGER NOT NULL,
 received_at TEXT NOT NULL,
 PRIMARY KEY(user_id,mate_id,task_id,run_id),
 FOREIGN KEY(user_id,policy_revision) REFERENCES improvement_intake_policy_events(user_id,revision)
);
CREATE TRIGGER improvement_runtime_receipt_no_update BEFORE UPDATE ON improvement_runtime_receipts
BEGIN SELECT RAISE(ABORT,'improvement_runtime_receipt_immutable'); END;
CREATE TRIGGER improvement_runtime_receipt_no_delete BEFORE DELETE ON improvement_runtime_receipts
BEGIN SELECT RAISE(ABORT,'improvement_runtime_receipt_immutable'); END;
