CREATE TEMP TABLE indexed_fact_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

-- Older rows keep the original envelope. No history rewrite on upgrade.
ALTER TABLE event_history ADD COLUMN indexed_fact INTEGER;
DROP VIEW recorded_event;
CREATE VIEW recorded_event AS
  SELECT e.cursor,e.scope_session_id,e.object_id,e.revision,e.type,h.occurred_at AS indexed_time,
         h.indexed_fact,
         CASE WHEN h.cursor IS NULL THEN e.trajectory_fact_json ELSE h.trajectory_fact_json END AS lookup_fact,
         CASE WHEN h.cursor IS NULL THEN e.payload_json ELSE
           json_object('format','kite.session-log','version',1,'occurredAt',h.occurred_at,
             'snapshot',json_object('category',h.category,'recordedStatus',h.recorded_status,
               'details',json(h.details_json),'modelExecutionId',h.model_id,'modelInputDigest',h.input_digest),
             'payload',json(h.payload_json)) END AS payload_json,
         CASE WHEN h.cursor IS NULL THEN e.trajectory_fact_json
              WHEN h.indexed_fact=1 AND json_valid(h.trajectory_fact_json) THEN
                json_insert(h.trajectory_fact_json,
                  '$.format','kite.trajectory-fact','$.version',1,
                  '$.event.schema','kite.trajectory','$.event.schemaVersion',1,
                  '$.event.identityConfidence','verified_origin',
                  '$.event.sequence',CAST(e.cursor AS TEXT),
                  '$.event.origin.cursor',CAST(e.cursor AS TEXT),
                  '$.event.sessionId',e.scope_session_id,'$.event.sourceEventType',e.type,
                  '$.event.occurredAt',h.occurred_at)
              ELSE h.trajectory_fact_json END AS trajectory_fact_json
  FROM change_event e LEFT JOIN event_history h ON h.cursor=e.cursor;

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM indexed_fact_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM indexed_fact_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM indexed_fact_migration_cookie);
DROP TABLE temp.indexed_fact_migration_cookie;
