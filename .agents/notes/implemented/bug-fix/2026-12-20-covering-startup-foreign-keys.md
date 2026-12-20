# Agent Note: Cover the largest Store foreign-key checks at cold startup

Status: implemented

The indexed check remains in use for the index-only upgrade. The ordinary-open policy was superseded.

## Problem

At the time of the original optimization, the SQLite Worker checked all foreign-key relationships before it accepted work. The old cold read touched wide history rows even though the check only needed their relationship keys; the resulting startup could exceed the old Desktop deadline. A faster query alone initially exposed a second cold full-history read in output projection backfill.

## Decision

[Store initialization](../../../../packages/agent/src/storage/sqlite/connection.ts) keeps its original writer transaction and schema identity check. The event check uses an existing covering index; the [index-only migration](../../../../packages/agent/src/storage/migrations/0011-startup-foreign-key-indexes.sql) adds narrow coverage for execution and command. [The verifier](../../../../packages/agent/src/storage/sqlite/startup-foreign-keys.ts) performs parent-oriented matching only for a recognized layout with adequate TEXT key coverage. It uses SQLite's table check elsewhere and retains the original full check for older data migrations. [Output projection startup](../../../../packages/agent/src/storage/sqlite/output-file-index.ts) seeks latest source events only in sessions with a previous output and rechecks the frontier in its writer transaction.

## Alternatives considered

- Extend the launcher deadline alone: valuable to avoid false failures but it does not make a healthy database open sooner.
- Skip or cache the history scan on ordinary reopen: originally rejected; later approved for the exact current schema. An ordinary open now validates the supported schema and readable metadata without certifying history. The migration, maintenance, and write checks still apply.
- Increase mmap: repeated cold inputs did not show a stable gain.
- Build both indexes then always use the original full scan: the same-data first-upgrade prototype took about 15.5 seconds, versus about 9 seconds when the index-only migration also uses the reviewed verifier.
- Replace the event query but leave broad output backfill: actual Worker opening regressed to about 19 seconds because data skipped by the indexed check was read again from cold storage.

## Consequences

The indexes added about 5.0 MB to the 2.94 GB fixture, without rewriting messages or removing old evidence. Only previously valid recovery audit cookies advance. The original bootstrap format, error handling, and task permissions are unchanged. Older binaries can refuse this newer schema; rollback requires a pre-upgrade backup. The narrow lookup is a logical foreign-key check, not an assertion of physical file integrity.

[Migration regression](../../../../packages/agent/test/isolated/storage/trajectory-schema.test.ts) seals the previous marker and history on failure; [lookup regression](../../../../packages/agent/test/isolated/storage/startup-foreign-keys.test.ts) covers missing and NULL references, composite keys, affinity and alternate index layouts. In the earlier implementation, the cold large fixture took ~9.1 seconds for a source Worker first upgrade and ~3.6 seconds on later cold starts. Current-format opens no longer use that coverage check; a dangling historical record can be retained while unrelated data remains readable, and new invalid writes are still refused. [Backup regression](../../../../packages/agent/test/isolated/maintenance/backup.test.ts) verifies that the same defect prevents publishing a maintenance snapshot. Deployment timing and other-platform validity are separate from this evidence.
