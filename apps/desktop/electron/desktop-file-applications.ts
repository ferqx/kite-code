import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import {
  type DesktopApplicationId,
  type DesktopEditor,
  type DesktopFileApplication,
  type DesktopFileApplications as FileApplicationsResult,
  isDesktopApplicationId,
} from '../src/file-changes-bridge';
import {
  canOpenPreviewInAssociatedApp,
  canOpenPreviewInDefaultApp,
  type PreviewAssociatedApplication,
} from '../src/file-preview-actions';
import {
  discoverDesktopFileApplications,
  type InstalledFileApplication,
} from './desktop-application-discovery';
import { openEditor } from './editor';
import { nativeText } from './native-copy';
import type { NativeProcessOwner } from './native-processes';
import { openFromWindowsDesktop, windowsSystemDirectory } from './windows-desktop-shell';

type Application = DesktopFileApplication & {
  directory?: boolean;
  registration?: { path: string; device: bigint; inode: bigint };
};

export type DesktopFileApplicationHost = {
  icon(path: string): Promise<string | undefined>;
  reveal(path: string): void;
  openPath(path: string): Promise<string>;
  vscodeExecutable?(): Promise<string>;
  openExternal?(url: string): Promise<void>;
};

const macApplicationIds = new Map<string, Application['id']>([
  ['com.apple.finder', 'file-manager'],
  ['com.microsoft.vscode', 'vscode'],
  ['dev.zed.zed', 'zed'],
  ['com.apple.textedit', 'textedit'],
]);
const windowsCommandHosts = new Set([
  'cmd.exe',
  'cscript.exe',
  'explorer.exe',
  'mshta.exe',
  'powershell.exe',
  'pwsh.exe',
  'py.exe',
  'python.exe',
  'pythonw.exe',
  'node.exe',
  'java.exe',
  'javaw.exe',
  'rundll32.exe',
  'wscript.exe',
  'wsl.exe',
]);

async function registered(
  row: InstalledFileApplication,
  associated = false,
): Promise<Application | undefined> {
  const mac = process.platform === 'darwin';
  if (!isAbsolute(row.path) || extname(row.path).toLowerCase() !== (mac ? '.app' : '.exe')) return;
  const label = row.label
    .replace(/\p{Cc}/gu, '')
    .trim()
    .slice(0, 160);
  if (!label) return;
  const path = await realpath(row.path);
  if (!mac && !/^[a-z]:[\\/]/iu.test(path)) return;
  const info = await stat(path, { bigint: true });
  if (extname(path).toLowerCase() !== (mac ? '.app' : '.exe')) return;
  if (mac ? !info.isDirectory() : !info.isFile()) return;
  if (!mac && windowsCommandHosts.has(basename(path).toLowerCase())) return;
  const identity = (mac ? row.identity : path).toLowerCase();
  const directory = mac && ['com.apple.terminal', 'com.googlecode.iterm2'].includes(identity);
  const knownEditor = mac
    ? macApplicationIds.get(identity)
    : basename(path).toLowerCase() === 'code.exe'
      ? 'vscode'
      : undefined;
  if (associated && (directory || knownEditor === 'file-manager')) return;
  const opaqueId: DesktopApplicationId = `app:${createHash('sha256').update(identity).digest('hex').slice(0, 32)}`;
  return {
    id: associated ? opaqueId : (knownEditor ?? opaqueId),
    label:
      knownEditor === 'vscode'
        ? 'VS Code'
        : knownEditor === 'file-manager'
          ? 'Finder'
          : identity === 'com.googlecode.iterm2'
            ? 'iTerm2'
            : label,
    icon: row.icon,
    directory,
    registration: { path, device: info.dev, inode: info.ino },
  };
}

export class DesktopFileApplications {
  private readonly processes: NativeProcessOwner;
  private readonly discover: typeof discoverDesktopFileApplications;
  private snapshot?: {
    at: number;
    applications: Application[];
    incomplete: boolean;
    display?: Promise<FileApplicationsResult>;
  };
  private reading?: Promise<Application[]>;
  private readonly associated = new Map<string, { at: number; list: Promise<Application[]> }>();

  constructor(processes: NativeProcessOwner, discover = discoverDesktopFileApplications) {
    this.processes = processes;
    this.discover = discover;
  }

  private async inventory(host: DesktopFileApplicationHost): Promise<Application[]> {
    if (this.reading) return this.reading;
    if (this.snapshot && Date.now() - this.snapshot.at < 3000) return this.snapshot.applications;
    this.reading = this.scan(host)
      .then((result) => {
        this.snapshot = { at: Date.now(), ...result };
        return result.applications;
      })
      .finally(() => {
        this.reading = undefined;
      });
    return this.reading;
  }

  private async scan(host: DesktopFileApplicationHost) {
    const applications: Application[] = [
      { id: 'system-default', label: nativeText('systemDefault') },
    ];
    const mac = process.platform === 'darwin';
    const windows = process.platform === 'win32';
    if (!mac && !windows) return { applications, incomplete: false };

    applications.push({ id: 'file-manager', label: mac ? 'Finder' : nativeText('fileExplorer') });
    if (windows) {
      applications.push({ id: 'terminal', label: 'Terminal' });
    }

    const [discovery, vscode, wsl] = await Promise.all([
      this.discover(this.processes).catch(() => undefined),
      windows ? host.vscodeExecutable?.().catch(() => undefined) : undefined,
      windows && this.hasWsl().catch(() => false),
    ]);
    // Keep the prior verified inventory if system discovery is temporarily unavailable.
    if (!discovery && this.snapshot)
      return { applications: this.snapshot.applications, incomplete: true };
    if (wsl) applications.push({ id: 'wsl', label: 'WSL' });
    const installed = discovery ?? [];
    if (vscode && basename(vscode).toLowerCase() === 'code.exe')
      installed.unshift({ identity: vscode, path: vscode, label: 'VS Code' });
    const discovered = new Map<Application['id'], Application>();
    // Work through the OS inventory in small batches to cap simultaneous file lookups.
    for (let offset = 0; offset < installed.length; offset += 24) {
      const batch = installed.slice(offset, offset + 24);
      const checked = await Promise.all(batch.map((row) => registered(row).catch(() => undefined)));
      for (const entry of checked) {
        if (entry && !discovered.has(entry.id)) discovered.set(entry.id, entry);
      }
    }
    const preferred = discovered.get('vscode');
    const additional = [...discovered.values()]
      .filter(({ id }) => id !== 'vscode' && id !== 'file-manager')
      .sort(
        (a, b) => Number(!!a.directory) - Number(!!b.directory) || a.label.localeCompare(b.label),
      );
    return {
      applications: [
        ...(preferred ? [preferred] : []),
        ...applications.map((entry) => discovered.get(entry.id) ?? entry),
        ...additional,
      ],
      incomplete: !discovery,
    };
  }

  private async hasWsl() {
    const system = windowsSystemDirectory();
    if (!(await stat(join(system, 'wsl.exe')).catch(() => undefined))?.isFile()) return false;
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss';
    const read = this.processes.start(
      join(system, 'reg.exe'),
      ['query', key, '/v', 'DefaultDistribution'],
      { windowsHide: true, stdio: 'ignore' },
      {
        timeoutMs: 3000,
        timeoutError: 'file_application_unavailable',
        launchError: 'file_application_unavailable',
      },
    );
    return (await read.result) === 0;
  }

  private preferred(applications: Application[]): Application['id'] {
    return applications.some(({ id }) => id === 'vscode') ? 'vscode' : 'system-default';
  }

  private associations(name: string): Promise<Application[]> | undefined {
    if (
      (process.platform !== 'darwin' && process.platform !== 'win32') ||
      !canOpenPreviewInAssociatedApp(name)
    )
      return;
    const extension = extname(name).slice(1).toLowerCase();
    const now = Date.now();
    const cached = this.associated.get(extension);
    if (cached && now - cached.at < 3000) return cached.list;
    const list = this.scanAssociations(extension);
    this.associated.set(extension, { at: now, list });
    void list.catch(() => {
      if (this.associated.get(extension)?.list === list) this.associated.delete(extension);
    });
    return list;
  }

  private async scanAssociations(extension: string) {
    const installed = await this.discover(this.processes, extension);
    const apps = new Map<DesktopApplicationId, Application>();
    for (let offset = 0; offset < installed.length && apps.size < 48; offset += 16) {
      const batch = await Promise.all(
        installed
          .slice(offset, offset + 16)
          .map((row) => registered(row, true).catch(() => undefined)),
      );
      for (const app of batch) {
        if (app && isDesktopApplicationId(app.id) && !apps.has(app.id)) apps.set(app.id, app);
        if (apps.size === 48) break;
      }
    }
    return [...apps.values()];
  }

  async listForPreview(
    name: string,
    host: Pick<DesktopFileApplicationHost, 'icon'>,
  ): Promise<PreviewAssociatedApplication[] | undefined> {
    const pending = this.associations(name);
    if (!pending) return;
    const applications = await pending.catch(() => []);
    const display = await this.applicationDisplay(applications, host);
    return display.flatMap(({ id, label, icon }) =>
      isDesktopApplicationId(id) ? [{ id, label, ...(icon ? { icon } : {}) }] : [],
    );
  }

  async previewApplication(name: string, id: DesktopApplicationId) {
    const pending = this.associations(name);
    if (!pending) throw Error('output_open_in_app_unsupported');
    const applications = await pending;
    const application = applications.find((option) => option.id === id);
    if (!application) throw Error('preview_application_unavailable');
    return application;
  }

  async openForPreview(id: DesktopApplicationId, target: string, check: () => void) {
    const application = await this.previewApplication(basename(target), id);
    await this.openRegistered(application, target, check);
  }

  async list(host: DesktopFileApplicationHost): Promise<FileApplicationsResult> {
    const applications = await this.inventory(host);
    const snapshot = this.snapshot;
    if (snapshot?.applications === applications) {
      snapshot.display ??= this.display(applications, host, snapshot.incomplete);
      return snapshot.display;
    }
    return this.display(applications, host, false);
  }

  private async display(
    applications: Application[],
    host: DesktopFileApplicationHost,
    incomplete: boolean,
  ) {
    return {
      kind: 'settings.general.fileApplications' as const,
      applications: await this.applicationDisplay(applications, host),
      preferred: this.preferred(applications),
      incomplete,
    };
  }

  private async applicationDisplay(
    applications: Application[],
    host: Pick<DesktopFileApplicationHost, 'icon'>,
  ) {
    const result: DesktopFileApplication[] = [];
    let remainingIconBytes = 2 * 1024 * 1024;
    for (let offset = 0; offset < applications.length; offset += 16) {
      const batch = await Promise.all(
        applications.slice(offset, offset + 16).map(async ({ id, label, registration, icon }) => {
          if (icon) return { id, label, icon };
          const path = registration?.path ?? this.builtInIconPath(id);
          // Application bundles without an icon resource use the neutral renderer icon on macOS.
          const image =
            path && process.platform === 'win32'
              ? await host.icon(path).catch(() => undefined)
              : undefined;
          return image ? { id, label, icon: image } : { id, label };
        }),
      );
      for (const item of batch) {
        if (item.icon && item.icon.length <= remainingIconBytes) {
          remainingIconBytes -= item.icon.length;
          result.push(item);
        } else result.push({ id: item.id, label: item.label });
      }
    }
    return result;
  }

  private builtInIconPath(id: Application['id']) {
    if (process.platform !== 'win32' || !['file-manager', 'terminal', 'wsl'].includes(id)) return;
    const system = windowsSystemDirectory();
    if (id === 'file-manager') return join(dirname(system), 'explorer.exe');
    return join(system, id === 'wsl' ? 'wsl.exe' : 'cmd.exe');
  }

  async open(
    selected: DesktopEditor,
    target: string,
    line: number | undefined,
    host: DesktopFileApplicationHost,
    check: () => void,
  ) {
    if (selected === 'system-default') return this.openDefault(target, host, check);
    const applications = await this.inventory(host);
    const choice = selected === 'auto' ? this.preferred(applications) : selected;
    if (choice === 'system-default') return this.openDefault(target, host, check);
    const application = applications.find(({ id }) => id === choice);
    if (!application) throw Error('file_application_unavailable');
    if (choice === 'file-manager') {
      check();
      host.reveal(target);
      return;
    }
    if (!application.registration) {
      if (choice !== 'terminal' && choice !== 'wsl') throw Error('file_application_unavailable');
      if (choice === 'wsl' && !(await this.hasWsl())) throw Error('file_application_unavailable');
      check();
      await openFromWindowsDesktop(
        this.processes,
        join(windowsSystemDirectory(), choice === 'wsl' ? 'wsl.exe' : 'cmd.exe'),
        choice === 'wsl' ? '' : '/d',
        dirname(target),
      );
      return;
    }
    return this.openRegistered(application, target, check, line, host);
  }

  private async openRegistered(
    application: Application,
    target: string,
    check: () => void,
    line?: number,
    host?: DesktopFileApplicationHost,
  ) {
    const { id: choice, registration } = application;
    if (!registration) throw Error('file_application_unavailable');
    const path = await realpath(registration.path).catch(() => undefined);
    const info =
      path === registration.path
        ? await stat(path, { bigint: true }).catch(() => undefined)
        : undefined;
    if (!info || info.dev !== registration.device || info.ino !== registration.inode)
      throw Error('file_application_unavailable');

    // Keep the existing line-aware handoff for the registered VS Code instance.
    if (choice === 'vscode' && line !== undefined && host?.openExternal) {
      const registered = await host.vscodeExecutable?.().catch(() => undefined);
      if (registered && (await realpath(registered).catch(() => undefined)) === registration.path) {
        check();
        await openEditor('vscode', target, this.processes, line, {
          openUrl: host.openExternal,
          vscodeExecutable: registered,
        });
        return;
      }
    }
    check();
    if (process.platform === 'win32') {
      if (target.includes('"')) throw Error('file_application_target_unsupported');
      const args =
        choice === 'vscode' && line !== undefined
          ? `--reuse-window --goto -- "${target}:${line}:1"`
          : `"${target}"`;
      await openFromWindowsDesktop(
        this.processes,
        registration.path,
        args,
        dirname(registration.path),
      );
      return;
    }
    const vscodeCli = join(registration.path, 'Contents', 'Resources', 'app', 'bin', 'code');
    const goto = choice === 'vscode' && line !== undefined;
    const opened = this.processes.start(
      goto ? vscodeCli : '/usr/bin/open',
      goto
        ? ['--goto', '--', `${target}:${line}:1`]
        : ['-a', registration.path, '--', application.directory ? dirname(target) : target],
      { stdio: 'ignore' },
      {
        timeoutMs: 10_000,
        timeoutError: 'file_editor_open_failed',
        launchError: 'file_editor_open_failed',
      },
    );
    if ((await opened.result) !== 0) throw Error('file_editor_open_failed');
  }

  private async openDefault(target: string, host: DesktopFileApplicationHost, check: () => void) {
    if (!canOpenPreviewInDefaultApp(basename(target)))
      throw Error('file_application_target_unsupported');
    check();
    if (await host.openPath(target)) throw Error('file_editor_open_failed');
  }
}
