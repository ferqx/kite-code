CREATE TEMP TABLE shell_review_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

-- The initial dispatch and any preflight review stay immutable. A running
-- Shell Job can acquire at most one independently reviewed second launch.
CREATE TABLE shell_recovery (
  execution_id TEXT PRIMARY KEY REFERENCES execution(id) ON DELETE CASCADE,
  binding TEXT NOT NULL, context_digest TEXT NOT NULL, request_json TEXT NOT NULL,
  original_result_json TEXT NOT NULL, output_seq INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','reject','failed','approve_once','started')),
  review_json TEXT, reference_json TEXT, started_at INTEGER NOT NULL, reviewed_at INTEGER
);
CREATE TRIGGER shell_recovery_stop AFTER UPDATE OF state,cancel_requested ON execution
WHEN OLD.kind='job' AND OLD.adapter_id='shell.command' AND OLD.state='running'
 AND (NEW.cancel_requested=1 OR NEW.state<>'running')
BEGIN
  UPDATE shell_recovery SET state='failed',reviewed_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
  WHERE execution_id=NEW.id AND state IN ('pending','approve_once');
END;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM shell_review_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM shell_review_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM shell_review_cookie);
DROP TABLE temp.shell_review_cookie;
