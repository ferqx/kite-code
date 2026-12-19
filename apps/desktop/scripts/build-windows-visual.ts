import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export async function buildWindowsVisual(outdir: string) {
  const compiler = process.env.KITE_WINDOWS_MSVC;
  if (!compiler || !isAbsolute(compiler) || realpathSync(compiler) !== compiler)
    throw Error('windows_visual_compiler_unavailable');
  const relativePath = 'kite-window.exe',
    output = join(outdir, relativePath),
    obj = join(outdir, 'kite-window.obj');
  if (!isAbsolute(outdir) || existsSync(output) || existsSync(obj))
    throw Error('windows_visual_output_invalid');
  const child = Bun.spawn(
    [
      compiler,
      '/nologo',
      '/MT',
      '/std:c++17',
      '/O2',
      '/utf-8',
      '/EHsc',
      '/Brepro',
      '/D_WIN32_WINNT=0x0A00',
      join(import.meta.dir, '../native/windows-computer-visual.cc'),
      '/Fo' + obj,
      '/link',
      'user32.lib',
      'gdi32.lib',
      'ole32.lib',
      'oleaut32.lib',
      'uiautomationcore.lib',
      'bcrypt.lib',
      'advapi32.lib',
      '/OUT:' + output,
    ],
    {
      cwd: outdir,
      env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', BUN_OPTIONS: '' },
      stdout: 'inherit',
      stderr: 'inherit',
    },
  );
  const timer = setTimeout(() => child.kill(), 60000);
  try {
    if ((await child.exited) !== 0) throw Error('windows_visual_build_failed');
    return {
      relativePath,
      sha256: createHash('sha256').update(readFileSync(output)).digest('hex'),
    };
  } finally {
    clearTimeout(timer);
    rmSync(obj, { force: true });
  }
}
