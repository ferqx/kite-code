CREATE TEMP TABLE session_project_instructions_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE TABLE session_project_instructions (
  session_id TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  sources_json TEXT NOT NULL CHECK (json_valid(sources_json) AND json_type(sources_json) = 'array')
);

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM session_project_instructions_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM session_project_instructions_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM session_project_instructions_migration_cookie);
DROP TABLE temp.session_project_instructions_migration_cookie;
