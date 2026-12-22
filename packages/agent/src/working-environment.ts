export interface WorkingEnvironment {
  readonly platform: string;
  readonly ripgrepVersion?: string;
  readonly shell?:
    | { readonly kind: 'posix'; readonly executable: string }
    | {
        readonly kind: 'powershell';
        readonly version: string;
        readonly edition: 'Desktop' | 'Core';
        readonly locale?: string;
      }
    | { readonly kind: 'git-bash'; readonly version?: string; readonly locale?: string };
}

const platformNames: Readonly<Record<string, string>> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
};

export interface ModelEnvironment extends WorkingEnvironment {
  projectRoot: string;
  cwd: string;
  checkout?: { directory: string; branch: string | null };
  permissionMode?: string;
}

function shellName(shell: WorkingEnvironment['shell']) {
  if (!shell) return;
  switch (shell.kind) {
    case 'posix':
      return shell.executable;
    case 'powershell':
      return `${shell.edition === 'Desktop' ? 'Windows ' : ''}PowerShell ${shell.version}`;
    case 'git-bash':
      return shell.version ? `Git Bash ${shell.version}` : 'Git Bash';
  }
}

/** A full observation. No wall-clock seconds or mutable instructions in the system prefix. */
export function renderEnvironmentContext(
  facts: ModelEnvironment,
  now = new Date(),
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  const { projectRoot, cwd, checkout, shell, platform } = facts;
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const fields = {
    current_date: date,
    timezone,
    platform: platformNames[platform] ?? platform,
    shell: shellName(shell),
    windows_user_locale: shell && shell.kind !== 'posix' ? shell.locale : undefined,
    ripgrep_version: facts.ripgrepVersion,
    project_root: projectRoot,
    cwd: cwd !== projectRoot ? cwd : undefined,
    git_worktree_root:
      checkout && checkout.directory !== projectRoot ? checkout.directory : undefined,
    git_branch: checkout?.branch === null ? 'detached HEAD' : checkout?.branch,
    permission_mode: facts.permissionMode,
  };
  return [
    '<environment_context>',
    ...Object.entries(fields).flatMap(([key, value]) => {
      if (!value) return [];
      const text = value
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('\r', '&#13;')
        .replaceAll('\n', '&#10;');
      return [`  <${key}>${text}</${key}>`];
    }),
    '</environment_context>',
  ].join('\n');
}

export function shellGuidance(shell?: WorkingEnvironment['shell']): string {
  if (!shell) return '';
  const lines = ['# Shell guidance'];
  switch (shell.kind) {
    case 'posix':
      lines.push(
        'When unsure about a required program, check its resolution and supported version in the same Job.',
      );
      break;
    case 'powershell':
      lines.push(
        "Use PowerShell cmdlets and Windows paths. PowerShell on Windows passes wildcard paths such as packages/*/package.json literally to rg. Pass directories to rg and filter files with -g, as in `rg -n -g 'package.json' 'name' packages apps`.",
        'For each required native step in a script, check $LASTEXITCODE immediately and exit with that code on failure. Pass structured input through stdin or a file when supported.',
        'Probe an uncertain executable with a standalone Get-Command NAME. Keep its diagnostics and verify the candidate by its absolute path with the supported version probe before considering installation.',
      );
      if (shell.edition === 'Desktop') lines.push('Supply -UseBasicParsing for Invoke-WebRequest.');
      break;
    case 'git-bash':
      lines.push(
        'Check required steps before continuing. Use pipefail when every stage of a pipeline must succeed.',
        'Probe an uncertain executable with a standalone type NAME. Keep its diagnostics and verify the candidate by its absolute path with the supported version probe before considering installation.',
      );
      break;
  }
  if (shell.kind !== 'posix') {
    lines.push(
      'Kite decodes stdout and stderr as UTF-8. Messages, regional formats, and encoding can vary by program. Prefer exit codes and structured output. Use the program’s locale option when the task calls for one.',
    );
  }
  lines.push(
    'Each Shell call starts a fresh process in the session execution root or the requested workdir. Directory and environment changes are local to the call. Prefer stdin for transient input. Keep temporary scripts, drafts, previews and other intermediates in KITE_SCRATCH_DIR, shared across managed Shell calls in this task and workspace. Re-read it each call. If unavailable, use stdin or a single call with its private temp directory. Never use the workspace for scratch files. Preserve existing files and save only requested outputs and intended changes in the workspace or authorized destination. Scratch files expire when the task ends.',
  );
  return lines.join('\n');
}
