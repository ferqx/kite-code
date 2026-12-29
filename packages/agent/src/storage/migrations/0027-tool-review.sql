CREATE TEMP TABLE tool_review_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

-- Existing rows describe shell.command only. New tools use the same reservation
-- and settlement, with a separate binding for Tool and application step decisions.
ALTER TABLE shell_review ADD COLUMN action_domain TEXT;
ALTER TABLE shell_review ADD COLUMN action_fingerprint TEXT;
ALTER TABLE shell_review ADD COLUMN action_effect TEXT;
ALTER TABLE shell_review ADD COLUMN user_evidence TEXT;
CREATE INDEX tool_review_effect ON shell_review(action_effect,user_evidence)
  WHERE action_domain IS NOT NULL AND state='reject';

CREATE TRIGGER tool_review_dispatch BEFORE UPDATE OF dispatched ON execution
WHEN OLD.dispatched=0 AND NEW.dispatched=1 AND (NEW.kind='tool' OR (NEW.kind='job' AND NEW.adapter_id='computer.action'))
BEGIN
  SELECT CASE WHEN json_extract(NEW.dispatch_authorization_json,'$.toolPolicy') IS NOT 'classified'
    THEN RAISE(ABORT,'tool_policy_changed') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM shell_review r WHERE r.execution_id=NEW.id AND (
      r.action_domain IS NULL OR r.attempt<>NEW.attempt
      OR r.policy IS NOT json_extract(NEW.dispatch_authorization_json,'$.revision')
      OR r.binding IS NOT json_extract(NEW.dispatch_authorization_json,'$.actionReviewBinding')
      OR r.state<>'approve_once' OR r.assessment_json IS NULL
      OR json_type(NEW.dispatch_authorization_json,'$.interactionId') IS NOT NULL
    )
  ) THEN RAISE(ABORT,'action_review_unavailable') END;
END;

CREATE TRIGGER tool_review_stop AFTER UPDATE OF state,cancel_requested ON execution
WHEN (OLD.kind='tool' OR (OLD.kind='job' AND OLD.adapter_id='computer.action')) AND OLD.dispatched=0
 AND (NEW.cancel_requested=1 OR NEW.state IN ('cancelled','failed','unknown'))
BEGIN
  UPDATE shell_review SET state='failed',reason=CASE
    WHEN NEW.cancel_requested=1 OR NEW.state='cancelled' THEN 'action_review_cancelled'
    ELSE 'action_review_interrupted' END,
    ended_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE execution_id=NEW.id AND state='pending';
END;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM tool_review_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM tool_review_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM tool_review_cookie);
DROP TABLE temp.tool_review_cookie;
