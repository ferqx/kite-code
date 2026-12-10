import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NativeProcessOwner } from './native-processes';
import { windowsSystemDirectory } from './windows-desktop-shell';

export type InstalledFileApplication = {
  identity: string;
  path: string;
  label: string;
  icon?: string;
};

const projectFileExtensions = [
  'json',
  'yaml',
  'toml',
  'tsx',
  'jsx',
  'css',
  'py',
  'rs',
  'go',
  'java',
  'kt',
  'swift',
  'cs',
  'cpp',
  'h',
  'hpp',
];

// Launch Services registrations plus top-level app bundles that advertise project-file support.
const macDiscovery = `
ObjC.import('AppKit');
function run(args) {
  const associatedPath = args[0] === 'association' ? args[1] : undefined;
  const previewUtilities = args[0] === 'preview-utilities';
  const extensions = associatedPath ? [] : args;
  const fm = $.NSFileManager.defaultManager;
  const workspace = $.NSWorkspace.sharedWorkspace;
  const paths = new Set();
  let iconBudget = 256 * 1024;
  function unwrap(value) { return ObjC.deepUnwrap(value); }
  function array(value) { return Array.isArray(value) ? value : []; }
  function readIcon(bundle, path) {
    if (iconBudget <= 0) return;
    const name = ObjC.unwrap(bundle.objectForInfoDictionaryKey('CFBundleIconFile')) ||
      ObjC.unwrap(bundle.objectForInfoDictionaryKey('CFBundleIconName'));
    if (typeof name !== 'string' || !name || name.includes('/')) return;
    const resource = path + '/Contents/Resources/' + (name.endsWith('.icns') ? name : name + '.icns');
    if (!fm.fileExistsAtPath(resource)) return;
    const source = $.NSImage.alloc.initWithContentsOfFile(resource);
    const small = $.NSImage.alloc.initWithSize($.NSMakeSize(18, 18));
    small.lockFocus;
    try { source.drawInRect($.NSMakeRect(0, 0, 18, 18)); }
    finally { small.unlockFocus; }
    const bitmap = $.NSBitmapImageRep.imageRepWithData(small.TIFFRepresentation);
    const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
    const base64 = ObjC.unwrap(png.base64EncodedStringWithOptions(0));
    if (base64 && base64.length <= 10000 && base64.length <= iconBudget) {
      iconBudget -= base64.length;
      return 'data:image/png;base64,' + base64;
    }
  }
  function addUrls(urls) {
    for (let i = 0; i < urls.count; i++) paths.add(ObjC.unwrap(urls.objectAtIndex(i).path));
  }
  const identities = ['com.microsoft.VSCode', 'dev.zed.Zed', 'com.apple.TextEdit', 'com.apple.finder',
    'com.apple.Terminal', 'com.googlecode.iterm2', 'com.apple.dt.Xcode'];
  const finderPath = '/System/Library/CoreServices/Finder.app';
  if (associatedPath) {
    addUrls(workspace.URLsForApplicationsToOpenURL($.NSURL.fileURLWithPath(associatedPath)));
  } else if (previewUtilities) {
    paths.add(finderPath);
    paths.add('/System/Applications/Utilities/Terminal.app');
  } else {
    for (const id of identities) {
      const url = workspace.URLForApplicationWithBundleIdentifier(id);
      const path = ObjC.unwrap(url.path);
      if (path) paths.add(path);
    }
    paths.add(finderPath);
    const locations = ['/Applications', '/Applications/Utilities', '/System/Applications',
      '/System/Applications/Utilities', ObjC.unwrap($.NSHomeDirectory()) + '/Applications'];
    for (const location of locations) {
      const entries = array(unwrap(fm.contentsOfDirectoryAtPathError(location, null)));
      for (const entry of entries) {
        if (entry.toLowerCase().endsWith('.app')) paths.add(location + '/' + entry);
      }
    }
  }
  const known = new Set(identities.map((id) => id.toLowerCase()));
  const matches = new Set(extensions.map((ext) => ext.toLowerCase()));
  const projectTypes = new Set(['public.source-code', 'public.swift-source',
    'public.python-script', 'public.json', 'net.daringfireball.markdown',
    'public.c-source', 'public.c-plus-plus-source', 'public.objective-c-source']);
  const found = [];
  for (const path of paths) {
    const bundle = $.NSBundle.bundleWithPath(path);
    const identity = ObjC.unwrap(bundle.bundleIdentifier);
    if (!identity || !ObjC.unwrap(bundle.executablePath)) continue;
    const docs = array(unwrap(bundle.objectForInfoDictionaryKey('CFBundleDocumentTypes')));
    const developer = ObjC.unwrap(bundle.objectForInfoDictionaryKey('LSApplicationCategoryType')) ===
      'public.app-category.developer-tools';
    if (!associatedPath && !known.has(identity.toLowerCase()) && !docs.some((doc) =>
      doc &&
      doc.LSHandlerRank !== 'None' &&
      doc.CFBundleTypeRole === 'Editor' &&
      (array(doc.CFBundleTypeExtensions).some((ext) =>
        typeof ext === 'string' && (matches.has(ext.toLowerCase()) || (developer && ext === 'txt'))) ||
        array(doc.LSItemContentTypes).some((type) => projectTypes.has(type) ||
          (developer && ['public.text', 'public.plain-text'].includes(type)))))) continue;
    const label = ObjC.unwrap(bundle.objectForInfoDictionaryKey('CFBundleDisplayName')) ||
      ObjC.unwrap(fm.displayNameAtPath(path)).replace(/\\.app$/i, '');
    let icon;
    try { icon = readIcon(bundle, path); } catch {}
    found.push({ identity, path, label, icon });
    if (found.length === 512) break;
  }
  return JSON.stringify(found);
}
`;

// Read the shell's association inventory on an STA helper. Only verified executable paths are
// returned. Registry command strings and arguments never enter the desktop open request.
const windowsDiscovery = (extensions: string[], filter: 0 | 1) => `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;

public static class KiteFileApplications {
  [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IEnumAssocHandlers {
    [PreserveSig] int Next(uint count, out IAssocHandler handler, out uint fetched);
  }

  [ComImport, Guid("f04061ac-1659-4a3f-a954-775aa57fc083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IAssocHandler {
    [PreserveSig] int GetName(out IntPtr name);
    [PreserveSig] int GetUIName(out IntPtr name);
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  private static extern int SHAssocEnumHandlers(string extension, int filter, out IEnumAssocHandlers handlers);

  public sealed class Application {
    public string identity { get; set; }
    public string path { get; set; }
    public string label { get; set; }
  }

  public static Application[] Read(string[] extensions, int filter) {
    var apps = new Dictionary<string, Application>(StringComparer.OrdinalIgnoreCase);
    foreach (string extension in extensions) {
      IEnumAssocHandlers handlers;
      if (SHAssocEnumHandlers("." + extension, filter, out handlers) != 0 || handlers == null) continue;
      try {
        IAssocHandler handler;
        uint fetched;
        while (apps.Count < 512 && handlers.Next(1, out handler, out fetched) == 0 && fetched == 1) {
          IntPtr pathPointer = IntPtr.Zero;
          IntPtr labelPointer = IntPtr.Zero;
          try {
            if (handler.GetName(out pathPointer) != 0 || handler.GetUIName(out labelPointer) != 0) continue;
            string path = Marshal.PtrToStringUni(pathPointer);
            string label = Marshal.PtrToStringUni(labelPointer);
            if (String.IsNullOrWhiteSpace(label) || String.IsNullOrEmpty(path) ||
                path.Length < 4 || path[1] != ':' || !Char.IsLetter(path[0]) ||
                !path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) || !File.Exists(path)) continue;
            if (!apps.ContainsKey(path)) apps.Add(path, new Application {identity = path, path = path, label = label});
          } finally {
            Marshal.FreeCoTaskMem(pathPointer);
            Marshal.FreeCoTaskMem(labelPointer);
            Marshal.ReleaseComObject(handler);
          }
        }
      } finally { Marshal.ReleaseComObject(handlers); }
    }
    return new List<Application>(apps.Values).ToArray();
  }
}
'@
ConvertTo-Json -Compress -InputObject ([KiteFileApplications]::Read(@(${extensions.map((ext) => `'${ext}'`).join(',')}), ${filter}))
`;

async function readDiscoveryOutput(
  processes: NativeProcessOwner,
  executable: string,
  args: string[],
): Promise<InstalledFileApplication[]> {
  const running = processes.start(
    executable,
    args,
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    {
      timeoutMs: 5000,
      timeoutError: 'file_applications_unavailable',
      launchError: 'file_applications_unavailable',
    },
  );
  const chunks: Buffer[] = [];
  let received = 0;
  running.child.stdout?.on('data', (chunk: Buffer) => {
    received += chunk.length;
    if (received <= 512 * 1024) chunks.push(chunk);
    else running.stop(Error('file_applications_unavailable'));
  });
  if ((await running.result) !== 0) throw Error('file_applications_unavailable');
  const output: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(output) || output.length > 512) throw Error('file_applications_unavailable');
  return output.filter(
    (row): row is InstalledFileApplication =>
      row !== null &&
      typeof row === 'object' &&
      typeof row.identity === 'string' &&
      typeof row.path === 'string' &&
      typeof row.label === 'string' &&
      (row.icon === undefined ||
        (typeof row.icon === 'string' &&
          row.icon.length <= 10022 &&
          /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/u.test(row.icon))),
  );
}

export async function discoverDesktopFileApplications(
  processes: NativeProcessOwner,
  extension?: string,
) {
  if (extension !== undefined && !/^[a-z0-9]{1,8}$/u.test(extension))
    throw Error('file_applications_unavailable');
  if (process.platform === 'darwin') {
    const command = ['-l', 'JavaScript', '-e', macDiscovery];
    if (!extension)
      return readDiscoveryOutput(processes, '/usr/bin/osascript', [
        ...command,
        ...projectFileExtensions,
      ]);
    // Launch Services requires a file with this extension to exist. No user bytes or names
    // are needed to look up the association, including for remote outputs and uploads.
    const directory = await mkdtemp(join(tmpdir(), 'kite-file-association-'));
    try {
      const sample = join(directory, `sample.${extension}`);
      await writeFile(sample, '', { flag: 'wx', mode: 0o600 });
      return await readDiscoveryOutput(processes, '/usr/bin/osascript', [
        ...command,
        'association',
        sample,
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  if (process.platform === 'win32') {
    return readDiscoveryOutput(
      processes,
      join(windowsSystemDirectory(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Sta',
        '-EncodedCommand',
        Buffer.from(
          windowsDiscovery(extension ? [extension] : projectFileExtensions, extension ? 0 : 1),
          'utf16le',
        ).toString('base64'),
      ],
    );
  }
  return [];
}

export function readMacPreviewUtilityApplications(processes: NativeProcessOwner) {
  return readDiscoveryOutput(processes, '/usr/bin/osascript', [
    '-l',
    'JavaScript',
    '-e',
    macDiscovery,
    'preview-utilities',
  ]);
}
