-- Additive private storage. No event is rewritten by schema upgrade.
CREATE TEMP TABLE approval_archive_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;
CREATE TABLE approval_input_archive (
  hash TEXT PRIMARY KEY,
  raw_bytes INTEGER NOT NULL CHECK(raw_bytes BETWEEN 4096 AND 8388608),
  compressed BLOB NOT NULL CHECK(typeof(compressed)='blob' AND length(compressed) BETWEEN 1 AND raw_bytes)
) WITHOUT ROWID;
CREATE TABLE approval_input_archive_link (
  cursor INTEGER PRIMARY KEY REFERENCES change_event(cursor) ON DELETE CASCADE,
  hash TEXT NOT NULL REFERENCES approval_input_archive(hash),
  fact_hash TEXT NOT NULL
);
CREATE INDEX approval_input_archive_reference ON approval_input_archive_link(hash);
CREATE TRIGGER approval_input_archive_drop_orphan AFTER DELETE ON approval_input_archive_link
BEGIN
  DELETE FROM approval_input_archive WHERE hash=OLD.hash
    AND NOT EXISTS(SELECT 1 FROM approval_input_archive_link WHERE hash=OLD.hash);
END;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM approval_archive_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM approval_archive_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM approval_archive_migration_cookie);
DROP TABLE temp.approval_archive_migration_cookie;
