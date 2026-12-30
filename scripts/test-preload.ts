import { afterAll } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  privateDirectory,
  removeTemporaryDirectory,
  temporarySocketDirectory,
} from '../tests/fixtures/test-filesystem';
import { markTestHome, retainTestEvidence } from './test-scratch';

// A direct bun test has no parent runner to dispose of its scratch. Bun's afterAll
// does not expose the suite result, so preserve all potential failure evidence.
if (process.platform === 'darwin' && !existsSync(join(tmpdir(), '..', '.kite-job-owner'))) {
  const home = temporarySocketDirectory('kite-job-');
  const tmp = join(home, 'tmp');
  privateDirectory(tmp);
  markTestHome(home);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  afterAll(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    if (!readdirSync(tmp).length) {
      removeTemporaryDirectory(home);
      return;
    }
    retainTestEvidence(home);
  }, 60_000);
}
