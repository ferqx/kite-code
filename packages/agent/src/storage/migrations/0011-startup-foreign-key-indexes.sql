-- Cover only the keys used by startup association validation. No data rewrite.
CREATE TEMP TABLE startup_foreign_key_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE INDEX execution_startup_foreign_keys ON execution(
  origin_command_id, session_id, run_id, delivery_target_session_id,
  predecessor_execution_id, child_session_id, root_session_id, parent_execution_id
);
CREATE INDEX command_startup_foreign_keys ON command(
  mail_received_run_id, mail_received_message_id, mail_target_run_id, mail_target_session_id,
  after_run_id, input_target_run_id, agent_carrier_execution_id, agent_source_execution_id, session_id
);

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM startup_foreign_key_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM startup_foreign_key_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM startup_foreign_key_migration_cookie);
DROP TABLE temp.startup_foreign_key_migration_cookie;
