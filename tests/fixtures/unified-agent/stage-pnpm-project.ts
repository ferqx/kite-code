// pnpm's package graph must contain real junctions on Windows. Elevated
// GitHub runners otherwise assign newly installed files to Administrators.
// Copy into a new private fixture; never change an installed file or ACL.
import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createPrivateText, privateDirectory } from '../test-filesystem';

const temp = realpathSync(process.argv[2]!);
const from = join(temp, 'kite-pnpm-install'),
  to = join(temp, 'kite-pnpm-project');
if (realpathSync(from) !== from || !lstatSync(from).isDirectory())
  throw Error('invalid_fixture_root');
if (lstatSync(to, { throwIfNoEntry: false })) throw Error('fixture_exists');
const links: Array<[string, string]> = [];
function copy(dir: string) {
  privateDirectory(join(to, dir));
  for (const e of readdirSync(join(from, dir), { withFileTypes: true })) {
    const path = join(dir, e.name);
    const original = join(from, path),
      destination = join(to, path);
    if (e.isSymbolicLink() || lstatSync(original).isSymbolicLink()) {
      const target = relative(from, resolve(dirname(original), readlinkSync(original)));
      if (!target || target === '..' || target.startsWith('..' + sep) || isAbsolute(target))
        throw Error('external_fixture_link');
      links.push([destination, join(to, target)]);
    } else if (e.isDirectory()) copy(path);
    else if (e.isFile() && lstatSync(original).nlink === 1)
      createPrivateText(destination, readFileSync(original));
    else throw Error('invalid_fixture_file');
  }
}
copy('');
for (const [link, target] of links) {
  if (!lstatSync(target).isDirectory()) throw Error('invalid_fixture_package');
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}
