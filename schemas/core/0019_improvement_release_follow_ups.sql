CREATE INDEX improvement_signals_app_follow_ups
ON improvement_signals(author_user_id, subject_id, created_at DESC, id DESC)
WHERE subject_type='app';
