import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  desktopHistoryOptions,
  isEvaluationProfile,
} from '../../apps/service/src/evaluation-profile';
import { prepareEvaluation } from '../../scripts/release/launch-evaluation';

test('evaluation refuses existing session and Electron roots, including redirected roaming data', () => {
  const root = mkdtempSync(join(tmpdir(), 'evaluation-test-'));
  try {
    const account = { homedir: join(root, 'home'), appData: join(root, 'roaming') };
    mkdirSync(account.homedir);
    mkdirSync(account.appData);
    expect(() => prepareEvaluation([process.execPath, '--debug'], account)).toThrow(
      'evaluation_requires_absolute',
    );
    for (const path of [
      join(account.homedir, '.kite-code'),
      join(account.appData, 'kite-native'),
    ]) {
      mkdirSync(path);
      expect(() => prepareEvaluation([process.execPath], account)).toThrow(
        'evaluation_requires_clean',
      );
      rmSync(path, { recursive: true });
    }
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('each evaluation gets fresh profile, credentials and workspace paths', () => {
  const homedir = realpathSync(mkdtempSync(join(tmpdir(), 'evaluation-test-')));
  try {
    const prepare = () => prepareEvaluation([process.execPath], { appData: homedir, homedir });
    const { env, cwd } = prepare();
    const other = prepare().env.HOME!;
    expect(env.HOME).not.toEqual(other);
    const root = (home: string) => join(home, '.kite-code', 'unified-agent');
    expect(isEvaluationProfile(root(env.HOME!))).toBe(true);
    expect(desktopHistoryOptions(true, root(env.HOME!))).toEqual({});
    expect(desktopHistoryOptions(false, root(homedir))).toEqual({});
    expect(desktopHistoryOptions(true, root(homedir))).toEqual({
      leanHistory: true,
      compactDesktopHistory: true,
    });
    expect(isEvaluationProfile(root(homedir))).toBe(false);
    expect(isEvaluationProfile(root(join(homedir, 'kite-evaluation-empty')))).toBe(false);
    expect(isEvaluationProfile(join(env.HOME!, '.kite-code'))).toBe(false);
    copyFileSync(join(env.HOME!, '.kite-evaluation'), join(other, '.kite-evaluation'));
    expect(isEvaluationProfile(root(other))).toBe(false);
    expect(env.USERPROFILE).toEqual(env.HOME);
    expect(env.CODEX_HOME).toEqual(join(env.HOME!, '.codex'));
    expect(cwd).toEqual(join(env.HOME!, 'workspace'));
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
  } finally {
    rmSync(homedir, { recursive: true });
  }
});
