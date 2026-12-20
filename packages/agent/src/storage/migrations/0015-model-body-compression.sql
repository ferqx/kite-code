CREATE TEMP TABLE model_body_compression_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

-- NULL denotes uncompressed text or binary. Existing parts need no rewrite.
ALTER TABLE model_body_part ADD COLUMN raw_size INTEGER;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM model_body_compression_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM model_body_compression_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM model_body_compression_migration_cookie);
DROP TABLE temp.model_body_compression_migration_cookie;
