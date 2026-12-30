import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson } from '../../../src/json';
import {
  createProfileBackup,
  inspectProfileBackup,
  restoreProfileBackup,
} from '../../../src/maintenance';
import { selectProfile } from '../../../src/platform/profile';
import { openSqliteStore } from '../../../src/sqlite';
import type { Json } from '../../../src/storage';
import { nodeConfigurationAssets } from './desktop-configurations-fixture';

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kite-db6-maintenance-')));
  const profile = { dataRoot: join(root, 'data'), profile: 'owned' };
  const store = await openSqliteStore(profile);
  const storeId = (await store.getMetadata()).storeId;
  await store.close();
  return {
    root,
    profile,
    storeId,
    path: join(selectProfile(profile).profilePath, 'desktop-private/data.sqlite'),
    destinationRoot: join(root, 'backups'),
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
async function code(work: Promise<unknown>) {
  try {
    await work;
    return 'success';
  } catch (error) {
    return (error as { code?: string }).code;
  }
}
function mutate(path: string, work: (db: Database) => void) {
  const db = new Database(path);
  try {
    work(db);
  } finally {
    db.close(true);
  }
}

test('actual Node DB15 and manifest v21 preserve original configuration GETs, Session routes and full effort requests across new-Store restore', async () => {
  const f = await fixture();
  try {
    const original = await nodeConfigurationAssets(f.root, f.profile, f.storeId);
    expect(original.configurations).toHaveLength(2);
    expect(
      original.configurations.find((row) => row.kind === 'provider')!.input.operation,
    ).toMatchObject({ protocol: 'responses' });
    expect(original.callers).toHaveLength(7);
    expect(original.httpRequests).toBe(0);
    expect(original.originalRoute).toBe('original_model');
    expect(original.otherRoute).toBe('other_model');
    expect(
      original.callers
        .filter((row) => row.intent.request.reasoningEffort)
        .map((row) => row.intent.request.reasoningEffort)
        .sort(),
    ).toEqual(['minimal', 'ultar']);
    expect(JSON.stringify(original.configurations)).not.toContain('secret');
    expect(JSON.stringify(original.configurations)).not.toContain('reasoningEffort');
    const before = readFileSync(f.path);
    const backup = await createProfileBackup(f);
    expect(backup.manifest.version).toBe(21);
    expect(backup.manifest.assets.desktopUi.format).toEqual({
      applicationId: 1263888689,
      userVersion: 15,
    });
    expect(readFileSync(f.path)).toEqual(before);
    expect((await inspectProfileBackup(backup)).manifest).toEqual(backup.manifest);
    expect(readFileSync(f.path)).toEqual(before);
    const restored = await restoreProfileBackup({
      profile: f.profile,
      expectedStoreId: f.storeId,
      backup,
      intent: 'replace_with_selected_backup',
    });
    expect(restored.storeId).not.toBe(f.storeId);
    const cold = await nodeConfigurationAssets(
      f.root,
      f.profile,
      f.storeId,
      'read',
      restored.storeId,
    );
    expect(cold).toEqual({ ...original, currentRoute: null });
    expect(cold.configurations[1]!.input.expectedStoreId).toBe(f.storeId);
    const ready = join(backup.directory, 'ready.json');
    writeFileSync(ready, JSON.stringify({ ...backup.manifest, version: 13 }), { mode: 0o600 });
    expect(await code(inspectProfileBackup(backup))).toBe('backup_invalid_manifest');
  } finally {
    f.close();
  }
}, 30000);

test('backup validates model and initial provider preferences and restores only their original lookups', async () => {
  const f = await fixture();
  try {
    await nodeConfigurationAssets(f.root, f.profile, f.storeId);
    const change = (operation: unknown, commandId = 'model-original') => {
      mutate(f.path, (db) => {
        const row = db
          .query<{ state: string }, [string]>(
            'SELECT state FROM configuration_intents WHERE command_id=?',
          )
          .get(commandId)!;
        const value = JSON.parse(row.state);
        value.input.operation = operation;
        value.state.operation = operation;
        db.query('UPDATE configuration_intents SET state=? WHERE command_id=?').run(
          JSON.stringify(value),
          commandId,
        );
      });
    };
    for (const invalid of [
      { kind: 'providerEfforts', connectionId: 'f'.repeat(64), choices: ['high', 'high'] },
      { kind: 'contextWindow', modelId: 'original_model', contextWindowTokens: 0 },
      {
        kind: 'contextWindow',
        modelId: 'original_model',
        contextWindowTokens: 65536,
        apiKey: 'forbidden',
      },
    ]) {
      change(invalid);
      expect(await code(createProfileBackup(f))).toBe('backup_ui_invalid');
    }
    change({ kind: 'contextWindow', modelId: 'original_model', contextWindowTokens: 65536 });
    expect((await createProfileBackup(f)).manifest).toBeDefined();
    const operation = {
      kind: 'providerEfforts',
      connectionId: 'f'.repeat(64),
      choices: ['medium', 'high'],
    };
    change(operation);
    const model = { name: 'demo', enabled: true, contextWindowTokens: 211111 };
    const provider = {
      kind: 'upsert',
      name: 'Original provider',
      provider: 'openai',
      protocol: 'responses',
      connectionId: null,
      baseURL: 'https://provider.invalid/v1',
      credential: 'replace',
      modelNames: [model.name],
      initialModelSettings: [model],
    };
    for (const invalid of [
      { ...model, name: 'unknown' },
      { ...model, secret: 'forbidden' },
    ]) {
      change({ ...provider, initialModelSettings: [invalid] }, 'provider-original');
      expect(await code(createProfileBackup(f))).toBe('backup_ui_invalid');
    }
    change(provider, 'provider-original');
    const backup = await createProfileBackup(f);
    const restored = await restoreProfileBackup({
      profile: f.profile,
      expectedStoreId: f.storeId,
      backup,
      intent: 'replace_with_selected_backup',
    });
    const cold = await nodeConfigurationAssets(
      f.root,
      f.profile,
      f.storeId,
      'read',
      restored.storeId,
    );
    expect(cold.configurations.find((row) => row.kind === 'provider')).toMatchObject({
      input: { commandId: 'provider-original', operation: provider },
      state: { operation: provider },
    });
    expect(cold.configurations.find((row) => row.kind === 'model')).toMatchObject({
      input: {
        commandId: 'model-original',
        expectedStoreId: 'historical_store',
        operation,
      },
      state: { phase: 'unknown' },
    });
    expect(cold.httpRequests).toBe(0);
  } finally {
    f.close();
  }
}, 60000);

test('DB15 rejects secret-bearing original metadata, invalid UTF8 and route authority before ready publication without changing source bytes', async () => {
  const f = await fixture();
  try {
    await nodeConfigurationAssets(f.root, f.profile, f.storeId);
    const good = readFileSync(f.path);
    const changes = [
      (db: Database) => {
        const value = JSON.parse(
          db
            .query<{ state: string }, []>(
              "SELECT state FROM configuration_intents WHERE command_id='provider-original'",
            )
            .get()!.state,
        );
        value.input.operation.provider = ['compatible'];
        value.input.operation.credential = ['replace'];
        value.state.operation = value.input.operation;
        value.state.phase = ['unknown'];
        value.state.credentialState = ['outcome_unknown'];
        db.query(
          "UPDATE configuration_intents SET state=? WHERE command_id='provider-original'",
        ).run(JSON.stringify(value));
      },
      (db: Database) => {
        const value = JSON.parse(
          db
            .query<{ state: string }, []>(
              "SELECT state FROM caller_intents WHERE command_id='effort-run-start'",
            )
            .get()!.state,
        );
        value.intent.request.reasoningEffort = ['high'];
        const sha = (input: Json) =>
          createHash('sha256').update(canonicalJson(input)).digest('hex');
        value.intent.bodyDigest = sha(value.intent.request);
        const request = { ...value.intent.request };
        delete request.expectedStoreId;
        delete request.commandId;
        value.intent.requestDigest = sha(request);
        db.query("UPDATE caller_intents SET state=? WHERE command_id='effort-run-start'").run(
          JSON.stringify(value),
        );
      },
      (db: Database) => {
        const row = db
          .query<{ state: string }, []>(
            "SELECT state FROM configuration_intents WHERE command_id='provider-original'",
          )
          .get()!;
        const value = JSON.parse(row.state);
        value.input.secret = 'forbidden';
        db.query(
          "UPDATE configuration_intents SET state=? WHERE command_id='provider-original'",
        ).run(JSON.stringify(value));
      },
      (db: Database) =>
        db.run(
          "UPDATE configuration_intents SET state=CAST(X'80' AS TEXT) WHERE command_id='provider-original'",
        ),
      (db: Database) => db.run("UPDATE model_routes SET store_id='forged/store'"),
    ];
    for (const change of changes) {
      writeFileSync(f.path, good);
      mutate(f.path, change);
      const damaged = readFileSync(f.path);
      expect(await code(createProfileBackup(f))).toBe('backup_ui_invalid');
      expect(readFileSync(f.path)).toEqual(damaged);
      expect(
        existsSync(f.destinationRoot)
          ? readdirSync(f.destinationRoot).filter((name) => !name.startsWith('.'))
          : [],
      ).toEqual([]);
    }
  } finally {
    f.close();
  }
}, 30000);

test('DB15 backup preserves a named provider deletion as cold GET metadata without recreating its connection or credentials', async () => {
  const f = await fixture();
  try {
    await nodeConfigurationAssets(f.root, f.profile, f.storeId);
    mutate(f.path, (db) => {
      const row = db
        .query<{ state: string }, []>(
          "SELECT state FROM configuration_intents WHERE command_id='provider-original'",
        )
        .get()!;
      const value = JSON.parse(row.state);
      value.input.operation = {
        ...value.input.operation,
        kind: 'remove',
        name: 'Removed connection',
        connectionId: 'e'.repeat(64),
        credential: 'none',
        modelNames: [],
      };
      value.detachModelIds = ['local-model'];
      value.state.operation = value.input.operation;
      db.query("UPDATE configuration_intents SET state=? WHERE command_id='provider-original'").run(
        JSON.stringify(value),
      );
    });
    const before = readFileSync(f.path);
    const backup = await createProfileBackup(f);
    expect(readFileSync(f.path)).toEqual(before);
    const restored = await restoreProfileBackup({
      profile: f.profile,
      expectedStoreId: f.storeId,
      backup,
      intent: 'replace_with_selected_backup',
    });
    const cold = await nodeConfigurationAssets(
      f.root,
      f.profile,
      f.storeId,
      'read',
      restored.storeId,
    );
    expect(
      cold.configurations.find((row) => row.kind === 'provider')!.input.operation,
    ).toMatchObject({
      kind: 'remove',
      name: 'Removed connection',
      connectionId: 'e'.repeat(64),
      modelNames: [],
      credential: 'none',
    });
    expect(cold.configurations.find((row) => row.kind === 'provider')).toMatchObject({
      detachModelIds: ['local-model'],
    });
    expect(cold.httpRequests).toBe(0);
    expect(cold.configurations.find((row) => row.kind === 'provider')!.state.phase).toBe('unknown');
  } finally {
    f.close();
  }
}, 30000);
