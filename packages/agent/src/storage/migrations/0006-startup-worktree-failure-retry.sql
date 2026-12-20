-- Failed worktrees keep their original cleanup owner and target. A confirmed
-- creation failure releases the session's preparation slot before cleanup ends.
CREATE TEMP TABLE startup_worktree_retry_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

DROP INDEX startup_worktree_active;
CREATE UNIQUE INDEX startup_worktree_active ON startup_worktree(session_id)
  WHERE state NOT IN ('failed','cancelled')
    AND NOT (state='cleaning' AND cancellation_command_id IS NULL AND code IS NOT NULL);

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM startup_worktree_retry_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM startup_worktree_retry_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM startup_worktree_retry_migration_cookie);
DROP TABLE temp.startup_worktree_retry_migration_cookie;
