-- Keep recovery certificates that were valid before adding the independent
-- startup-worktree relation. Trajectory and recovery inputs are unchanged.
CREATE TEMP TABLE startup_worktree_migration_cookie AS
  SELECT schema_version FROM pragma_schema_version
  WHERE (SELECT writing FROM recovery_audit_writer WHERE singleton=1)=0;

CREATE TABLE startup_worktree (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id TEXT NOT NULL UNIQUE,
  session_id TEXT NOT NULL REFERENCES session(id),
  creation_command_id TEXT NOT NULL REFERENCES command(id),
  workspace_id TEXT NOT NULL REFERENCES workspace(id),
  origin_store_id TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  start_branch TEXT,
  reserve_digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved','queued','creating','ready','cleaning','accepted','failed','cancelled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision>0),
  owner_id TEXT,
  request_json TEXT,
  source_json TEXT,
  target_uri TEXT UNIQUE,
  base_oid TEXT,
  trust_revision TEXT,
  target_identity_json TEXT,
  evidence_json TEXT,
  cancellation_command_id TEXT UNIQUE,
  code TEXT
);
CREATE INDEX startup_worktree_subject ON startup_worktree(subject_id,seq);
CREATE INDEX startup_worktree_session ON startup_worktree(session_id,seq);
CREATE UNIQUE INDEX startup_worktree_active ON startup_worktree(session_id) WHERE state NOT IN ('failed','cancelled');

UPDATE recovery_audit_writer SET writing=1
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM startup_worktree_migration_cookie);
UPDATE recovery_audit SET schema_cookie=(SELECT schema_version FROM pragma_schema_version)
  WHERE schema_cookie=(SELECT schema_version FROM startup_worktree_migration_cookie)
    AND version=1 AND store_id=(SELECT store_id FROM storage_meta WHERE singleton=1);
UPDATE recovery_audit_writer SET writing=0
  WHERE singleton=1 AND EXISTS(SELECT 1 FROM startup_worktree_migration_cookie);
DROP TABLE temp.startup_worktree_migration_cookie;
