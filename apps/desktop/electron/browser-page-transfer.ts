import { type BigIntStats, constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, parse, resolve, sep } from 'node:path';
import { dlopen, ptr } from '@kite-ai/agent/native-ffi';
import { defaultWindowsPathSecurity } from '@kite-ai/agent/windows-path-security';
import { nativeText } from './native-copy';

const types = new Map([
  ['txt', 'text/plain'],
  ['csv', 'text/csv'],
  ['json', 'application/json'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['pdf', 'application/pdf'],
]);
const limit = 4 * 1024 * 1024;
const active = new WeakSet<Electron.BaseWindow>();
class UploadError extends Error {}
export function uploadRefusal(error: unknown) {
  return error instanceof UploadError ? error.message : undefined;
}
function requireUpload(value: unknown, reason = 'browser_page_upload_invalid'): asserts value {
  if (!value) throw new UploadError(reason);
}

function checkRoot(path: string) {
  requireUpload(
    isAbsolute(path) &&
      path === resolve(path) &&
      !path.startsWith('//') &&
      !/[\p{Cc}\p{Cf}]/u.test(path),
  );
  const root = parse(path).root;
  if (process.platform === 'win32') {
    requireUpload(/^[A-Za-z]:\\$/.test(root) && !path.slice(3).includes(':'));
    const kernel = dlopen('kernel32.dll', { GetDriveTypeW: { args: ['ptr'], returns: 'u32' } });
    try {
      const drive = Buffer.from(`${root}\0`, 'utf16le');
      requireUpload([2, 3].includes(kernel.symbols.GetDriveTypeW(ptr(drive))));
    } finally {
      kernel.close();
    }
  } else
    requireUpload(
      !path.includes('\\') && !/^\/(?:Volumes|Network|net|proc|dev|sys|mnt|media)\//i.test(path),
    );
  const parts = path.slice(root.length).split(sep);
  requireUpload(
    parts.length <= 128 &&
      parts.every(
        (part) =>
          part.length &&
          !!part.trim() &&
          !/[. ]$/.test(part) &&
          !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part),
      ),
  );
  requireUpload(
    !parts.some((part) =>
      /^\.(?:ssh|aws|gnupg|azure|kube|config|git|codex|env|docker)(?:\.|$)/i.test(part),
    ),
    'browser_page_upload_sensitive',
  );
  const name = basename(path);
  const normalized = name.normalize('NFKC');
  requireUpload(
    name.length <= 180 &&
      name.trim() === name &&
      !normalized.startsWith('.') &&
      !/[<>:"/\\|?*\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(normalized) &&
      !/\.(?:exe|cmd|bat|ps1|com|scr|dll|msi|lnk|url|vbs|js|html?|svg|app|sh|pem|pfx|key|cer|crt|zip)\./i.test(
        normalized,
      ),
  );
  requireUpload(
    !/(?:credentials?|secrets?|tokens?|passw(?:or)?d|cookies?|private[._ -]?key|api[._ -]?key|id_(?:rsa|dsa|ed25519)|密钥|密码|凭据|私钥)/iu.test(
      normalized,
    ),
    'browser_page_upload_sensitive',
  );
  const mediaType = types.get(extname(name).slice(1).toLowerCase());
  requireUpload(mediaType);
  return { root, parts, name, mediaType };
}

function identity(s: BigIntStats) {
  requireUpload(s.isFile() && s.nlink === 1n && s.ino > 0n && s.size > 0n);
  requireUpload(s.size <= BigInt(limit), 'browser_page_upload_limit');
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.birthtimeNs, s.mode].join(':');
}

async function inspectPath(path: string, valid: () => void) {
  valid();
  const { root, parts, name, mediaType } = checkRoot(path);
  let parent = root;
  const ancestors = [];
  // Walk from the root, so an untrusted junction is rejected before inspecting descendants.
  for (const part of parts.slice(0, -1)) {
    parent = resolve(parent, part);
    valid();
    const dir = await lstat(parent, { bigint: true });
    requireUpload(dir.isDirectory() && !dir.isSymbolicLink());
    ancestors.push([dir.dev, dir.ino].join(':'));
  }
  valid();
  defaultWindowsPathSecurity()?.verifyPath(path);
  requireUpload((await realpath(path)) === path);
  valid();
  const info = await lstat(path, { bigint: true });
  if (process.platform !== 'win32') {
    // Restrict Unix inputs to the local system/data volume, not a network mount.
    const local = await stat(process.platform === 'darwin' ? '/System/Volumes/Data' : '/', {
      bigint: true,
    });
    requireUpload(info.dev === local.dev);
  }
  valid();
  return {
    name,
    mediaType,
    size: Number(info.size),
    identity: identity(info),
    parents: ancestors.join('/'),
  };
}

const credential =
  /(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)|\bBearer\s+[\w.+/-]{6,}|(?:authorization|cookie|password|passwd|token|secret|access[_ -]?token|refresh[_ -]?token|api[_ -]?key|client[_ -]?secret|private[_ -]?key|aws_secret_access_key|密码|密钥)["']?\s*[:=]\s*["']?[^\s"',}]+)/iu;
function inspectContent(bytes: Buffer, type: string) {
  const text = type.startsWith('text/') || type === 'application/json';
  const source = text
    ? new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    : bytes.toString('latin1');
  requireUpload(!credential.test(source), 'browser_page_upload_sensitive');
  if (text) {
    requireUpload(
      !/(?![\n\r\t])\p{Cc}/u.test(source) &&
        !/^\s*(?:%PDF-|MZ|#!|<(!doctype|html|script|svg)\b)/i.test(source),
    );
    if (type === 'application/json') JSON.parse(source);
  } else if (type === 'image/png') {
    requireUpload(
      bytes.length >= 57 &&
        bytes.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')) &&
        bytes.readUInt32BE(16) > 0 &&
        bytes.readUInt32BE(20) > 0 &&
        bytes.includes('IDAT') &&
        bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex')),
    );
  } else if (type === 'image/jpeg') {
    requireUpload(
      bytes.length >= 32 &&
        bytes[0] === 255 &&
        bytes[1] === 216 &&
        bytes[2] === 255 &&
        bytes.includes(Buffer.from([255, 218])) &&
        bytes.readUInt16BE(bytes.length - 2) === 0xffd9,
    );
  } else {
    requireUpload(
      /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(source) &&
        /%%EOF\s*$/.test(source) &&
        !/\/(?:JavaScript|JS|Launch|EmbeddedFile|OpenAction|Encrypt)\b/.test(source),
    );
  }
}

type Dialogs = Pick<Electron.Dialog, 'showOpenDialog' | 'showMessageBox'>;
type Chosen = { name: string; mediaType: string; data: string; bytes: number };
type Selection = {
  path: string;
  initial: Awaited<ReturnType<typeof inspectPath>>;
  handle: Awaited<ReturnType<typeof open>>;
  content: Buffer;
};

async function verifySelection(selection: Selection, valid: () => void) {
  const { path, initial, handle } = selection;
  valid();
  requireUpload(identity(await handle.stat({ bigint: true })) === initial.identity);
  const now = await inspectPath(path, valid);
  requireUpload(now.identity === initial.identity && now.parents === initial.parents);
  valid();
}

async function reviewBytes(selection: Selection, valid: () => void) {
  const {
    handle,
    content,
    initial: { size },
  } = selection;
  await verifySelection(selection, valid);
  // A writer can have replaced bytes before its close updates the timestamps.
  const chunk = Buffer.alloc(64 * 1024);
  try {
    let offset = 0;
    while (offset < size) {
      valid();
      const { bytesRead } = await handle.read(
        chunk,
        0,
        Math.min(chunk.length, size - offset),
        offset,
      );
      valid();
      requireUpload(
        bytesRead > 0 &&
          chunk.subarray(0, bytesRead).equals(content.subarray(offset, offset + bytesRead)),
      );
      offset += bytesRead;
    }
  } finally {
    chunk.fill(0);
  }
  await verifySelection(selection, valid);
}

export async function chooseBrowserUpload(
  parent: Electron.BaseWindow,
  origin: string,
  current: () => boolean,
  dialogs: Dialogs,
): Promise<Chosen> {
  const files = await chooseBrowserUploads(parent, origin, current, dialogs, {
    multiple: false,
    accept: '',
  });
  return files[0]!;
}

export async function chooseBrowserUploads(
  parent: Electron.BaseWindow,
  origin: string,
  current: () => boolean,
  dialogs: Dialogs,
  control: { multiple: boolean; accept: string },
): Promise<Chosen[]> {
  requireUpload(!active.has(parent), 'browser_page_upload_dialog_failed');
  active.add(parent);
  const valid = () => requireUpload(!parent.isDestroyed() && current(), 'browser_page_read_stale');
  const selected: Selection[] = [];
  try {
    const url = new URL(origin);
    requireUpload(
      ['https:', 'http:'].includes(url.protocol) && origin === url.origin && origin.length <= 270,
    );
    const { multiple, accept } = control;
    requireUpload(
      typeof multiple === 'boolean' && typeof accept === 'string' && accept.length <= 8192,
    );
    const accepted = accept
      .toLowerCase()
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    valid();
    const title = nativeText('chooseSiteFile', { origin });
    const picked = await dialogs
      .showOpenDialog(parent, {
        title,
        message: title,
        buttonLabel: nativeText('chooseForReview'),
        properties: [
          'openFile',
          'dontAddToRecent',
          'noResolveAliases',
          ...(multiple ? ['multiSelections' as const] : []),
        ],
        filters: [{ name: nativeText('documentsAndImages'), extensions: [...types.keys()] }],
      })
      .catch(() => {
        throw new UploadError('browser_page_upload_dialog_failed');
      });
    valid();
    requireUpload(!picked.canceled, 'browser_page_upload_cancelled');
    requireUpload(picked.filePaths.length >= 1 && picked.filePaths.length <= (multiple ? 4 : 1));
    const names = new Set<string>();
    const identities = new Set<string>();
    let bytes = 0;
    try {
      for (const path of [...picked.filePaths]) {
        const initial = await inspectPath(path, valid);
        const { name, mediaType, size } = initial;
        const display = name.normalize('NFKC').toLowerCase();
        requireUpload(!names.has(display) && !identities.has(initial.identity));
        names.add(display);
        identities.add(initial.identity);
        bytes += size;
        requireUpload(bytes <= limit, 'browser_page_upload_limit');
        requireUpload(
          !accepted.length ||
            accepted.some(
              (rule) =>
                rule === mediaType ||
                (rule.startsWith('.') && name.toLowerCase().endsWith(rule)) ||
                (rule.endsWith('/*') && mediaType.startsWith(rule.slice(0, -1))),
            ),
        );
        const content = Buffer.alloc(size + 1);
        const handle = await open(
          path,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        );
        const entry = { path, initial, handle, content };
        selected.push(entry);
        await verifySelection(entry, valid);
        let offset = 0;
        while (offset < content.length) {
          valid();
          const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
          valid();
          if (!bytesRead) break;
          offset += bytesRead;
        }
        requireUpload(offset === size);
        await verifySelection(entry, valid);
        inspectContent(content.subarray(0, size), mediaType);
      }
      valid();
      const answer = await dialogs
        .showMessageBox(parent, {
          type: 'question',
          title: nativeText('confirmFileSharing'),
          message: nativeText('allowSiteReadFile'),
          detail: [
            origin,
            ...selected.map(({ initial: { name, size } }) =>
              nativeText('siteFileSize', { name, size }),
            ),
            nativeText('siteMayUploadImmediately'),
          ].join('\n'),
          buttons: [nativeText('cancel'), nativeText('shareSiteFile')],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        })
        .catch(() => {
          throw new UploadError('browser_page_upload_dialog_failed');
        });
      valid();
      requireUpload(answer.response === 1, 'browser_page_upload_cancelled');
      for (const entry of selected) await reviewBytes(entry, valid);
      // Recheck the batch after the last comparison. Only confirmed snapshots
      // are converted; later writes can never substitute new file contents.
      if (selected.length > 1) for (const entry of selected) await verifySelection(entry, valid);
    } finally {
      const closed = await Promise.allSettled(selected.map(({ handle }) => handle.close()));
      requireUpload(closed.every((result) => result.status === 'fulfilled'));
    }
    valid();
    return selected.map(({ content, initial: { name, mediaType, size } }) => ({
      name,
      mediaType,
      bytes: size,
      data: content.subarray(0, size).toString('base64'),
    }));
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError('browser_page_upload_invalid');
  } finally {
    for (const entry of selected) entry.content.fill(0);
    active.delete(parent);
  }
}
