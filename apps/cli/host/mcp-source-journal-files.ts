import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertProfileAccess, type ProfileAccess } from '@kite-ai/agent/profile-access';
import { mcpCanonical } from './mcp-selection-intents';
import {
  type McpSourceMutationRecord,
  parseMcpSourceMutationRecord,
} from './mcp-source-mutation-intents';
import { readWindowsTuiPrivateFile } from './windows-tui-private-files';

const present = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
};
export function readMcpSourceJournal(
  access: ProfileAccess,
  unavailable: () => Error,
): { records: McpSourceMutationRecord[]; etag: string | null } {
  const filename = 'mcp-source-mutation-intents.json';
  assertProfileAccess(access);
  const decode = (bytes: Uint8Array) => {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
    const doc = value as Record<string, unknown>;
    const keys = Object.keys(doc);
    if (
      keys.length !== 2 ||
      !keys.includes('version') ||
      !keys.includes('records') ||
      doc.version !== 1 ||
      !Array.isArray(doc.records) ||
      doc.records.length > 128
    )
      throw unavailable();
    const ids = new Set<string>();
    const records = doc.records.map((raw) => {
      const record = parseMcpSourceMutationRecord(raw);
      if (ids.has(record.intent.request.commandId)) throw unavailable();
      ids.add(record.intent.request.commandId);
      return record;
    });
    return { records, etag: createHash('sha256').update(bytes).digest('hex') };
  };
  if (process.platform === 'win32') {
    const bytes = readWindowsTuiPrivateFile(access, filename);
    return bytes === null ? { records: [], etag: null } : decode(bytes);
  }
  const parent = join(access.profilePath, 'ui'),
    path = join(parent, filename);
  const privateStat = (name: string, directory = false) => {
    const stat = lstatSync(name);
    if (
      stat.isSymbolicLink() ||
      (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
      (stat.mode & 0o077) !== 0 ||
      stat.uid !== process.getuid?.()
    )
      throw unavailable();
    return stat;
  };
  privateStat(access.profilePath, true);
  if (present(parent)) privateStat(parent, true);
  if (!present(path)) return { records: [], etag: null };
  const before = privateStat(path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.ctimeMs !== before.ctimeMs ||
      opened.size !== before.size ||
      opened.nlink !== 1 ||
      (opened.mode & 0o077) !== 0 ||
      opened.uid !== process.getuid?.() ||
      opened.size > 16 * 1024 * 1024
    )
      throw unavailable();
    const bytes = readFileSync(fd),
      after = fstatSync(fd),
      named = privateStat(path);
    if (
      bytes.length !== opened.size ||
      after.ctimeMs !== opened.ctimeMs ||
      after.size !== opened.size ||
      after.nlink !== 1 ||
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.uid !== opened.uid ||
      after.mode !== opened.mode ||
      named.dev !== opened.dev ||
      named.ino !== opened.ino ||
      named.ctimeMs !== opened.ctimeMs ||
      named.size !== opened.size
    )
      throw unavailable();
    return decode(bytes);
  } finally {
    closeSync(fd);
  }
}

/** Compare durable original source identities, never current catalogue or Session scopeDigest. */
export function assertMcpSourceJournalAvailable(
  rows: readonly McpSourceMutationRecord[],
  candidate: McpSourceMutationRecord,
  conflict: () => Error,
) {
  const identity = (record: McpSourceMutationRecord) => {
    const { scope, expectedReadSet } = record.intent.request.input;
    return mcpCanonical(expectedReadSet[scope]!.identity);
  };
  const target = identity(candidate);
  if (
    rows.some(
      (row) =>
        row.intent.request.expectedStoreId === candidate.intent.request.expectedStoreId &&
        ['submitting', 'pending', 'outcome_unknown'].includes(row.phase) &&
        identity(row) === target,
    )
  )
    throw conflict();
}
