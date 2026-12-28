import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { AgentClient } from '@kite-ai/client';
import { startService } from '../../src';
import { localDocument } from '../../src/configuration/document-origin';
import { fixture, nativeTest, type ShellStep, until } from './shell-configuration.fixture';

const dist = join(import.meta.dir, '../../../../packages/agent/dist');
const office = {
  helper: join(dist, 'tools/documents/kite-documents.js'),
  bin: join(dist, 'platform/process/tools'),
};
const options = {
  office,
  persistentPermissions: true,
  hostBoundary: true,
  mode: 'auto',
  review: 'reject',
} as const;
const stage = (name: string) =>
  `"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" stage --input '${name}'`;

nativeTest(
  'the fixed workspace variable from a real model request keeps the root origin even in a subdirectory',
  async () => {
    const name = '城市通勤.pptx';
    const command =
      '"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" stage --input "$KITE_WORKSPACE_DIR/城市通勤.pptx"';
    const f = await fixture({ ...options, commands: [command] });
    try {
      const dir = join(f.workspace, 'reports');
      mkdirSync(dir);
      writeFileSync(join(dir, name), 'decoy');
      writeFileSync(join(f.workspace, name), 'root');
      f.a.workdir(dir);
      await f.submit();
      await f.done();
      const job = (await f.store.listExecutions('s')).find(
        (e) => e.definitionId === 'shell.command',
      );
      expect(job?.reference).toMatchObject({ documentOrigin: { path: name } });
      const target = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      const record = await f.runtime.resolveOutputFile({ ...f.base, target });
      expect(record.reference.hash).toBe(createHash('sha256').update('root').digest('hex'));
    } finally {
      await f.close();
    }
  },
  30000,
);

for (const subdir of ['', 'reports']) {
  nativeTest(
    `stage binds the exact saved file with explicit workdir "${subdir || '.'}"`,
    async () => {
      const name = '统计 #1 (已核对).xlsx';
      const f = await fixture({ ...options, commands: [stage(name)] });
      try {
        const dir = join(f.workspace, subdir);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(f.workspace, name), 'other');
        writeFileSync(join(dir, name), 'saved');
        f.a.workdir(dir);
        await f.submit();
        await f.done();
        const target = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
        const record = await f.runtime.resolveOutputFile({ ...f.base, target });
        expect(target.replyKeys).toBeUndefined();
        const runPage = await f.runtime.queryOutputFiles({
          ...f.base,
          runId: target.ownerRunId,
          includeReplyKeys: true,
          includePathKey: true,
        });
        const keys = [join(subdir, name), join(dir, name)].map((path) =>
          createHash('sha256')
            .update(JSON.stringify([target.storeId, 's', path.split(sep).join('/')]))
            .digest('hex'),
        );
        expect(runPage.items[0]?.replyKeys).toEqual(keys);
        const rootKey = createHash('sha256')
          .update(JSON.stringify([target.storeId, 's', 'collection', name]))
          .digest('hex');
        expect(runPage.items[0]?.pathKey === rootKey).toBe(!subdir);
        expect(JSON.stringify(runPage)).not.toContain(f.workspace);
        const scope = { ...f.base, workspace: f.workspace, protectedPaths: [], bases: new Map() };
        const job = await f.runtime.getExecution(record.sourceExecutionId);
        expect(job?.reference).toMatchObject({
          documentOrigin: { path: subdir ? `${subdir}/${name}` : name },
        });
        writeFileSync(join(dir, name), 'edited');
        const latest = await localDocument(
          f.runtime,
          scope,
          's',
          record,
          new AbortController().signal,
        );
        expect(new TextDecoder().decode(latest.bytes)).toBe('edited');
        const archived = await f.runtime.readArtifact({
          ...f.base,
          refId: record.reference.id,
          scope: record.reference.scope,
        });
        expect(new TextDecoder().decode(archived.content)).toBe('saved');
      } finally {
        await f.close();
      }
    },
    30000,
  );
}

nativeTest(
  'a failed project write cannot stage its previous bytes as a revision or prevent unrelated delivery',
  async () => {
    const name = '统计表.xlsx';
    const commands = ['python3 fix.py', stage(name), stage('other.xlsx')];
    const f = await fixture({ ...options, commands });
    try {
      writeFileSync(join(f.workspace, name), 'old');
      writeFileSync(join(f.workspace, 'other.xlsx'), 'other');
      writeFileSync(
        join(f.workspace, 'fix.py'),
        "from pathlib import Path\nPath('统计表.xlsx').write_bytes(b'new')\n",
      );
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 20000 });
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs[0]?.result).toMatchObject({ content: 'project_changes_not_published' });
      expect(readFileSync(join(f.workspace, name), 'utf8')).toBe('old');
      const files = await until(async () => {
        const page = await f.runtime.queryOutputFiles(f.base);
        return page.items.some((i) => i.name === 'other.xlsx') ? page.items : undefined;
      });
      expect(jobs[1]?.status).toBe('failed');
      expect(jobs[1]?.result).toMatchObject({ content: 'document_version_conflict' });
      expect(files.map((i) => i.name)).toEqual(['other.xlsx']);
      commands.splice(0, commands.length, stage(name));
      await f.submit('next');
      await f.done('next');
      const next = await until(async () =>
        (await f.runtime.queryOutputFiles(f.base)).items.find((i) => i.name === name),
      );
      expect(next.ownerRunId).not.toBe(files[0]!.ownerRunId);
    } finally {
      await f.close();
    }
  },
  35000,
);

nativeTest(
  'a delayed collector keeps published bytes and exposes the same scoped keys through both HTTP reads',
  async () => {
    const name = '最终 版.pptx';
    const f = await fixture({
      ...options,
      delayCollection: true,
      commands: [
        'printf version1 > "$KITE_SCRATCH_DIR/draft.pptx"',
        `"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" publish --input 'draft.pptx' --out '${name}'`,
      ],
    });
    const profile = {
      dataRoot: f.profile.dataRoot,
      name: f.profile.profile,
      accessKey: f.profile.profileAccessKey,
    };
    const service = await startService({
      runtime: f.runtime,
      permissionManagement: f.permissionManagement,
      subjectId: f.base.subjectId,
      profile,
      buildId: 'document-delivery',
    });
    try {
      const client = new AgentClient({
        endpoint: service.endpoint,
        token: service.bootstrap.token,
        expected: { profile, apiMajor: 1, requiredCapabilities: ['commands', 'output_files'] },
      });
      await client.connect();
      const scope = { storeId: f.base.expectedStoreId, sessionId: 's' };
      await f.submit();
      await f.done();
      const jobs = (await f.store.listExecutions('s')).filter(
        (j) => j.definitionId === 'shell.command',
      );
      expect(jobs.map((j) => j.status)).toEqual(['succeeded', 'succeeded']);
      expect((await client.queryOutputFiles({ scope })).items).toEqual([]);
      expect(readFileSync(join(f.workspace, name), 'utf8')).toBe('version1');
      writeFileSync(join(f.workspace, name), 'version2');
      f.releaseCollection();
      const target = await until(async () => (await client.queryOutputFiles({ scope })).items[0]);
      expect(target.replyKeys).toBeUndefined();
      const runId = target.ownerRunId;
      const page = await client.queryOutputFiles({ scope, runId });
      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.replyKeys).toHaveLength(2);
      const session = (await f.store.getSession('s'))!;
      const query = {
        storeId: scope.storeId,
        contextSelectionId: session.contextSelectionId,
        upperSeq: session.nextSeq,
      };
      const history = await client.readConversationWindow('s', query);
      expect(history.outputs?.find((o) => o.runId === runId)?.items).toMatchObject(page.items);
      const old = await fetch(
        `${service.endpoint}/v1/sessions/s/conversation-window?${new URLSearchParams(query)}`,
        {
          headers: {
            authorization: `Bearer ${service.bootstrap.token}`,
            'x-kite-conversation-output-files': '1',
          },
        },
      );
      expect(old.ok).toBe(true);
      const previous = await old.json();
      expect(previous.outputs[0].items[0].fileId).toBe(target.fileId);
      expect(JSON.stringify(previous.outputs)).not.toContain('replyKeys');
      const record = await f.runtime.resolveOutputFile({ ...f.base, target });
      expect(record.reference.hash).toBe(createHash('sha256').update('version1').digest('hex'));
      expect(
        (await f.store.listExecutions('s')).filter((j) => j.definitionId === 'shell.command'),
      ).toHaveLength(2);
    } finally {
      f.releaseCollection();
      await service.close();
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'same-named deliveries from different directories remain distinct through serial updates',
  async () => {
    const a = 'a/report.xlsx',
      b = 'b/report.xlsx';
    const f = await fixture({ ...options, commands: [stage(a), stage(b), stage(a)] });
    try {
      for (const dir of ['a', 'b']) {
        mkdirSync(join(f.workspace, dir));
        writeFileSync(join(f.workspace, dir, 'report.xlsx'), 'same bytes');
      }
      await f.submit();
      await f.done();
      const page = await until(async () => {
        const p = await f.runtime.queryOutputFiles({ ...f.base, includePathKey: true });
        return p.collections.length === 3 && p.collections.every((c) => c.state === 'ready')
          ? p
          : undefined;
      });
      expect(page.items).toHaveLength(2);
      expect(new Set(page.items.map((i) => i.pathKey)).size).toBe(2);
      const records = await Promise.all(
        page.items.map((target) => f.runtime.resolveOutputFile({ ...f.base, target })),
      );
      const jobs = (await f.store.listExecutions('s')).filter(
        (j) => j.definitionId === 'shell.command',
      );
      expect(records.map((r) => r.sourceExecutionId).sort()).toEqual(
        jobs
          .slice(1)
          .map((j) => j.id)
          .sort(),
      );
    } finally {
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'a later successful project correction clears the same-turn conflict for that path',
  async () => {
    const name = 'report.md';
    const f = await fixture({
      ...options,
      commands: ['python3 broken.py', stage(name), 'python3 correct.py', stage(name)],
    });
    try {
      writeFileSync(join(f.workspace, name), 'original');
      for (const [script, text, exit] of [
        ['broken', 'incomplete', 1],
        ['correct', 'final', 0],
      ] as const)
        writeFileSync(
          join(f.workspace, script + '.py'),
          `from pathlib import Path\nPath('report.md').write_text('${text}')\nraise SystemExit(${exit})\n`,
        );
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 20000 });
      const jobs = (await f.store.listExecutions('s')).filter(
        (j) => j.definitionId === 'shell.command',
      );
      expect(jobs.map((j) => j.status)).toEqual(['failed', 'failed', 'succeeded', 'succeeded']);
      expect(jobs[1]?.result).toMatchObject({ content: 'document_version_conflict' });
      const target = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      const record = await f.runtime.resolveOutputFile({ ...f.base, target });
      expect(record.reference.hash).toBe(createHash('sha256').update('final').digest('hex'));
    } finally {
      await f.close();
    }
  },
  30000,
);

for (const action of ["write_bytes(b'new')", 'unlink()']) {
  nativeTest(
    `a nonzero project process cannot deliver the unchanged original after ${action}`,
    async () => {
      const f = await fixture({
        ...options,
        commands: ['python3 change.py', stage('report.xlsx')],
      });
      try {
        writeFileSync(join(f.workspace, 'report.xlsx'), 'original');
        writeFileSync(
          join(f.workspace, 'change.py'),
          `from pathlib import Path\nPath('report.xlsx').${action}\nraise SystemExit(4)\n`,
        );
        await f.submit();
        await f.done();
        const jobs = (await f.store.listExecutions('s')).filter(
          (j) => j.definitionId === 'shell.command',
        );
        expect(jobs[0]?.status).toBe('failed');
        expect(jobs[1]?.result).toMatchObject({ content: 'document_version_conflict' });
        expect(readFileSync(join(f.workspace, 'report.xlsx'), 'utf8')).toBe('original');
        expect((await f.runtime.queryOutputFiles(f.base)).items).toEqual([]);
      } finally {
        await f.close();
      }
    },
    30000,
  );
}

nativeTest(
  'Auto declines private HTML without blocking delivery from the verified absolute scratch directory',
  async () => {
    const root = (results: { content: string }[]) => {
      const output = JSON.parse(results[0]!.content).output.trim();
      expect(output).toContain('kite-scratch-');
      return output as string;
    };
    const f = await fixture({
      ...options,
      commands: [
        'printf synthetic > report.xlsx && printf private > preview.html && pwd',
        (results) => ({ name: 'read_file', input: { path: join(root(results), 'preview.html') } }),
        (results) => ({
          name: 'exec_command',
          input: {
            cmd: `"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" publish --input 'report.xlsx' --out 'report.xlsx'`,
            workdir: root(results),
          },
        }),
      ],
    });
    try {
      f.a.workdir('$KITE_SCRATCH_DIR');
      await f.submit();
      await f.done();
      expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      const read = (await f.store.listExecutions('s')).find((e) => e.definitionId === 'files.read');
      expect(read?.authorization?.dispatched).toBe(false);
      expect(JSON.stringify(read?.result)).toContain('private_html_preview');
      expect(f.a.reviews).toHaveLength(0);
      const target = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      expect(target.name).toBe('report.xlsx');
    } finally {
      await f.close();
    }
  },
  20000,
);

nativeTest(
  'Auto exposes verified scratch programs consistently and binds private files only to a single authorized read',
  async () => {
    const helper = '"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER"';
    const commands = [
      'printf 649 > "$KITE_SCRATCH_DIR/quote.xlsx"',
      `${helper} publish --input 'quote.xlsx' --out 'quote.xlsx'`,
    ];
    const f = await fixture({ ...options, commands });
    try {
      f.a.workdir('$KITE_SCRATCH_DIR');
      await f.submit();
      await f.done();
      const original = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      commands.splice(
        0,
        commands.length,
        `${helper} history --input latest`,
        `test -x "$KITE_DOCUMENTS_BUN" && test -r "$KITE_DOCUMENTS_HELPER" && /usr/bin/env`,
        `set -e\n${helper} history --input latest`,
        `pwd && ${helper} history --input latest`,
        `result=$( ${helper} history --input latest ) && printf '%s' "$result"`,
        `set -eu\n${helper} checkout --input '${original.fileId}'`,
        `test "$(cat version-${original.fileId}.xlsx)" = 649 && test -x "$KITE_DOCUMENTS_BUN" && test -r "$KITE_DOCUMENTS_HELPER"`,
        `test ! -e "$KITE_OUTPUT_DIR/../session-document.json" && test ! -e "$KITE_OUTPUT_DIR/../session-document.bin" && test ! -e "$KITE_OUTPUT_DIR/../document-bases.json"`,
        `if ${helper} history --input latest; then exit 1; fi; test ! -e "$KITE_OUTPUT_DIR/../session-document.json"`,
      );
      await f.submit('next');
      await f.done('next');
      const jobs = (await f.store.listExecutions('s')).filter(
        (j) => j.definitionId === 'shell.command',
      );
      expect(jobs.map((j) => j.status)).toEqual(Array(11).fill('succeeded'));
      const probe = await f.store.listExecutionOutput({
        executionId: jobs[3]!.id,
        afterSeq: '0',
        limit: 30,
      });
      const keys = probe.items
        .map((x) => x.content)
        .join('')
        .split('\n')
        .map((line) => line.split('=')[0]);
      expect(keys).toContain('KITE_DOCUMENTS_HELPER');
      expect(keys).not.toContain('KITE_WORKSPACE_DIR');
      for (const job of [jobs[2]!, ...jobs.slice(4, 7)]) {
        const history = await f.store.listExecutionOutput({
          executionId: job.id,
          afterSeq: '0',
          limit: 10,
        });
        expect(history.items.map((x) => x.content).join('')).toContain(original.fileId);
      }
      expect(f.a.reviews).toHaveLength(0);
      expect((await f.runtime.queryOutputFiles(f.base)).items).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
  30000,
);

nativeTest(
  'Auto publishes from its own scratch and rechecks only checked out originals on revision',
  async () => {
    const helper = '"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER"';
    const commands: (string | { cmd: string })[] = [
      'printf 649 > "$KITE_SCRATCH_DIR/报价单.xlsx"',
      `${helper} publish --input '报价单.xlsx' --out '报价单.xlsx'`,
    ];
    const f = await fixture({ ...options, commands });
    try {
      f.a.workdir('$KITE_SCRATCH_DIR');
      await f.submit();
      await f.done();
      const original = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      expect(original.name).toBe('报价单.xlsx');
      const jobs = async () =>
        (await f.store.listExecutions('s')).filter((j) => j.definitionId === 'shell.command');
      const { details: scratch } = (await jobs())[0]!.result as {
        details: { executionCwd: string };
      };
      expect(scratch.executionCwd).toContain('kite-scratch-');
      f.a.workdir(undefined);
      commands.splice(
        0,
        commands.length,
        `${helper} checkout --input '${original.fileId}'`,
        { cmd: `printf 638 > "$KITE_SCRATCH_DIR/version-${original.fileId}.xlsx"` },
        `${helper} publish --input 'version-${original.fileId}.xlsx' --out '新版.xlsx'`,
      );
      await f.submit('next');
      await f.done('next');
      const completed = await jobs();
      expect(
        completed.map((j) => j.status),
        JSON.stringify(
          completed.filter((j) => j.status !== 'succeeded').map((j) => j.result),
        ).slice(0, 800),
      ).toEqual(Array(5).fill('succeeded'));
      const files = await until(async () => {
        const page = await f.runtime.queryOutputFiles(f.base);
        return page.items.length === 2 ? page.items : undefined;
      });
      for (const [name, text] of [
        ['报价单.xlsx', '649'],
        ['新版.xlsx', '638'],
      ] as const) {
        const target = files.find((row) => row.name === name)!;
        const file = await f.runtime.resolveOutputFile({ ...f.base, target });
        const archived = await f.runtime.readArtifact({
          ...f.base,
          refId: file.reference.id,
          scope: file.reference.scope,
        });
        expect(new TextDecoder().decode(archived.content)).toBe(text);
        expect(readFileSync(join(f.workspace, name), 'utf8')).toBe(text);
      }
      expect(f.a.reviews).toHaveLength(0);
      expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  45000,
);

nativeTest(
  'Auto rejects a changed original after checkout and preserves the archived delivery',
  async () => {
    const helper = '"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER"';
    const commands: ShellStep[] = [stage('original.pptx')];
    const f = await fixture({ ...options, commands });
    try {
      const source = join(f.workspace, 'original.pptx');
      writeFileSync(source, 'delivered');
      await f.submit();
      await f.done();
      const target = await until(async () => (await f.runtime.queryOutputFiles(f.base)).items[0]);
      commands.splice(0, commands.length, `${helper} checkout --input '${target.fileId}'`, () => {
        writeFileSync(source, 'edited in another application');
        return {
          name: 'exec_command',
          input: {
            cmd: `${helper} publish --input 'version-${target.fileId}.pptx' --out 'revision.pptx'`,
            workdir: '$KITE_SCRATCH_DIR',
          },
        };
      });
      await f.submit('next');
      await f.done('next');
      const jobs = (await f.store.listExecutions('s')).filter(
        (j) => j.definitionId === 'shell.command',
      );
      expect(jobs.map((job) => job.status)).toEqual(['succeeded', 'succeeded', 'failed']);
      const output = await f.store.listExecutionOutput({
        executionId: jobs[2]!.id,
        afterSeq: '0',
        limit: 20,
      });
      expect(output.items.map((row) => row.content).join('')).toContain(
        'document_version_conflict',
      );
      expect(readFileSync(source, 'utf8')).toBe('edited in another application');
      expect(existsSync(join(f.workspace, 'revision.pptx'))).toBe(false);
      expect((await f.runtime.queryOutputFiles(f.base)).items.map((item) => item.fileId)).toEqual([
        target.fileId,
      ]);
      const saved = await f.runtime.resolveOutputFile({ ...f.base, target });
      expect(saved.reference.hash).toBe(createHash('sha256').update('delivered').digest('hex'));
      expect(f.a.reviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  30000,
);
