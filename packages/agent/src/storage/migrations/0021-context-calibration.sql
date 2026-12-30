CREATE TEMP TABLE calibration_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE TABLE context_calibration (
  profile_digest TEXT PRIMARY KEY NOT NULL,
  state_json TEXT NOT NULL,
  checksum TEXT NOT NULL
) WITHOUT ROWID;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM calibration_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM calibration_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM calibration_migration_cookie);
DROP TABLE temp.calibration_migration_cookie;
