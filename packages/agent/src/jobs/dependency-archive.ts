import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import type { NodeProject } from './node-project';

// Only the host creates these archives, from previously authorized ordinary
// files. Stored records have no executable modes, aliases or extra fields.
export function dependencyArchive(files: NodeProject, signal: AbortSignal) {
  const records: Buffer[] = [],
    index: Buffer[] = [];
  const names = new Set<string>();
  let offset = 0,
    total = 0;
  if (!files.size || files.size > 12000) throw Error('project_view_limit');
  for (const [path, bytes] of files) {
    signal.throwIfAborted();
    const name = Buffer.from(path);
    const canonical = path.normalize('NFC').toLowerCase();
    if (
      !path.startsWith('node_modules/') ||
      name.length > 4096 ||
      name.toString() !== path ||
      path
        .split('/')
        .some((part) => !part || part.startsWith('.') || /[\\:\0]|[. ]$/u.test(part)) ||
      path.endsWith('.node') ||
      names.has(canonical)
    )
      throw Error('project_view_invalid');
    names.add(canonical);
    total += bytes.length;
    if (total > 128 * 1024 * 1024 || bytes.length > 12 * 1024 * 1024)
      throw Error('project_view_limit');
    const zipped = bytes.length >= 512 ? deflateRawSync(bytes, { level: 1 }) : undefined;
    const data = zipped && zipped.length < bytes.length ? zipped : Buffer.from(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(data === zipped ? 8 : 0, 8);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(bytes), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(bytes.length, 22);
    header.writeUInt16LE(name.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(20, 4);
    header.copy(directory, 6, 4);
    directory.writeUInt32LE(offset, 42);
    records.push(header, name, data);
    index.push(directory, name);
    offset += header.length + name.length + data.length;
  }
  const central = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, central, end]);
}

export const vfsRuntimeHashes = new Set([
  '7bc30ef77e903a8c55b5a37593066215598f18069d0f054d4b90db5011749470',
  'b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e',
]);
export function archiveDigest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

// The mounted provider is a compatibility layer inside the OS sandbox.
// Only the host creates the archive, and the guest opens it read-only.
const archiveName = 'kite-dependencies.zip';
type Shard = { name: string; bytes: Buffer; digest: string };
function seal(files: NodeProject, signal: AbortSignal) {
  const shards: Shard[] = [];
  let group: NodeProject = new Map(),
    bound = 0;
  function flush() {
    const bytes = dependencyArchive(group, signal);
    if (bytes.length > 12 * 1024 * 1024) return false;
    shards.push({
      name: shards.length ? 'kite-dependencies-' + shards.length + '.zip' : archiveName,
      bytes,
      digest: archiveDigest(bytes),
    });
    group = new Map();
    bound = 0;
    return true;
  }
  for (const [path, content] of files) {
    const record = content.length + 2 * Buffer.byteLength(path) + 76;
    if (group.size && bound + record > 12 * 1024 * 1024 && !flush()) return;
    group.set(path, content);
    bound += record;
  }
  return flush() ? shards : undefined;
}
let retained: { identity: string; shards: Shard[] } | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
export function virtualProject(
  project: NodeProject,
  entry: string,
  authority: string,
  signal: AbortSignal,
) {
  if (!project.has(entry) || project.has(archiveName)) return;
  const names = new Set<string>();
  const dependencies: NodeProject = new Map(),
    business: NodeProject = new Map();
  const hash = createHash('sha256').update(authority);
  let bytes = 0;
  for (const [path, content] of project) {
    const normalized = path.normalize('NFC').toLowerCase();
    if (names.has(normalized)) throw Error('project_view_invalid');
    names.add(normalized);
    if (!path.startsWith('node_modules/')) {
      business.set(path, content);
      continue;
    }
    if (path.toLowerCase().endsWith('.node')) return;
    signal.throwIfAborted();
    hash.update(path).update('\0').update(createHash('sha256').update(content).digest());
    dependencies.set(path, content);
    bytes += content.length;
  }
  if (!dependencies.size) return;
  const identity = hash.digest('hex');
  const hit = retained?.identity === identity ? retained : undefined;
  const shards = hit?.shards ?? seal(dependencies, signal);
  if (!shards || shards.some((shard) => names.has(shard.name))) return;
  let packed = 0;
  for (const shard of shards) {
    signal.throwIfAborted();
    if (archiveDigest(shard.bytes) !== shard.digest) throw Error('project_snapshot_changed');
    packed += shard.bytes.length;
  }
  if (packed + [...business.values()].reduce((n, b) => n + b.length, 0) > 128 * 1024 * 1024) return;
  retained = { identity, shards };
  if (expiry) clearTimeout(expiry);
  expiry = setTimeout(() => {
    retained = undefined;
    expiry = undefined;
  }, 90000);
  expiry.unref();
  const sources = Array.from(business.keys());
  if (Buffer.byteLength(JSON.stringify(sources)) > 256 * 1024) return;
  for (const shard of shards) business.set(shard.name, Buffer.from(shard.bytes));
  const bootstrap = `
 const kiteRoot=(()=>{
 const fs=require('node:fs'), path=require('node:path'), vfs=require('node:vfs'),zlib=require('node:zlib');
 const providers=${JSON.stringify(shards.map((s) => [s.name, s.digest]))}.map(([name,digest])=>{
 const filename=path.resolve(name);
 if(require('node:crypto').createHash('sha256').update(fs.readFileSync(filename)).digest('hex')!==digest)throw Error('project_snapshot_changed');
 const zip=zlib.ZipFile.openSync(filename);
 const provider=new vfs.ZipProvider(zip);
 if(!provider.readonly)throw Error('project_archive_writable');
 return provider;
 });
 const memory=new vfs.MemoryProvider(), files=vfs.create(memory);
 for(const name of ${JSON.stringify(sources)}){
   const target='/'+name;
   if(name.includes('/'))files.mkdirSync(path.posix.dirname(target),{recursive:true});
   files.writeFileSync(target,fs.readFileSync(path.resolve(name)));
 }
 memory.setReadOnly();
 const view=vfs.create(new vfs.ComposableProvider([memory,...providers]));
 return view.mount();
 })();
 `;
  const source = `(async()=>{
 ${bootstrap}
 await import(require('node:url').pathToFileURL(require('node:path').join(kiteRoot,${JSON.stringify(entry)})).href);
 })().catch(error=>{console.error(error);process.exitCode=1});`;
  return {
    project: business,
    source,
    bootstrap,
    hit: !!hit,
    bytes,
    files: dependencies.size,
    packed,
    archives: shards.length,
  };
}
