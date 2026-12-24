CREATE TEMP TABLE shell_review_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

-- The host may lose its lease before an outstanding provider promise settles.
-- Persist the stop with the Job so recovery never mistakes a late reply for consent.
CREATE TRIGGER shell_review_stop AFTER UPDATE OF state,cancel_requested ON execution
WHEN OLD.kind='job' AND OLD.adapter_id='shell.command' AND OLD.dispatched=0
 AND (NEW.cancel_requested=1 OR NEW.state IN ('cancelled','failed','unknown'))
BEGIN
  UPDATE shell_review SET state='failed',reason=CASE
    WHEN NEW.cancel_requested=1 OR NEW.state='cancelled' THEN 'shell_review_cancelled'
    ELSE 'shell_review_interrupted' END,
    ended_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE execution_id=NEW.id AND state='pending';
END;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM shell_review_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM shell_review_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM shell_review_cookie);
DROP TABLE temp.shell_review_cookie;
