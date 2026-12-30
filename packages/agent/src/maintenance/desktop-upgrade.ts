import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type ProfileOptions, selectProfile, upgradeJournalName } from '../platform/profile';
import { migrateDesktopProfile, reconcileDesktopUpgrade } from './desktop-upgrade-journal';
import { desktopBaseline } from './desktop-upgrade-policy';
import type { UpgradeCatalogue } from './desktop-upgrade-sqlite';

// Ship only reviewed transitions. Never load a migration or a catalogue from a profile or a feed.
const catalogue: UpgradeCatalogue = { releases: [desktopBaseline], migrations: [] };

// Only a verified program pair supplies identities. The release list and all SQL stay in the bundle.
export async function stageProgramData(
  profile: ProfileOptions,
  change: { from: string; to: string; source: string; target: string },
) {
  const { source, target, from, to } = change;
  const a = catalogue.releases.findIndex((r) => r.release === source);
  const b = catalogue.releases.findIndex((r) => r.release === target);
  if (a < 0 || b < 0 || Math.max(a, b) !== catalogue.releases.length - 1)
    throw Error('unsupported_desktop_format');
  const paths = selectProfile(profile);
  if (
    !existsSync(paths.profilePath) &&
    !existsSync(join(paths.coordinationPath, upgradeJournalName))
  )
    return;
  return migrateDesktopProfile({
    profile,
    catalogue,
    programs: { from, to },
    programSource: source,
    target,
    intent: b < a ? 'downgrade' : 'upgrade',
  });
}
export async function prepareDesktopData(
  profile: ProfileOptions,
  target: string = catalogue.releases.at(-1)!.release,
  intent: 'upgrade' | 'downgrade' = 'upgrade',
  candidate?: string,
) {
  const paths = selectProfile(profile);
  if (existsSync(join(paths.coordinationPath, upgradeJournalName)))
    await reconcileDesktopUpgrade(profile, candidate);
  if (!catalogue.releases.some((r) => r.release === target))
    throw Error('unsupported_desktop_format');
  if (!existsSync(paths.databasePath) && !existsSync(join(paths.profilePath, 'profile.json')))
    return;
  // Same-format builds retain normal Store and private database admission without copying a large profile.
  if ((candidate || catalogue.releases.length === 1) && intent === 'upgrade') return;
  return migrateDesktopProfile({ profile, catalogue, target, intent });
}
