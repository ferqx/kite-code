CREATE TEMP TABLE request_body_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE TABLE request_link (
  command_id TEXT REFERENCES command(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  execution_id TEXT REFERENCES execution(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  digest TEXT NOT NULL REFERENCES history_body(digest),
  CHECK ((execution_id IS NULL) <> (command_id IS NULL))
);
CREATE UNIQUE INDEX request_link_command ON request_link(command_id) WHERE command_id IS NOT NULL;
CREATE UNIQUE INDEX request_link_execution ON request_link(execution_id) WHERE execution_id IS NOT NULL;
CREATE INDEX request_link_digest ON request_link(digest);
DROP TRIGGER history_link_release;
CREATE TRIGGER history_link_release AFTER DELETE ON history_link BEGIN
  DELETE FROM history_body WHERE digest=OLD.digest
    AND NOT EXISTS (SELECT 1 FROM history_link WHERE digest=OLD.digest)
    AND NOT EXISTS (SELECT 1 FROM request_link WHERE digest=OLD.digest);
END;
CREATE TRIGGER request_link_release AFTER DELETE ON request_link BEGIN
  DELETE FROM history_body WHERE digest=OLD.digest
    AND NOT EXISTS (SELECT 1 FROM history_link WHERE digest=OLD.digest)
    AND NOT EXISTS (SELECT 1 FROM request_link WHERE digest=OLD.digest);
END;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM request_body_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM request_body_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM request_body_migration_cookie);
DROP TABLE temp.request_body_migration_cookie;
