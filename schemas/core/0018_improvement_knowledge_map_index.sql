CREATE INDEX improvement_signals_author_knowledge_subject
  ON improvement_signals(author_user_id, subject_id, created_at DESC, id DESC) WHERE subject_type='knowledge';
