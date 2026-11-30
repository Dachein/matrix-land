-- Recurrences are Portal submissions with a server-written observation coordinate.
CREATE INDEX improvement_signals_release_recurrences
ON improvement_signals(author_user_id,
 CASE WHEN json_valid(intake_context_json) AND intake_kind='portal' THEN
   CASE WHEN json_extract(intake_context_json,'$.eventKind')='release.recurrence.reported' THEN
     json_extract(intake_context_json,'$.observationId') END END,
 created_at DESC, id DESC)
WHERE intake_kind='portal';
