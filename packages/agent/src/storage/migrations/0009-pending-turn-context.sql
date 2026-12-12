CREATE TEMP TABLE pending_turn_context_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE TABLE pending_turn_context (
  run_id TEXT PRIMARY KEY REFERENCES run(id),
  execution_id TEXT NOT NULL UNIQUE REFERENCES execution(id),
  selection_id TEXT NOT NULL,
  initial_selection INTEGER NOT NULL CHECK(initial_selection IN (0,1)),
  upper_seq INTEGER NOT NULL,
  snapshot_cursor INTEGER NOT NULL UNIQUE
);
CREATE INDEX blob_ref_model_output ON blob_ref(owner_id,session_id,subject_id,origin_store_id)
  WHERE owner_kind='execution' AND media_type='application/vnd.kite.model-output+json';

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM pending_turn_context_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM pending_turn_context_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM pending_turn_context_migration_cookie);
DROP TABLE temp.pending_turn_context_migration_cookie;
