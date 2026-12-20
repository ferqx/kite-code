CREATE TEMP TABLE history_body_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE TABLE history_body (
  digest TEXT PRIMARY KEY,
  raw_bytes INTEGER NOT NULL,
  content BLOB NOT NULL
) WITHOUT ROWID;
CREATE TABLE history_link (
  id INTEGER PRIMARY KEY,
  cursor INTEGER REFERENCES change_event(cursor) ON DELETE CASCADE,
  command_id TEXT REFERENCES command(id) ON DELETE CASCADE,
  digest TEXT NOT NULL REFERENCES history_body(digest),
  CHECK ((cursor IS NULL) <> (command_id IS NULL))
);
CREATE INDEX history_link_cursor ON history_link(cursor) WHERE cursor IS NOT NULL;
CREATE UNIQUE INDEX history_link_command ON history_link(command_id) WHERE command_id IS NOT NULL;
CREATE INDEX history_link_digest ON history_link(digest);
CREATE TRIGGER history_link_release AFTER DELETE ON history_link BEGIN
  DELETE FROM history_body WHERE digest=OLD.digest AND NOT EXISTS
    (SELECT 1 FROM history_link WHERE digest=OLD.digest);
END;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM history_body_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM history_body_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM history_body_migration_cookie);
DROP TABLE temp.history_body_migration_cookie;
