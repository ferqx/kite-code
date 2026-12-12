CREATE TEMP TABLE turn_context_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE TABLE turn_context_estimate (
  run_id TEXT PRIMARY KEY REFERENCES run(id),
  execution_id TEXT NOT NULL UNIQUE REFERENCES execution(id),
  estimate_json TEXT NOT NULL CHECK(json_valid(estimate_json))
);
CREATE INDEX change_event_session_cursor ON change_event(scope_session_id,cursor);

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM turn_context_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM turn_context_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM turn_context_migration_cookie);
DROP TABLE temp.turn_context_migration_cookie;
