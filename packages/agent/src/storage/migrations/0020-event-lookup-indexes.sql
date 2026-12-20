CREATE TEMP TABLE event_lookup_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE INDEX change_event_agent_wait ON change_event(scope_session_id,cursor,object_id,type)
  WHERE type IN ('execution.finished','agent.message_ready');
CREATE INDEX change_event_message_update ON change_event(scope_session_id,object_id,cursor)
  WHERE type='message.updated';

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM event_lookup_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM event_lookup_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM event_lookup_migration_cookie);
DROP TABLE temp.event_lookup_migration_cookie;
