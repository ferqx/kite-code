import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import { createBuiltinSkillSources } from '@kite-ai/agent/skills';

function zip(files: Record<string, Buffer>) {
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const path = Buffer.from(name);
    const packed = deflateRawSync(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(offset, 42);
    local.push(header, path, packed);
    central.push(entry, path);
    offset += header.length + path.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

test('the installed helper copies only selected files byte for byte and preserves conflicts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kite-skill-transfer-'));
  const registry = createBuiltinSkillSources();
  try {
    const source = registry.find((entry) => entry.id === 'kite.skill-installer')!.source;
    const summary = (await source.list()).entries[0]!;
    const helper = await source.readResource({
      skillId: summary.id,
      version: summary.version,
      path: 'scripts/install.py',
    });
    const script = join(root, 'install.py');
    writeFileSync(script, helper.body);
    const project = join(root, 'project');
    const local = join(root, 'source');
    const temp = join(root, 'temporary files');
    mkdirSync(temp);
    mkdirSync(project);
    const bytes = Buffer.from([0, 128, 255, 13, 10]);
    for (const name of ['first', 'second', 'unselected', 'interrupted']) {
      const folder = join(local, name);
      mkdirSync(join(folder, 'assets'), { recursive: true });
      writeFileSync(
        join(folder, 'SKILL.md'),
        `---\r\nname: ${name}\r\ndescription: Example\r\n---\r\n正文\r\n`,
      );
      writeFileSync(join(folder, 'assets', 'original.bin'), bytes);
    }
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const run = (paths: string[], input = local, scope = 'project', probe?: string) => {
      const result = Bun.spawnSync([python, '-I', '-B', ...(probe ? ['-c', probe] : []), script], {
        env: {
          ...process.env,
          HOME: root,
          USERPROFILE: root,
          TMPDIR: temp,
          TEMP: temp,
          TMP: temp,
        },
        cwd: project,
        stdin: Buffer.from(JSON.stringify({ scope, local: input, paths })),
      });
      expect(result.stderr.toString()).toBe('');
      expect(readdirSync(temp)).toEqual([]);
      return { status: result.exitCode, rows: JSON.parse(result.stdout.toString()) };
    };
    expect(run(['../first']).status).toBe(1);
    expect(run(['first', 'missing']).status).toBe(1);
    for (const [file, extra] of Object.entries({
      good: 'assets/demo.bin',
      escape: '../outside',
      collision: 'skill.md',
    })) {
      writeFileSync(
        join(root, `${file}.zip`),
        zip({
          'SKILL.md': readFileSync(join(local, 'unselected', 'SKILL.md')),
          [extra]: bytes,
        }),
      );
    }
    for (const name of ['escape', 'collision'])
      expect(run(['.'], join(root, `${name}.zip`)).status).toBe(1);
    expect(readdirSync(project)).toEqual([]);
    const probe = `
import os, runpy, sys
from pathlib import Path
def inspect(event, args):
    if event != "open" or not isinstance(args[0], str) or not args[2] & os.O_CREAT:
        return
    target = Path(args[0])
    if target.name != "original.bin":
        return
    if target.is_relative_to(Path(os.environ["TMPDIR"]).resolve()) and not Path(".kite-code").exists():
        raise OSError("simulated staging failure")
    if target.is_relative_to(Path.cwd()):
        assert not (target.parent.parent / "SKILL.md").exists()
        raise OSError("simulated copy failure")
sys.addaudithook(inspect)
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
`;
    expect(run(['first'], local, 'project', probe)).toMatchObject({
      status: 1,
      rows: [{ error: 'simulated staging failure' }],
    });
    expect(readdirSync(project)).toEqual([]);
    expect(run(['first', 'second'])).toMatchObject({
      status: 0,
      rows: [{ status: 'installed' }, { status: 'installed' }],
    });
    const dest = join(project, '.kite-code', 'skills');
    expect(readdirSync(dest).sort()).toEqual(['first', 'second']);
    expect(run(['interrupted'], local, 'project', probe)).toMatchObject({
      status: 1,
      rows: [{ error: expect.stringContaining('incomplete destination') }],
    });
    expect(readdirSync(join(dest, 'interrupted'))).toEqual(['assets']);
    expect(readFileSync(join(dest, 'first', 'SKILL.md'))).toEqual(
      readFileSync(join(local, 'first', 'SKILL.md')),
    );
    expect(readFileSync(join(dest, 'first', 'assets', 'original.bin'))).toEqual(bytes);
    writeFileSync(join(dest, 'first', 'SKILL.md'), 'local edits');
    expect(run(['first', 'second'])).toMatchObject({
      status: 1,
      rows: [{ status: 'failed' }, { status: 'unchanged' }],
    });
    expect(readFileSync(join(dest, 'first', 'SKILL.md'), 'utf8')).toBe('local edits');
    expect(run(['.'], join(root, 'good.zip')).status).toBe(0);
    expect(readFileSync(join(dest, 'unselected', 'assets', 'demo.bin'))).toEqual(bytes);
    const archive = await new Bun.Archive({
      'bundle/SKILL.md': readFileSync(join(local, 'first', 'SKILL.md')),
      'bundle/example.bin': bytes,
    }).bytes();
    const tar = join(root, 'source.tar');
    writeFileSync(tar, archive);
    writeFileSync(`${tar}.gz`, gzipSync(archive));
    expect(run(['bundle'], tar, 'personal')).toMatchObject({
      status: 0,
      rows: [{ status: 'installed' }],
    });
    expect(run(['bundle'], `${tar}.gz`, 'personal')).toMatchObject({
      status: 0,
      rows: [{ status: 'unchanged' }],
    });
    expect(readFileSync(join(root, '.kite-code', 'skills', 'first', 'example.bin'))).toEqual(bytes);
    expect(readFileSync(join(dest, 'first', 'SKILL.md'), 'utf8')).toBe('local edits');
  } finally {
    await Promise.all(registry.map(({ source }) => source.dispose()));
    rmSync(root, { recursive: true, force: true });
  }
});
