CREATE TEMP TABLE directory_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE INDEX execution_collect_recovery ON execution(root_session_id,id)
  WHERE adapter_id='builtin.files/collect'
    AND state IN('planned','dispatching','running','outcome_unknown','failed','cancelled');
CREATE INDEX collection_recovery_page ON extension_record(extension_id,scope_kind,key,scope_id)
  WHERE extension_id='builtin.files' AND scope_kind='session'
    AND content_type='builtin.files.collection' AND fork_provenance_json IS NULL;
CREATE INDEX worktree_source_target ON extension_record(
  extension_id,scope_kind,origin_store_id,json_extract(CASE WHEN json_valid(json) THEN json END,'$.plan.targetPath'),scope_id
) WHERE extension_id='builtin.shell' AND scope_kind='session'
    AND content_type='application/vnd.kite.git-worktree-operation+json'
    AND content_version=1 AND fork_provenance_json IS NULL;
CREATE INDEX message_local_user_latest ON message(session_id,seq)
  WHERE role='user' AND status='complete' AND fork_source_message_id IS NULL;
CREATE INDEX change_event_fork_latest ON change_event(scope_session_id,cursor)
  WHERE type='session.forked';

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM directory_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM directory_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM directory_migration_cookie);
DROP TABLE temp.directory_migration_cookie;
