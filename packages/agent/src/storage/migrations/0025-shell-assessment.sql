CREATE TEMP TABLE shell_review_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

-- Keep historical decisions readable. An old human handoff or an approval
-- without this assessment cannot authorize a new dispatch.
ALTER TABLE shell_review ADD COLUMN assessment_json TEXT;
DROP TRIGGER shell_review_dispatch;
CREATE TRIGGER shell_review_dispatch BEFORE UPDATE OF dispatched ON execution
WHEN OLD.dispatched=0 AND NEW.dispatched=1 AND NEW.kind='job' AND NEW.adapter_id='shell.command'
BEGIN
  SELECT CASE WHEN json_extract(NEW.dispatch_authorization_json,'$.shellPolicy') IS NOT 'classified'
  THEN RAISE(ABORT,'shell_policy_changed') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM shell_review r WHERE r.execution_id=NEW.id AND (
      r.attempt<>NEW.attempt OR r.policy IS NOT json_extract(NEW.dispatch_authorization_json,'$.revision')
      OR r.binding IS NOT json_extract(NEW.dispatch_authorization_json,'$.shellReviewBinding')
      OR r.state<>'approve_once' OR r.assessment_json IS NULL
      OR json_type(NEW.dispatch_authorization_json,'$.interactionId') IS NOT NULL
    )
  ) THEN RAISE(ABORT,'shell_review_unavailable') END;
END;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM shell_review_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM shell_review_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM shell_review_cookie);
DROP TABLE temp.shell_review_cookie;
