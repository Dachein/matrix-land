-- No task text, model output or credentials enter this delivery queue.
CREATE TABLE mate_improvement_outbox (
 id INTEGER PRIMARY KEY,
 mate_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 runtime_mode TEXT NOT NULL DEFAULT 'live' CHECK(runtime_mode='live'),
 task_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 created_at TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','recorded','ignored','expired')),
 attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt_at INTEGER NOT NULL DEFAULT 0,
 lease_token TEXT,
 lease_until INTEGER NOT NULL DEFAULT 0,
 last_error TEXT,
 settled_at TEXT,
 UNIQUE(mate_id,user_id,task_id,run_id),
 FOREIGN KEY(mate_id,user_id,runtime_mode,task_id,run_id)
  REFERENCES mate_task_runs(mate_id,user_id,runtime_mode,task_id,id) ON DELETE CASCADE
);
CREATE INDEX mate_improvement_outbox_due ON mate_improvement_outbox(state,next_attempt_at,lease_until,id);
CREATE TRIGGER mate_failed_run_feedback_update AFTER UPDATE OF status ON mate_task_runs
WHEN NEW.runtime_mode='live' AND NEW.status='failed' AND OLD.status<>'failed' AND NEW.completed_at IS NOT NULL
BEGIN
 INSERT INTO mate_improvement_outbox(mate_id,user_id,task_id,run_id,created_at)
 VALUES(NEW.mate_id,NEW.user_id,NEW.task_id,NEW.id,NEW.completed_at) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER mate_failed_run_feedback_insert AFTER INSERT ON mate_task_runs
WHEN NEW.runtime_mode='live' AND NEW.status='failed' AND NEW.completed_at IS NOT NULL
BEGIN
 INSERT INTO mate_improvement_outbox(mate_id,user_id,task_id,run_id,created_at)
 VALUES(NEW.mate_id,NEW.user_id,NEW.task_id,NEW.id,NEW.completed_at) ON CONFLICT DO NOTHING;
END;
