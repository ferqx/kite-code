CREATE TEMP TABLE event_history_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE TABLE event_history (
  cursor INTEGER PRIMARY KEY REFERENCES change_event(cursor) ON DELETE CASCADE,
  occurred_at INTEGER NOT NULL,
  category TEXT NOT NULL,
  recorded_status TEXT,
  details_json TEXT NOT NULL,
  model_id TEXT,
  input_digest TEXT,
  payload_json TEXT NOT NULL,
  trajectory_fact_json TEXT
);
CREATE TRIGGER event_history_immutable BEFORE UPDATE ON event_history BEGIN
  SELECT RAISE(ABORT,'immutable_event_history');
END;
CREATE TRIGGER event_history_owned BEFORE DELETE ON event_history
  WHEN EXISTS (SELECT 1 FROM change_event WHERE cursor=OLD.cursor) BEGIN
  SELECT RAISE(ABORT,'owned_event_history');
END;
CREATE TRIGGER event_index_immutable BEFORE UPDATE ON change_event
  WHEN EXISTS (SELECT 1 FROM event_history WHERE cursor=OLD.cursor) BEGIN
  SELECT RAISE(ABORT,'immutable_event_index');
END;
CREATE VIEW recorded_event AS
  SELECT e.cursor,e.scope_session_id,e.object_id,e.revision,e.type,h.occurred_at AS indexed_time,
         CASE WHEN h.cursor IS NULL THEN e.payload_json ELSE
           json_object('format','kite.session-log','version',1,'occurredAt',h.occurred_at,
             'snapshot',json_object('category',h.category,'recordedStatus',h.recorded_status,
               'details',json(h.details_json),'modelExecutionId',h.model_id,'modelInputDigest',h.input_digest),
             'payload',json(h.payload_json)) END AS payload_json,
         CASE WHEN h.cursor IS NULL THEN e.trajectory_fact_json ELSE h.trajectory_fact_json END AS trajectory_fact_json
  FROM change_event e LEFT JOIN event_history h ON h.cursor=e.cursor;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM event_history_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM event_history_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM event_history_migration_cookie);
DROP TABLE temp.event_history_migration_cookie;
