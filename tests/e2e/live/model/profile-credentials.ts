import { homedir } from 'node:os';
import { join } from 'node:path';
import { selectProfile } from '@kite-ai/agent/profile';

export function modelCredentialNamespace() {
  const profile = selectProfile({
    dataRoot: join(homedir(), '.kite-code', 'unified-agent'),
    profile: 'default',
  });
  return `profile-${profile.profileAccessKey}`;
}
