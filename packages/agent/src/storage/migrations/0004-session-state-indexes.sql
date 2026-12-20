-- Carry forward only certificates valid before this index-only change. The
-- temporary snapshot neither recertifies stale history nor enables a failed writer.
CREATE TEMP TABLE session_state_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE INDEX run_session_order ON run(session_id);
CREATE INDEX execution_session_order ON execution(session_id);
CREATE INDEX execution_compression_model ON execution(session_id,id)
  WHERE kind='model' AND CASE WHEN json_valid(decision_source_json)
    THEN json_extract(decision_source_json,'$.compressionId') END IS NOT NULL;
CREATE INDEX assistant_message_source ON message(session_id,
  CAST(CASE WHEN json_valid(source_json) THEN json_extract(source_json,'$.sourceIds[0]') END AS TEXT))
  WHERE role='assistant';

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM session_state_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM session_state_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM session_state_migration_cookie);
DROP TABLE temp.session_state_migration_cookie;
