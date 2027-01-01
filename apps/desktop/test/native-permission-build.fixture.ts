import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { selectProfile } from '@kite-ai/agent/profile';
import { buildDevelopmentService } from '../../../scripts/development/desktop-reload';
import { developmentElectronExecutable } from '../../../scripts/development/node-runtime';
import { directoryLink } from '../../../tests/fixtures/test-filesystem';
import { buildNativeDesktop } from '../scripts/build-native';

export async function buildNativePermissionFixture(
  root: string,
  profile: ReturnType<typeof selectProfile>,
) {
  const repository = resolve(import.meta.dir, '../../..');
  const electron = developmentElectronExecutable(repository);
  const version = await buildDevelopmentService(repository, root, electron);
  const serviceEntry = join(root, 'services', version.id, 'main.js');
  const app = join(root, 'app');
  await buildNativeDesktop(
    {
      serviceEntrypoint: serviceEntry,
      serviceSha256: version.sha256,
      bunExecutable: electron,
      bunSha256: createHash('sha256').update(readFileSync(electron)).digest('hex'),
      buildId: `development-${version.sha256}`,
      apiMajor: 1,
      requiredCapabilities: [
        'sessions',
        'history',
        'commands',
        'permission_controls',
        'permission_grants',
      ],
      profile: { dataRoot: profile.dataRoot, profile: profile.profile },
    },
    app,
    { testDiagnostics: true, nodeService: true },
  );
  // The loose app is outside the checkout, where the profile helper normally resolves Koffi.
  if (!root.startsWith(join(repository, 'apps/desktop/.cache') + sep))
    directoryLink(join(repository, 'packages/agent/node_modules'), join(app, 'node_modules'));
  return { app, electron, serviceEntry };
}
