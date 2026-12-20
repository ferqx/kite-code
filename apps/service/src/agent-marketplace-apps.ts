import { isDeepStrictEqual } from 'node:util';
import { pluginApp } from '@kite-ai/plugins';
import {
  appConnectionConfig,
  type MarketplaceAppRelease,
  pluginApps,
} from '@kite-ai/plugins/releases';
import {
  type RegistryPluginContext,
  registryInspection,
  resolveRegistryMcpOptions,
} from './agent-plugin-registry';

// Only stable, numeric X.Y.Z releases are bundled. Git refs and MCP protocol
// versions do not participate in this ordering.
function versionParts(version: string) {
  const parts = version.split('.');
  if (
    parts.length !== 3 ||
    parts.some((part) => !/^(0|[1-9][0-9]*)$/.test(part) || !Number.isSafeInteger(Number(part)))
  )
    throw Error('plugin_app_release_invalid');
  return [Number(parts[0]), Number(parts[1]), Number(parts[2])] as const;
}

type ReleaseVersion = ReturnType<typeof versionParts>;
function newerVersion(a: ReleaseVersion, b: ReleaseVersion) {
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;
}

const initialAppVersion = '0.1.0';
const minimumVersion = versionParts(initialAppVersion);
export function indexPluginReleases(apps: typeof pluginApps) {
  const entries = new Map<
    string,
    {
      id: string;
      latest: MarketplaceAppRelease;
      releases: ReadonlyMap<string, MarketplaceAppRelease>;
    }
  >();
  for (const { id, releases: bundled } of apps) {
    const entryId = `kite-apps:${id}`;
    if (!/^[a-z][a-z0-9-]*$/.test(id) || entries.has(entryId))
      throw Error('plugin_app_release_invalid');
    const releases = new Map<string, MarketplaceAppRelease>();
    let latest: MarketplaceAppRelease | undefined;
    let highest: ReleaseVersion | undefined;
    for (const release of bundled) {
      const parts = versionParts(release.version);
      if (
        releases.has(release.version) ||
        newerVersion(minimumVersion, parts) ||
        (release.previewRevision !== undefined &&
          (release.version !== initialAppVersion ||
            !/^[a-f0-9]{40}$/.test(release.previewRevision)))
      )
        throw Error('plugin_app_release_invalid');
      releases.set(release.version, release);
      if (!release.deferred && (!highest || newerVersion(parts, highest))) {
        highest = parts;
        latest = release;
      }
    }
    if (!latest || !releases.has(initialAppVersion)) throw Error('plugin_app_release_invalid');
    entries.set(entryId, { id, latest, releases });
  }
  return entries;
}

const catalogue = indexPluginReleases(pluginApps);
export const bundledAppVersions: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries([...catalogue].map(([key, app]) => [key, app.latest.version])),
);

// Fixed provenance for the local declarations. No index or package is downloaded.
const registryUrl = 'https://github.com/ferqx/kite-code';

export function isMarketplaceAppEntry(entryId?: string) {
  return entryId?.startsWith('kite-apps:') === true;
}

export function publicAppEndpoint(entryId: string) {
  const endpoint = catalogue.get(entryId)?.latest.endpoint;
  const config = appConnectionConfig(entryId, endpoint);
  if (!config || config.address || pluginApp(entryId)?.retired) return;
  return endpoint;
}

function resolveAppDeclaration(app: string, release: MarketplaceAppRelease) {
  const source = { registryUrl, serverName: `kite-bundled/${app}`, version: release.version };
  const distribution = release.npm
    ? {
        packages: [
          {
            registryType: 'npm',
            identifier: release.npm.identifier,
            version: release.npm.version,
            transport: { type: 'stdio' },
            environmentVariables: release.npm.secretEnvironment.map((name) => ({
              name,
              isRequired: true,
              isSecret: true,
            })),
          },
        ],
      }
    : {
        remotes: [
          {
            type: 'streamable-http',
            url: release.endpoint,
            ...(release.bearer && {
              headers: [
                {
                  name: 'Authorization',
                  value: 'Bearer {token}',
                  isRequired: true,
                  isSecret: true,
                },
              ],
            }),
          },
        ],
      };
  const [option] = resolveRegistryMcpOptions(
    { name: source.serverName, version: release.version, ...distribution },
    source,
  );
  if (option?.status !== 'ready' || option.kind !== (release.npm ? 'npm' : 'streamable-http'))
    throw Error('marketplace_option_unavailable');
  return registryInspection({
    ...source,
    optionId: option.id,
    kind: option.kind,
    component: option.component,
  });
}

export function resolveMarketplaceApp(entryId: string, version?: string) {
  const app = catalogue.get(entryId);
  const release = version === undefined ? app?.latest : app?.releases.get(version);
  if (!app || !release || release.deferred) throw Error('marketplace_entry_missing');
  return resolveAppDeclaration(app.id, release);
}

// This is a prepared source, not an installable release. Profile applications
// currently require a separate connection and verified account receipt for STDIO.
export function resolveDeferredMarketplaceApp(entryId: string, version: string) {
  const app = catalogue.get(entryId);
  const release = app?.releases.get(version);
  if (!app || !release?.deferred) throw Error('marketplace_entry_missing');
  return resolveAppDeclaration(app.id, release);
}

/** A valid registry record still needs to match the exact shipped release of this app. */
export function matchesMarketplaceAppContext(
  entryId: string | undefined,
  context: RegistryPluginContext | undefined,
) {
  if (!entryId || !isMarketplaceAppEntry(entryId)) return true;
  if (!context) return false;
  try {
    const expected = resolveMarketplaceApp(entryId, context.version).context;
    return isDeepStrictEqual(context, expected);
  } catch {
    return false;
  }
}

// A newer client may have written this profile. This only classifies a read
// failure. No unknown version is eligible for execution or publication.
export function isNewerAppRelease(entryId: string | undefined, context: RegistryPluginContext) {
  const app = entryId && catalogue.get(entryId);
  if (
    !app ||
    context.registryUrl !== registryUrl ||
    context.serverName !== `kite-bundled/${app.id}` ||
    context.kind !== 'streamable-http'
  )
    return false;
  return newerVersion(versionParts(context.version), versionParts(app.latest.version));
}

// These receipts preserve the original install and credential identity without
// advertising the provisional release or accepting it on new installations.
export function previewAppVersion(entryId: string | undefined, revision: string) {
  if (!entryId) return;
  const first = catalogue.get(entryId)?.releases.get(initialAppVersion);
  return first?.previewRevision === revision ? first.version : undefined;
}

// The rollback pointer stores an immutable revision. Never infer its version
// from the order of the catalogue or from the version preceding the latest.
export function appVersionForRevision(entryId: string, revision: string) {
  const app = catalogue.get(entryId);
  if (!app) return;
  const preview = previewAppVersion(entryId, revision);
  if (preview) return preview;
  for (const version of app.releases.keys()) {
    if (
      !app.releases.get(version)?.deferred &&
      resolveMarketplaceApp(entryId, version).revision === revision
    )
      return version;
  }
  return undefined;
}

type Connections = readonly {
  name: string;
  transport: string;
  endpoint?: string;
  registryCredential?: string | readonly string[];
}[];

// Both declarations come from trusted, normalized registry inspections. A path
// or credential change needs a separate migration with fresh consent. Only an
// authenticated rollback pointer can select an earlier release.
export function canSwitchAppRelease(
  entryId: string | undefined,
  installed: { mcp: Connections },
  candidate: { revision: string; mcp: Connections },
  kind: 'update' | 'rollback',
) {
  if (!entryId || !isMarketplaceAppEntry(entryId)) return true;
  return (
    installed.mcp.length === 1 &&
    isDeepStrictEqual(installed.mcp, candidate.mcp) &&
    (kind === 'rollback' || candidate.revision === resolveMarketplaceApp(entryId).revision)
  );
}
