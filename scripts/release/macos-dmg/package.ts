import { createHash } from 'node:crypto';
import {
  cpSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { acquireArtifactAccess } from '@kite-ai/agent/artifact-access';
import { verifyNativeRuntimeBundle } from '@kite-ai/service/native-runtime-assets';
import { macosDesktopRuntimeEntries } from '@kite-ai/service/runtime-assets';
import { verifyPackagedGoogleOAuth } from '../../../apps/desktop/scripts/google-oauth-package';
import { verifyDesktopCoreBaseline } from '../../../packages/agent/src/maintenance/desktop-upgrade-policy';
import { verifyDesktopUndici } from '../desktop-runtime';
import { runNativeRelease } from '../native';
import { rejectBundleOutput } from '../terminal-paths';
import {
  assertDeveloperIdIdentity,
  createMacosCodeSigner,
  type MacosCodeSigner,
  notarizeMacosApp,
  notarizeMacosImage,
  verifyStapledApp,
} from './code-signing';
import { launcherDeploymentTarget, macosMinimumSystemVersion } from './mach-o';
import { verifyMacosRendererPages } from './renderer-pages';

const appName = 'Kite';
const launcher = `#!/bin/sh
set -eu
unset NODE_PATH NODE_OPTIONS BUN_OPTIONS ELECTRON_RUN_AS_NODE
root=$(CDPATH= cd -P -- "\${0%/*}/../Resources/native" && pwd -P)
exec "$root/electron/Electron.app/Contents/MacOS/Electron" "$root/app" "$@"
`;

function bundlePlist(version: string, minimumSystemVersion: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDisplayName</key><string>${appName}</string>
<key>CFBundleExecutable</key><string>KiteDesktop</string>
<key>CFBundleIconFile</key><string>KiteDesktop.icns</string>
<key>CFBundleIdentifier</key><string>com.kitecode.desktop</string>
<key>CFBundleName</key><string>${appName}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>CFBundleVersion</key><string>${version}</string>
<key>LSMinimumSystemVersion</key><string>${minimumSystemVersion}</string>
</dict></plist>
`;
}

export function archiveApplication(app: string, zip: string) {
  return run(
    ['/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, zip],
    'macos_update_zip_build_failed',
  );
}

async function imageDigest(image: string) {
  const checksum = createHash('sha256');
  for await (const bytes of createReadStream(image)) checksum.update(bytes);
  return checksum.digest('hex');
}

async function run(command: string[], failure: string) {
  const child = Bun.spawn(command, { stdin: 'ignore', stdout: 'ignore', stderr: 'inherit' });
  if ((await child.exited) !== 0) throw Error(failure);
}

type MacosDmgInputs = Readonly<Partial<Record<'directory' | 'native' | 'electron', string>>>;

export async function buildMacosDmg(
  root: string,
  values: MacosDmgInputs & Readonly<Partial<Record<'signing-identity' | 'notary-profile', string>>>,
) {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
    throw Error('macos_dmg_target_unsupported');
  const identity = values['signing-identity'];
  const profile = values['notary-profile'];
  if (!identity && !profile) return buildMacosDmgCandidate(root, values);
  if (!identity || !profile || values.native) throw Error('release_arguments_invalid');
  assertDeveloperIdIdentity(identity);
  return buildMacosDmgCandidate(root, values, {
    code: createMacosCodeSigner(identity),
    notarize: (image) => notarizeMacosImage(image, profile),
    notarizeApp: (zip, app) => notarizeMacosApp(zip, app, profile),
  });
}

export async function buildMacosDmgCandidate(
  root: string,
  values: MacosDmgInputs,
  signing?: {
    code: MacosCodeSigner;
    notarize?: (image: string) => string;
    notarizeApp?: (zip: string, app: string) => string;
  },
) {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
    throw Error('macos_dmg_target_unsupported');
  if (signing && process.arch !== 'arm64') throw Error('macos_signing_requires_macos_arm64');
  if (values.native && (values.electron || signing)) throw Error('release_arguments_invalid');

  const requested = resolve(
    values.directory ??
      join(root, 'dist/macos-dmg', new Date().toISOString().replace(/[:.]/g, '-')),
  );
  const source = values.native ? realpathSync(resolve(values.native)) : undefined;
  if (source) rejectBundleOutput(source, requested);
  mkdirSync(dirname(requested), { recursive: true });
  const parent = realpathSync(dirname(requested));
  const output = join(parent, basename(requested));
  if (lstatSync(output, { throwIfNoEntry: false })) throw Error('macos_dmg_destination_exists');
  const work = mkdtempSync(join(parent, '.kite-dmg-'));
  try {
    const candidate = source ?? join(work, 'native');
    if (!source) {
      await runNativeRelease(
        [
          'build',
          '--directory',
          candidate,
          '--desktop-only',
          'true',
          ...(values.electron ? ['--electron', resolve(values.electron)] : []),
        ],
        root,
        signing
          ? {
              macosSignElectron: signing.code.signElectron,
              macosTerminalSigning: { sign: signing.code.sign },
            }
          : {},
      );
    }

    const volume = join(work, 'volume');
    const app = join(volume, `${appName}.app`);
    const contents = join(app, 'Contents');
    const resources = join(contents, 'Resources');
    const stagedNative = join(resources, 'native');
    mkdirSync(join(contents, 'MacOS'), { recursive: true });
    mkdirSync(resources);
    const executable = join(contents, 'MacOS/KiteDesktop');
    if (signing) {
      await run(
        [
          '/usr/bin/xcrun',
          'clang',
          '-arch',
          'arm64',
          `-mmacosx-version-min=${launcherDeploymentTarget}`,
          '-O2',
          join(import.meta.dir, 'launcher.c'),
          '-o',
          executable,
        ],
        'macos_dmg_launcher_build_failed',
      );
      const updateHelper = join(contents, 'MacOS/KiteUpdate');
      await run(
        [
          '/usr/bin/xcrun',
          'clang',
          '-arch',
          'arm64',
          `-mmacosx-version-min=${launcherDeploymentTarget}`,
          '-O2',
          '-fobjc-arc',
          '-framework',
          'AppKit',
          '-framework',
          'Security',
          join(import.meta.dir, 'update.m'),
          '-o',
          updateHelper,
        ],
        'macos_dmg_update_helper_build_failed',
      );
      signing.code.sign(updateHelper, 'code');
    } else writeFileSync(executable, launcher, { mode: 0o755 });
    writeFileSync(join(resources, '.use-native.lock'), '', { mode: 0o600 });
    symlinkSync('/Applications', join(volume, 'Applications'));

    const outer = acquireArtifactAccess({ root: candidate, mode: 'shared' });
    const bundle = (() => {
      try {
        const inner = acquireArtifactAccess({ root: join(candidate, 'terminal'), mode: 'shared' });
        try {
          const original = verifyNativeRuntimeBundle(candidate);
          const { files, links, directories } = original.manifest;
          if (
            original.manifest.target.arch !== process.arch ||
            !original.terminal.manifest.electronRuntime ||
            original.terminal.manifest.entries.service !== macosDesktopRuntimeEntries.service ||
            [
              ...files.map(({ path }) => path),
              ...links.map(({ path }) => path),
              ...directories,
            ].some((path) => path.split('/').some((part) => part.toLowerCase() === 'node_modules'))
          )
            throw Error('macos_dmg_requires_desktop_runtime');
          cpSync(candidate, stagedNative, { recursive: true, verbatimSymlinks: true });
          const copied = verifyNativeRuntimeBundle(stagedNative);
          if (copied.digest !== original.digest) throw Error('macos_dmg_candidate_changed');
          return copied;
        } finally {
          inner.release();
        }
      } finally {
        outer.release();
      }
    })();

    verifyDesktopUndici(join(stagedNative, 'terminal'));
    verifyMacosRendererPages(stagedNative, bundle.manifest.files);
    await verifyPackagedGoogleOAuth(join(stagedNative, 'app'), process.env);
    const version = bundle.terminal.manifest.productVersion;
    if (!/^\d+\.\d+\.\d+$/u.test(version)) throw Error('macos_dmg_product_version_invalid');
    const minimumSystemVersion = macosMinimumSystemVersion(stagedNative, [
      ...bundle.manifest.files,
      ...bundle.terminal.manifest.files.map(({ path, size }) => ({
        path: `terminal/${path}`,
        size,
      })),
    ]);
    writeFileSync(join(contents, 'Info.plist'), bundlePlist(version, minimumSystemVersion));
    cpSync(join(root, 'apps/desktop/app-icon.icns'), join(resources, 'KiteDesktop.icns'));
    await run(
      ['/usr/bin/python3', join(import.meta.dir, 'finder-layout.py'), volume, `${appName}.app`],
      'macos_dmg_finder_layout_failed',
    );
    if (signing) {
      verifyDesktopCoreBaseline((id) =>
        readFileSync(
          join(stagedNative, 'terminal/code/@kite-ai/agent/storage/migrations', id + '.sql'),
        ),
      );
      signing.code.sign(app, 'code');
      signing.code.verifyApp(app);
      if (verifyNativeRuntimeBundle(stagedNative).digest !== bundle.digest)
        throw Error('macos_dmg_candidate_changed');
    }

    const published = join(work, 'output');
    mkdirSync(published);
    // Build both distribution formats from the same stapled outer Kite.app.
    // Unsigned internal builds must never produce a public update asset.
    let update:
      | { archive: string; checksum: string; sha256: string; notarizationId: string }
      | undefined;
    if (signing?.notarizeApp && signing.notarize) {
      const submission = join(work, 'submission.zip');
      await archiveApplication(app, submission);
      const id = signing.notarizeApp(submission, app);
      const filename = 'KiteDesktop-arm64.zip';
      const zip = join(published, filename);
      await archiveApplication(app, zip);
      const expanded = join(work, 'expanded');
      mkdirSync(expanded, { mode: 0o700 });
      await run(
        ['/usr/bin/ditto', '-x', '-k', zip, expanded],
        'macos_update_zip_extraction_failed',
      );
      if (readdirSync(expanded).join(',') !== 'Kite.app')
        throw Error('macos_update_zip_layout_invalid');
      const extracted = join(expanded, 'Kite.app');
      verifyStapledApp(extracted);
      if (
        verifyNativeRuntimeBundle(join(extracted, 'Contents/Resources/native')).digest !==
        bundle.digest
      )
        throw Error('macos_update_zip_identity_mismatch');
      const sha256 = await imageDigest(zip);
      writeFileSync(zip + '.sha256', `${sha256}  ${filename}\n`);
      const archive = join(output, filename);
      update = { archive, checksum: archive + '.sha256', sha256, notarizationId: id };
    }
    const filename = `KiteDesktop-${process.arch}.dmg`;
    const image = join(published, filename);
    await run(
      [
        '/usr/bin/hdiutil',
        'create',
        '-srcfolder',
        volume,
        '-volname',
        appName,
        '-fs',
        'HFS+',
        '-format',
        'UDZO',
        image,
      ],
      'macos_dmg_image_build_failed',
    );
    signing?.code.signImage(image);
    const notarizationId = signing?.notarize?.(image);
    await run(['/usr/bin/hdiutil', 'verify', image], 'macos_dmg_image_verification_failed');
    const sha256 = await imageDigest(image);
    writeFileSync(`${image}.sha256`, `${sha256}  ${filename}\n`);
    if (lstatSync(output, { throwIfNoEntry: false })) throw Error('macos_dmg_destination_exists');
    renameSync(published, output);
    const installer = join(output, filename);
    return {
      installer,
      checksum: `${installer}.sha256`,
      sha256,
      candidateId: bundle.digest,
      source: bundle.terminal.manifest.source,
      ...(notarizationId ? { notarizationId } : {}),
      ...(update ? { update } : {}),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
