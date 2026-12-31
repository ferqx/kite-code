import type { ShellOutputCollection } from '@kite-ai/agent/jobs/shell';
import type { WindowsShellBackend } from '../jobs/windows-shell';
export interface ShellConfigurationOptions {
  /** Trusted platform assembly; command input cannot choose an OS boundary. */
  readonly platform: 'darwin' | 'win32';
  readonly configurationId: string;
  /** Host-selected search directory, independent of inherited project paths. */
  readonly bundledToolDirectory?: string;
  readonly env: Readonly<Record<string, string>>;
  readonly supervisorPath: string;
  readonly bunExecutable: string;
  readonly shellExecutable: string;
  readonly graceMs?: number;
  readonly maxQueuedBytes?: number;
  readonly scratch?: import('../jobs/shell-scratch').ShellScratch;
  readonly outputCollection?: ShellOutputCollection;
  readonly windows?: WindowsShellBackend & { readonly stateRoot: string };
  /** Default host boundary; explicit macOS legacy assembly may omit it. */
  readonly host?: {
    readonly controlBase: string;
    /** Selected by the trusted desktop host. Custom protection roots take precedence. */
    readonly macosGui?: true;
    readonly desktopCli?: string;
    readonly desktopCliDigest?: string;
    readonly desktopDisclosureDigest?: string;
    readonly temporaryRoot?: string;
    /** Exact executable files, never a directory-wide executable or write grant. */
    readonly trustedExecutables?: readonly string[];
    /** Optional restrictions supplied by an embedding host. Kite does not populate these. */
    readonly protectedRoots?: readonly string[];
    /** Trusted private names may be absent or rotate. These are never read as executable assets. */
    readonly protectedFiles?: readonly string[];
    /** Bundled dependencies provide read and execution paths, not write restrictions. */
    readonly bundledRuntime?: {
      readonly assets: readonly string[];
      readonly roots: readonly string[];
    };
    readonly readonlyAssets?: readonly string[];
    readonly runtimeReadOnlyRoots?: readonly string[];
  };
}
