CREATE TEMP TABLE retire_review_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

-- Fence old writers still connected during upgrade. Historical rows stay intact.
CREATE TRIGGER retired_review_create BEFORE INSERT ON command
WHEN NEW.kind='authorization.check'
BEGIN
  SELECT RAISE(ABORT,'authorization_check_unavailable');
END;

CREATE TRIGGER retired_review_dispatch BEFORE UPDATE OF dispatched ON execution
WHEN OLD.dispatched=0 AND NEW.dispatched=1
BEGIN
  SELECT CASE WHEN NEW.kind IN ('tool','job') AND
    (json_extract(NEW.dispatch_authorization_json,'$.authority') IS NOT 'host'
     OR json_type(NEW.dispatch_authorization_json,'$.checkExecutionId') IS NOT NULL
     OR json_type(NEW.dispatch_authorization_json,'$.materialReviewed') IS NOT NULL)
    THEN RAISE(ABORT,'authorization_policy_changed') END;
  SELECT CASE WHEN NEW.kind='model' AND NEW.run_id IS NULL AND
    EXISTS(SELECT 1 FROM command WHERE id=NEW.origin_command_id AND kind='authorization.check')
    THEN RAISE(ABORT,'authorization_check_unavailable') END;
END;

-- Recovery can settle failed and cancelled checks. A late answer cannot revive one.
CREATE TRIGGER retired_review_receipt BEFORE UPDATE OF state, result_json ON execution
WHEN OLD.kind='model' AND OLD.run_id IS NULL
 AND OLD.state IN ('planned','dispatching','running')
 AND NEW.state IN ('running','succeeded')
 AND EXISTS(SELECT 1 FROM command WHERE id=OLD.origin_command_id AND kind='authorization.check')
BEGIN
  SELECT RAISE(ABORT,'authorization_check_unavailable');
END;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM retire_review_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM retire_review_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM retire_review_migration_cookie);
DROP TABLE temp.retire_review_migration_cookie;
