const releaseVersion = '1.0.161';
const releaseAssets = {
  'win32-x64': {
    name: 'officecli-win-x64.exe',
    bytes: 33558440,
    sha256: '7d0872af30e0b2aa827f4e2eb0761b8852044a1385c8579f9717db8a8b91c357',
  },
  'darwin-arm64': {
    name: 'officecli-mac-arm64',
    bytes: 33933168,
    sha256: '14c71ed62b04e895b0dc4818908ccdc14f6012513350be4ee19c0cbef91fc71b',
  },
  'darwin-x64': {
    name: 'officecli-mac-x64',
    bytes: 34911296,
    sha256: 'fc6497a9a1c36cd54d6a239d7aa102491b5b6c6e69535d414cf3a5a3a54505fc',
  },
} as const;

export function officeCliReleaseAsset(platform = process.platform, arch = process.arch) {
  const target = `${platform}-${arch}`;
  const asset = releaseAssets[target as keyof typeof releaseAssets];
  if (!asset) throw Error(`officecli_target_unsupported:${target}`);
  return {
    ...asset,
    version: releaseVersion,
    executable: platform === 'win32' ? 'officecli.exe' : 'officecli',
    url: `https://github.com/iOfficeAI/OfficeCLI/releases/download/v${releaseVersion}/${asset.name}`,
  };
}

export function packagedOfficeCliRelease() {
  if (process.platform === 'win32' || process.platform === 'darwin') return officeCliReleaseAsset();
  return undefined;
}

export interface OfficeCliPackageEntry {
  version: string;
  asset: string;
  upstreamSha256: string;
  sha256: string;
}

export const officeCliEnvironment = {
  OFFICECLI_SKIP_UPDATE: '1',
  OFFICECLI_NO_AUTO_RESIDENT: '1',
} as const;

export function verifyOfficeCliAsset(
  manifest: { platform?: string; arch?: string; officecli?: OfficeCliPackageEntry },
  expected: ReturnType<typeof officeCliReleaseAsset>,
  file: { isFile(): boolean; size: number },
  digest: () => string | null,
): string {
  const entry = manifest.officecli;
  if (
    manifest.platform !== process.platform ||
    manifest.arch !== process.arch ||
    entry?.version !== expected.version ||
    entry.asset !== expected.name ||
    entry.upstreamSha256 !== expected.sha256 ||
    !file.isFile() ||
    file.size > 64 * 1024 * 1024 ||
    // The macOS signer changes executable bytes and records the final digest.
    (process.platform !== 'darwin' &&
      (entry.sha256 !== expected.sha256 || file.size !== expected.bytes)) ||
    typeof entry.sha256 !== 'string' ||
    digest() !== entry.sha256
  )
    throw Error('officecli_asset_changed');
  return entry.sha256;
}
