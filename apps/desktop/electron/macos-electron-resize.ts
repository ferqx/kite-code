import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export type MacosElectronResize = { readonly frameworkSha256: string };

const linkeditPageBytes = 16384;

export const macosElectronResize = Object.freeze({
  version: '44.3.0',
  framework:
    'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
  executable: 'Electron.app/Contents/MacOS/Electron',
  originalSha256: '8c8ba438c3b55fab5a1f5d0d43a9d149a504936eccc1cadb17b90b534faff74f',
  originalBytes: 201596784,
  // macOS 15 codesign on the hosted runner used 18,128 extra signature bytes.
  // Permit at most two LINKEDIT pages of growth, only at the fixed signature offset.
  maxSignedFrameworkBytes: 201596784 + 2 * linkeditPageBytes,
  signatureOffset: 200033856,
  // Original payload includes all load commands and __LINKEDIT up to the signature.
  originalPayloadSha256: '79474043a869ab80769c3aad80af2c51598275ec72432fca6171b9d7533b9cab',
  patches: Object.freeze([
    Object.freeze({ offset: 0x4d5186c, original: '091440f9', patched: '05f75c17' }),
    Object.freeze({ offset: 0x6bd6d64, original: 'e0000035', patched: '01000014' }),
  ]),
});

const signatureFields = [
  { offset: 0xcf0, bytes: 8, original: 3702784 }, // __LINKEDIT vmsize
  { offset: 0xd00, bytes: 8, original: 3694448 }, // __LINKEDIT filesize
  { offset: 0x274c, bytes: 4, original: 1562928 }, // LC_CODE_SIGNATURE datasize
] as const;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function fail(): never {
  throw Error('macos_electron_resize_identity_invalid');
}

/** Validate the entire reviewed payload, including __LINKEDIT, not just two instructions.
 * Only codesign's three size fields and bounded trailing signature region may vary. */
export function verifyMacosElectronFramework(
  data: Buffer,
  kind: 'original' | 'patched' | 'patched-after-signing',
): void {
  if (kind === 'original') {
    if (
      data.length !== macosElectronResize.originalBytes ||
      sha(data) !== macosElectronResize.originalSha256
    )
      fail();
    return;
  }
  // Only the builder's already verified signature readback gets diagnostics.
  // Keep the first failed field bounded to a fixed label and two numeric scalars.
  type LayoutField =
    | 'framework_bytes_gt'
    | 'framework_bytes_lte'
    | 'signature_command_type'
    | 'signature_command_bytes'
    | 'signature_offset'
    | 'signature_bytes'
    | 'linkedit_file_bytes'
    | 'linkedit_vm_bytes';
  const rejectLayout = (
    field: LayoutField,
    expected: number | bigint,
    actual: number | bigint,
  ): never => {
    if (kind !== 'patched-after-signing') fail();
    throw Error(
      `macos_electron_resize_identity_invalid:post_sign_layout:${field}:expected=${expected}:actual=${actual}`,
    );
  };
  const sameLayout = (field: LayoutField, expected: number | bigint, actual: number | bigint) => {
    if (actual !== expected) rejectLayout(field, expected, actual);
  };
  const { signatureOffset, maxSignedFrameworkBytes } = macosElectronResize;
  if (data.length <= signatureOffset)
    rejectLayout('framework_bytes_gt', signatureOffset, data.length);
  if (data.length > maxSignedFrameworkBytes)
    rejectLayout('framework_bytes_lte', maxSignedFrameworkBytes, data.length);
  sameLayout('signature_command_type', 0x1d, data.readUInt32LE(0x2740));
  sameLayout('signature_command_bytes', 16, data.readUInt32LE(0x2744));
  sameLayout('signature_offset', signatureOffset, data.readUInt32LE(0x2748));
  sameLayout('signature_bytes', data.length - signatureOffset, data.readUInt32LE(0x274c));
  const linkeditBytes = data.length - 197902336;
  sameLayout('linkedit_file_bytes', BigInt(linkeditBytes), data.readBigUInt64LE(0xd00));
  sameLayout(
    'linkedit_vm_bytes',
    BigInt(Math.ceil(linkeditBytes / linkeditPageBytes) * linkeditPageBytes),
    data.readBigUInt64LE(0xcf0),
  );
  for (const patch of macosElectronResize.patches)
    if (data.subarray(patch.offset, patch.offset + 4).toString('hex') !== patch.patched) fail();
  const replacements = [
    ...signatureFields.map((field) => {
      const bytes = Buffer.alloc(field.bytes);
      if (field.bytes === 8) bytes.writeBigUInt64LE(BigInt(field.original));
      else bytes.writeUInt32LE(field.original);
      return { offset: field.offset, bytes };
    }),
    ...macosElectronResize.patches.map((patch) => ({
      offset: patch.offset,
      bytes: Buffer.from(patch.original, 'hex'),
    })),
  ].sort((a, b) => a.offset - b.offset);
  const hash = createHash('sha256');
  let cursor = 0;
  for (const replacement of replacements) {
    hash.update(data.subarray(cursor, replacement.offset));
    hash.update(replacement.bytes);
    cursor = replacement.offset + replacement.bytes.length;
  }
  hash.update(data.subarray(cursor, signatureOffset));
  if (hash.digest('hex') !== macosElectronResize.originalPayloadSha256) fail();
}

export function macosElectronFrameworkPath(executable: string): string {
  const actual = realpathSync(executable);
  if (
    actual !== resolve(executable) ||
    basename(actual) !== 'Electron' ||
    basename(dirname(actual)) !== 'MacOS' ||
    basename(dirname(dirname(actual))) !== 'Contents'
  )
    fail();
  const framework = join(
    dirname(actual),
    '../Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
  );
  const stat = lstatSync(framework);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    realpathSync(framework) !== framework
  )
    fail();
  return framework;
}

interface ResizeApp {
  isReady(): boolean;
  commandLine: {
    getSwitchValue(name: string): string;
    appendSwitch(name: string, value: string): void;
  };
}
const featureName = (value: string) => value.trim().split(/[:<]/u, 1)[0];

/** A null proof is deliberately inert for generic app-only test builds. */
export function configureMacosElectronResize(
  app: ResizeApp,
  proof: MacosElectronResize | null,
): void {
  if (proof === null) return;
  if (app.isReady()) throw Error('macos_electron_resize_configuration_too_late');
  if (
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    process.versions.electron !== macosElectronResize.version ||
    !proof ||
    Object.keys(proof).length !== 1 ||
    !/^[a-f0-9]{64}$/u.test(proof.frameworkSha256)
  )
    fail();
  const framework = macosElectronFrameworkPath(process.execPath);
  // Node's read-only report provides dyld's actual loaded paths without a native addon.
  // Never serialize the report: it also contains unrelated process/environment data.
  const report = process.report?.getReport();
  const sharedObjects =
    report && typeof report === 'object' && 'sharedObjects' in report
      ? report.sharedObjects
      : undefined;
  if (!Array.isArray(sharedObjects)) fail();
  const loaded = [
    ...new Set(
      sharedObjects
        .filter(
          (path): path is string =>
            typeof path === 'string' && basename(path) === 'Electron Framework',
        )
        .map((path) => realpathSync(path)),
    ),
  ];
  if (loaded.length !== 1 || loaded[0] !== framework) fail();
  const data = readFileSync(framework);
  if (sha(data) !== proof.frameworkSha256) fail();
  verifyMacosElectronFramework(data, 'patched');
  const disabled = app.commandLine.getSwitchValue('disable-features').split(',');
  if (disabled.some((value) => featureName(value) === 'CATransactionV2'))
    throw Error('macos_electron_resize_feature_conflict');
  const enabled = app.commandLine
    .getSwitchValue('enable-features')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (!enabled.some((value) => featureName(value) === 'CATransactionV2'))
    enabled.push('CATransactionV2');
  app.commandLine.appendSwitch('enable-features', enabled.join(','));
}
