import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  canonicalFileRecoveryIntent,
  type FileRecoveryIntent,
  parseFileRecoveryIntent,
} from '@kite-ai/client/file-recovery-intent';
import {
  advanceAnswerRecord,
  answerIntentIdentity,
  assertAnswerRecords,
  matchesAnswerQuery,
  type NativeAnswerRecord,
  validateAnswerRecord,
} from '../electron/answer-journal';
import { callerCanonical, validateCallerRecord } from '../electron/caller-journal';
import {
  type NativeConfigurationRecord,
  parseConfigurationRecord,
} from '../electron/configuration-journal';
import {
  assertFileRecoveryTransition,
  fileRecoveryIntentId,
} from '../electron/file-recovery-journal';
import {
  finishNativeStoredMcpRecord,
  type NativeMcpRecord,
  type NativeStoredMcpRecord,
  type NativeUserMcpRecord,
  nativeStoredMcpIdentity,
  parseNativeMcpRecord,
  parseNativeUserMcpRecord,
} from '../electron/mcp-journal';
import {
  assertQueueRecordTransition,
  type NativeQueueRecord,
  parseNativeQueueRecord,
} from '../electron/native-input-queue-journal';
import type { DraftScope, PrivateData } from '../electron/private-data';
import { createScheduledTaskData, scheduledTaskSchemas } from '../electron/scheduled-tasks';
import {
  parseWorkspaceRemovalIntent,
  type WorkspaceRemovalIntent,
} from '../electron/workspace-removal';
import type {
  NativeCallerRecord,
  NativeCreation,
  NativeDraft,
  NativeRecoveryIntent,
} from '../src/native-bridge';
/** Explicit unit port. Production main always opens the Node private file. */
export function memoryPrivateData(): PrivateData {
  const schedules = new Database(':memory:');
  for (const schema of scheduledTaskSchemas) schedules.exec(schema);
  const files = new Map<string, FileRecoveryIntent>();
  const inputQueue = new Map<string, NativeQueueRecord>();
  const removals = new Map<string, WorkspaceRemovalIntent>();
  const mcps = new Map<string, NativeStoredMcpRecord>();
  const configurations = new Map<string, NativeConfigurationRecord>();
  const routes = new Map<string, string>();
  const readTurns = new Map<string, Map<string, string>>();
  const answers = new Map<string, NativeAnswerRecord>();
  const drafts = new Map<string, NativeDraft>(),
    creations = new Map<string, NativeCreation>(),
    recoveries = new Map<string, NativeRecoveryIntent>(),
    callers = new Map<string, NativeCallerRecord>();
  function beginStoredMcp<T extends NativeStoredMcpRecord>(
    value: T,
  ): { created: boolean; value: T } {
    const old = mcps.get(value.request.commandId);
    if (old) {
      if (nativeStoredMcpIdentity(old) !== nativeStoredMcpIdentity(value))
        throw Error('mcp_intent_conflict');
      return { created: false, value: structuredClone(old) as T };
    }
    if (value.phase !== 'submitting') throw Error('mcp_intent_conflict');
    mcps.set(value.request.commandId, value);
    return { created: true, value: structuredClone(value) };
  }
  function finishStoredMcp(
    commandId: string,
    phase: NativeStoredMcpRecord['phase'],
    version: 1 | 2,
  ): NativeStoredMcpRecord {
    const old = mcps.get(commandId);
    if (!old || old.version !== version) throw Error('mcp_intent_missing');
    const value = finishNativeStoredMcpRecord(old, phase);
    mcps.set(commandId, value);
    return structuredClone(value);
  }
  const read = (scope: DraftScope) =>
    drafts.get(JSON.stringify(scope)) ?? {
      id: createHash('sha256').update(JSON.stringify(scope)).digest('hex'),
      ...scope,
      content: '',
      revision: 0,
    };
  return {
    inputQueueRecords: () => [...inputQueue.values()].map((row) => structuredClone(row)),
    saveInputQueueRecord(raw) {
      const row = parseNativeQueueRecord(raw),
        old = inputQueue.get(row.request.commandId);
      if (old) assertQueueRecordTransition(old, row);
      else if (row.phase !== 'submitting') throw Error('input_queue_intent_conflict');
      inputQueue.set(row.request.commandId, row);
    },
    ...createScheduledTaskData(() => schedules as unknown as DatabaseSync),
    workspaceRemovals: () => [...removals.values()].map((r) => structuredClone(r)),
    saveWorkspaceRemoval(raw) {
      const r = parseWorkspaceRemovalIntent(raw);
      removals.set(r.request.commandId, r);
    },
    clearWorkspaceRemoval(id) {
      removals.delete(id);
    },
    mcps: () =>
      [...mcps.values()]
        .filter((row): row is NativeMcpRecord => row.version === 1)
        .map((row) => structuredClone(row)),
    userMcps: () =>
      [...mcps.values()]
        .filter((row): row is NativeUserMcpRecord => row.version === 2)
        .map((row) => structuredClone(row)),
    beginMcp(raw) {
      return beginStoredMcp(parseNativeMcpRecord(raw));
    },
    beginUserMcp(raw) {
      return beginStoredMcp(parseNativeUserMcpRecord(raw));
    },
    finishMcp(commandId, phase) {
      return finishStoredMcp(commandId, phase, 1) as NativeMcpRecord;
    },
    finishUserMcp(commandId, phase) {
      return finishStoredMcp(commandId, phase, 2) as NativeUserMcpRecord;
    },
    clearMcp(commandId) {
      const old = mcps.get(commandId);
      if (!old || !['completed', 'failed', 'cancelled'].includes(old.phase))
        throw Error('mcp_clear_unconfirmed');
      mcps.delete(commandId);
    },
    configurations: () => [...configurations.values()].map((row) => structuredClone(row)),
    saveConfiguration(raw) {
      const record = parseConfigurationRecord(raw);
      const old = configurations.get(record.input.commandId);
      if (old && JSON.stringify(old.input) !== JSON.stringify(record.input))
        throw Error('configuration_storage_unavailable');
      if (['applied', 'failed'].includes(record.state.phase))
        configurations.delete(record.input.commandId);
      else configurations.set(record.input.commandId, record);
    },
    readTurns: (storeId) => [...(readTurns.get(storeId) ?? [])],
    markTurnRead(input) {
      const turns = readTurns.get(input.expectedStoreId) ?? new Map<string, string>();
      turns.set(input.sessionId, JSON.stringify([input.runId, input.status]));
      readTurns.set(input.expectedStoreId, turns);
    },
    modelRoute: (storeId, sessionId) => routes.get(JSON.stringify([storeId, sessionId])),
    rememberModelRoute: (storeId, sessionId, modelId) => {
      routes.set(JSON.stringify([storeId, sessionId]), modelId);
    },
    answers: (query) =>
      [...answers.values()]
        .filter((row) => !query || matchesAnswerQuery(row, query))
        .map((row) => structuredClone(row)),
    beginAnswer(raw) {
      const value = validateAnswerRecord(raw),
        old = answers.get(value.intent.request.commandId);
      if (old) {
        if (answerIntentIdentity(old) !== answerIntentIdentity(value))
          throw Error('answer_intent_conflict');
        return { created: false, value: structuredClone(old) };
      }
      assertAnswerRecords([...answers.values(), value]);
      answers.set(value.intent.request.commandId, structuredClone(value));
      return { created: true, value };
    },
    finishAnswer(id, phase, verifiedRejection, planModeExit, compactVerified) {
      const old = answers.get(id);
      if (!old) throw Error('answer_intent_missing');
      const value = advanceAnswerRecord(
        old,
        phase,
        verifiedRejection,
        planModeExit,
        compactVerified,
      );
      answers.set(id, value);
      return structuredClone(value);
    },
    read,
    save(
      scope,
      revision,
      content,
      browserAnnotations,
      annotationImageOffset,
      outputFiles,
      references,
    ) {
      const previous = read(scope);
      if (revision !== previous.revision) throw Error('draft_revision_conflict');
      const value = {
        ...previous,
        revision: revision + 1,
        content,
        ...(browserAnnotations ? { browserAnnotations: structuredClone(browserAnnotations) } : {}),
        ...(annotationImageOffset !== undefined ? { annotationImageOffset } : {}),
        ...(outputFiles ? { outputFiles: structuredClone(outputFiles) } : {}),
        ...(references ? { references: structuredClone(references) } : {}),
      };
      drafts.set(JSON.stringify(scope), value);
      return value;
    },
    list() {
      return { drafts: [...drafts.values()], nextId: null };
    },
    readId(id) {
      for (const draft of drafts.values()) if (draft.id === id) return draft;
      throw Error('draft_not_found');
    },
    creations() {
      return [...creations.values()];
    },
    creation(commandId) {
      return creations.get(commandId);
    },
    begin(input) {
      const old = creations.get(input.commandId);
      if (old) {
        if (JSON.stringify(old.input) !== JSON.stringify(input))
          throw Error('creation_intent_conflict');
        return { created: false, value: old };
      }
      const value: NativeCreation = { input, phase: 'pending' };
      creations.set(input.commandId, value);
      return { created: true, value };
    },
    finish(id, phase, code) {
      const old = creations.get(id)!;
      const value = { ...old, phase, code };
      creations.set(id, value);
      return value;
    },
    recoveries() {
      return [...recoveries.values()].filter((value) =>
        ['submitting', 'accepted', 'outcome_unknown'].includes(value.phase),
      );
    },
    beginRecovery(input) {
      const old = recoveries.get(input.commandId);
      if (old) return { created: false, value: old };
      recoveries.set(input.commandId, structuredClone(input));
      return { created: true, value: input };
    },
    finishRecovery(id, phase, error) {
      const old = recoveries.get(id)!;
      const value = { ...old, phase, ...(error ? { error } : {}) };
      recoveries.set(id, value);
      return value;
    },
    callers() {
      return [...callers.values()].map((r) => structuredClone(r));
    },
    caller(commandId) {
      const row = callers.get(commandId);
      return row ? structuredClone(row) : undefined;
    },
    beginCaller(row) {
      const value = validateCallerRecord(row),
        old = callers.get(value.intent.request.commandId);
      if (old) {
        if (callerCanonical(old.intent) !== callerCanonical(value.intent))
          throw Error('caller_intent_conflict');
        return { created: false, value: old };
      }
      callers.set(value.intent.request.commandId, value);
      return { created: true, value };
    },
    finishCaller(commandId, phase) {
      const old = callers.get(commandId);
      if (!old) throw Error('caller_intent_missing');
      if (['applied', 'rejected'].includes(old.phase)) return old;
      const value = { ...old, phase };
      callers.set(commandId, value);
      return value;
    },
    clearCaller(commandId) {
      const row = callers.get(commandId);
      if (!row || !['applied', 'rejected'].includes(row.phase))
        throw Error('caller_clear_unconfirmed');
      callers.delete(commandId);
    },
    async fileRecoveries() {
      return Promise.all([...files.values()].map(parseFileRecoveryIntent));
    },
    async prepareFileRecovery(input) {
      const value = await parseFileRecoveryIntent(input),
        id = fileRecoveryIntentId(value),
        old = files.get(id);
      if (old) {
        if (canonicalFileRecoveryIntent(old) !== canonicalFileRecoveryIntent(value))
          throw Error('file_recovery_intent_conflict');
        return { created: false, value: old };
      }
      files.set(id, value);
      return { created: true, value };
    },
    async updateFileRecovery(input, previous) {
      const value = await parseFileRecoveryIntent(input),
        id = fileRecoveryIntentId(value),
        old = files.get(id);
      if (
        !old ||
        canonicalFileRecoveryIntent(old) !== canonicalFileRecoveryIntent(previous) ||
        old.code?.phase !== previous.code?.phase ||
        old.fork?.phase !== previous.fork?.phase
      )
        throw Error('file_recovery_phase_conflict');
      assertFileRecoveryTransition(old, value);
      files.set(id, value);
      return value;
    },
    close() {
      schedules.close();
    },
  };
}
