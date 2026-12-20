CREATE TEMP TABLE trajectory_evidence_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE TABLE trajectory_evidence (
  cursor INTEGER PRIMARY KEY REFERENCES change_event(cursor) ON DELETE CASCADE,
  raw_bytes INTEGER NOT NULL,
  compressed BLOB NOT NULL
);

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM trajectory_evidence_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM trajectory_evidence_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM trajectory_evidence_migration_cookie);
DROP TABLE temp.trajectory_evidence_migration_cookie;
