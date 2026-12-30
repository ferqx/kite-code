import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { ptyDeadline, spawnTuiPTY } = (await import(
  join(import.meta.dir, '../../../../../apps/cli/test/fixtures/tui-pty')
)) as {
  ptyDeadline<T>(work: Promise<T>, ms: number, message: string): Promise<T>;
  spawnTuiPTY(input: { cmd: string[]; cwd: string; env: NodeJS.ProcessEnv }): {
    readonly ended: boolean;
    host: Pick<Bun.Subprocess, 'kill' | 'exited'>;
    drain(): Promise<void>;
    viewport(): string;
    text(): string;
    key(value: string): Promise<void>;
    close(): void;
  };
};

for (const mode of ['command', 'mcp', 'approve', 'site', 'app'])
  test('actual 80x24 approval keeps options and private draft intact while paging the full scope ' +
    mode, async () => {
    const mcp = mode !== 'command';
    const root = mkdtempSync(join(tmpdir(), 'kite-approval-presentation-'));
    const open = (phase: string) =>
      spawnTuiPTY({
        cmd: [
          process.execPath,
          '--no-install',
          join(import.meta.dir, 'approval-presentation.fixture.tsx'),
          root,
          phase,
        ],
        cwd: root,
        env: { HOME: root, LANG: 'C.UTF-8' },
      });
    let owned = open(mode);
    const frames: string[] = [];
    async function wait(text: string) {
      const end = Date.now() + 8000;
      for (;;) {
        await owned.drain();
        const frame = owned.viewport();
        if (frame.includes(text)) {
          frames.push(frame);
          return frame;
        }
        if (owned.ended || Date.now() > end)
          throw Error(`approval_frame_missing:${text}\n${frame}\n${owned.text().slice(-2000)}`);
        await Bun.sleep(30);
      }
    }
    async function key(value: string) {
      await owned.key(value);
      await Bun.sleep(80);
    }
    try {
      await wait('❯');
      await key('original');
      await key('\r');
      if (mode === 'site' || mode === 'app') {
        const label = mode === 'site' ? '允许访问此网站' : '允许操作此应用';
        const card = await wait('❯ ' + label);
        expect(card).toContain(mode === 'site' ? 'https://example.org' : 'Preview');
        expect(card).not.toMatch(/允许一次|允许后续执行|\/private|secret=1/);
        await key('\x1b[B');
        await owned.drain();
        expect(owned.viewport()).not.toContain('❯ ' + label);
        await key('\x1b[A');
        await wait('❯ ' + label);
        await key('\r');
        expect(await wait('Recorded response')).not.toContain('❯ ' + label);
        owned.host.kill('SIGTERM');
        expect(await ptyDeadline(owned.host.exited, 5000, 'access_exit')).toBe(0);
        const facts = JSON.parse(readFileSync(join(root, 'facts.json'), 'utf8'));
        expect(facts).toMatchObject({ effects: 1, posts: 1, calls: 2 });
        expect(facts.interactions[0].request.options).toHaveLength(1);
        expect(facts.interactions[0].answer.optionId).toBe(
          facts.interactions[0].request.options[0].optionId,
        );
        return;
      }
      const onceLabel = '允许一次';
      const once = await wait('❯ ' + onceLabel);
      const label = mcp ? '允许后续执行' : '本会话内相同命令';
      expect(once).toContain(label);
      if (mcp) expect(once).toContain('Records · lookup');
      await key('private 草稿🙂');
      await wait('private 草稿🙂');
      await key('\x1b[B');
      const scope = await wait('❯ ' + label);
      expect(scope).toContain(onceLabel);
      if (!mcp) {
        expect(scope).toContain('完整范围第1行');
        expect(scope).toContain('private 草稿🙂');
        expect(scope).toContain('PgUp / PgDn');
        // The final detail must be reachable without changing or submitting the original choice.
        let last = scope;
        for (let n = 0; n < 5 && !last.includes('完整范围第35行'); n++) {
          await key('\x1b[6~');
          await owned.drain();
          last = owned.viewport();
          frames.push(last);
        }
        expect(last).toContain('完整范围第35行');
        expect(last).toContain('❯ ' + label);
        expect(last).toContain('private 草稿🙂');
      }
      await key('\x1b[A');
      const restored = await wait('❯ ' + onceLabel);
      expect(restored).toContain(mcp ? 'Records · lookup' : 'fixture.command');
      if (mcp) {
        expect(scope).toContain('private 草稿🙂');
        expect(scope).not.toMatch(/两名|完整范围|搜索词和页码/);
        expect(scope.match(/允许后续执行/g)).toHaveLength(1);
        expect(frames.join('')).not.toContain('PRIVATE_MCP_');
      }
      expect(restored).toContain('private 草稿🙂');
      expect(restored).not.toContain('完整范围第35行');
      expect(restored).not.toContain('observexecute');
      if (mode === 'approve') {
        await key('\x1b[B');
        await wait('❯ 允许后续执行');
        // A private card draft has priority over Enter. It cannot accidentally grant anything.
        await key('\r');
        expect(await wait('private 草稿🙂')).toContain('❯ 允许后续执行');
        for (const _ of Array.from('private 草稿🙂')) await key('\x7f');
        await key('\r');
        const finished = await wait('Recorded response');
        expect(finished).not.toContain('private 草稿🙂');
        expect(finished).not.toContain('❯ 允许后续执行');
        owned.host.kill('SIGTERM');
        expect(await ptyDeadline(owned.host.exited, 5000, 'approval_warm_exit')).toBe(0);
        owned.close();
        const warm = JSON.parse(readFileSync(join(root, 'facts.json'), 'utf8'));
        expect(warm).toMatchObject({ effects: 1, posts: 1, calls: 2 });
        expect(warm.interactions[0].answer.optionId).toBe(
          warm.interactions[0].request.options[1].optionId,
        );
        owned = open('cold');
        const history = await wait('Recorded response');
        expect(history).not.toMatch(/❯ 允许后续执行|PRIVATE_MCP_/);
        owned.host.kill('SIGTERM');
        expect(await ptyDeadline(owned.host.exited, 5000, 'approval_cold_exit')).toBe(0);
        const cold = JSON.parse(readFileSync(join(root, 'facts.json'), 'utf8'));
        expect(cold).toMatchObject({ effects: 0, posts: 0, calls: 0 });
        expect(cold.interactions).toEqual(warm.interactions);
        return;
      }
      await key('\x03');
      const cancelled = await wait('Current task · Cancelled');
      expect(cancelled).not.toContain('(queued)');
      expect(cancelled).not.toContain('Ran:');
      owned.host.kill('SIGTERM');
      expect(await ptyDeadline(owned.host.exited, 5000, 'approval_fixture_exit')).toBe(0);
      const facts = JSON.parse(readFileSync(join(root, 'facts.json'), 'utf8'));
      expect(facts.effects).toBe(0);
      expect(facts.posts).toBe(0);
      expect(facts.interactions).toHaveLength(1);
      expect(facts.interactions[0]).toMatchObject({ state: 'cancelled', answer: null });
      expect(frames.every((frame) => frame.split('\n').length === 24)).toBe(true);
    } finally {
      if (!owned.ended) {
        owned.host.kill('SIGTERM');
        await ptyDeadline(owned.host.exited, 5000, 'approval_fixture_cleanup');
      }
      owned.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);
