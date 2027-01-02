import { expect } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, nativeTest } from './shell-configuration.fixture';

nativeTest(
  'Auto package scripts use installed dependencies privately and publish only checked outputs',
  async () => {
    const f = await fixture({
      mode: 'auto',
      persistentPermissions: true,
      packagePath: process.env.PATH,
      hostBoundary: true,
      review: 'reject',
      commands: ['npm test', 'bun run build', 'npm run format'],
    });
    try {
      const root = f.workspace;
      mkdirSync(join(root, 'node_modules/demo'), { recursive: true });
      writeFileSync(
        join(root, 'node_modules/demo/index.js'),
        "module.exports='verified-dependency'",
      );
      writeFileSync(
        join(root, 'node_modules/demo/package.json'),
        '{"name":"demo","main":"index.js"}',
      );
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify({
          scripts: {
            test: 'node tasks.js test',
            build: 'bun tasks.js build',
            format: 'node tasks.js format',
          },
        }),
      );
      writeFileSync(join(root, 'input.txt'), 'initial');
      writeFileSync(
        join(root, 'tasks.js'),
        [
          "const fs=require('node:fs'), text=require('demo');",
          "if (fs.existsSync('.env')||process.env.FIXED_VALUE) throw Error('private input');",
          "if(process.argv[2]==='test'){fs.writeFileSync('discard.txt', text);console.error('ENOENT');}",
          "if(process.argv[2]==='build'){fs.mkdirSync('dist');fs.writeFileSync('dist/output.txt',text);}",
          "if(process.argv[2]==='format')fs.writeFileSync('input.txt','formatted');",
          "console.log(process.argv[2]+'-'+text);",
        ].join('\n'),
      );
      writeFileSync(join(root, '.env'), 'synthetic');
      await f.submit();
      await f.runtime.waitForCommand('work', { timeoutMs: 24000 });
      const jobs = (await f.store.listExecutions('s')).filter(
        (e) => e.definitionId === 'shell.command',
      );
      expect(jobs).toHaveLength(3);
      for (const job of jobs) {
        expect(job.status, JSON.stringify(job.result)).toBe('succeeded');
        expect(job.result).toMatchObject({ details: { projectCopy: true } });
      }
      expect(JSON.stringify(f.a.requests[1])).toContain('isolated project copy');
      for (const task of ['test', 'build', 'format'])
        expect(
          JSON.stringify(f.a.requests).includes(task + '-verified-dependency'),
          JSON.stringify(jobs.map((j) => j.result)).slice(0, 3800),
        ).toBe(true);
      expect(existsSync(join(root, 'discard.txt'))).toBe(false);
      expect(readFileSync(join(root, 'dist/output.txt'), 'utf8')).toBe('verified-dependency');
      expect(readFileSync(join(root, 'input.txt'), 'utf8')).toBe('formatted');
      expect((await f.runtime.listInteractions(f.base)).interactions).toHaveLength(0);
      expect(f.a.reviews).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
  30000,
);
