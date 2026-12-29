import { selectBuildOwner } from '../release/platform-build';

// Hosted Windows jobs may assign new files to Administrators. Use the same
// per-process owner as the release probes, without rewriting existing ACLs.
if (process.env.GITHUB_ACTIONS !== 'true' || process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('windows_startup_runner_required');
selectBuildOwner();
