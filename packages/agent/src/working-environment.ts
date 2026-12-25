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

/** Only references to original Tool results are sealed, never paths or output copies. */
export type WorktreeActivityReference = {
  executionId: string;
  messageId: string;
  seq: string;
};
export type WorktreeActivity = {
  directory: string;
  status: 'created' | 'used';
  checkoutIdentity?: string;
  priorRun?: true;
};
export type ModelTaskWorktree = WorktreeActivity & { branch: string | null };

export interface ModelEnvironment extends WorkingEnvironment {
  projectRoot: string;
  cwd: string;
  checkout?: { directory: string; branch: string | null };
  permissionMode?: string;
  taskWorktrees?: readonly ModelTaskWorktree[];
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
  const field = (key: string, value: string, indent = '  ') =>
    `${indent}<${key}>${value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('\r', '&#13;')
      .replaceAll('\n', '&#10;')}</${key}>`;
  const taskWorktrees = facts.taskWorktrees?.slice(0, 3) ?? [];
  return [
    '<environment_context>',
    ...Object.entries(fields).flatMap(([key, value]) => (value ? [field(key, value)] : [])),
    ...(taskWorktrees.length || (checkout && checkout.directory !== cwd)
      ? [
          field('default_shell_cwd', cwd),
          ...taskWorktrees.flatMap(({ directory, branch, status, priorRun }) => [
            '  <task_worktree>',
            field('directory', directory, '    '),
            field('branch', branch ?? 'detached HEAD', '    '),
            field('observed_action', status, '    '),
            field('observation_scope', priorRun ? 'prior_run' : 'current_run', '    '),
            '  </task_worktree>',
          ]),
          field(
            'worktree_guidance',
            'These are observed checkouts, not permissions or a directory switch. Prior-run observations are candidates only. Choose the checkout for the current task. When it differs from the default Shell directory, set workdir explicitly on each relevant Shell call and use absolute paths for file tools.',
          ),
        ]
      : []),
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
    'Each Shell call starts a fresh process in the session execution root or the requested workdir. Directory and environment changes are local to the call.',
    'For file generation, conversions and previews, set the workdir argument to the exact string $KITE_SCRATCH_DIR on every managed Shell call, including here-documents. In Auto, scratch-only calls may be isolated from the workspace. Resolve original inputs and final destinations from KITE_WORKSPACE_DIR in separately authorized calls. Keep the default for project operations and separate delivery calls.',
    'Prefer stdin for transient input. Keep temporary scripts, drafts, previews and other intermediates in KITE_SCRATCH_DIR, shared across managed Shell calls in this task and workspace. Re-read it each call. If unavailable, use stdin or a single call with its private temp directory. Never use the workspace for scratch files. Preserve existing files and save only requested outputs and intended changes in the workspace or authorized destination.',
    'Publish a verified top-level scratch file to a new workspace filename with the document helper publish --input <scratch-name> --out <final-name>. This saves and delivers it in one call. Do not copy or stage it again. Scratch files expire when the task ends.',
    'To continue editing an earlier delivery from this session, use the document helper in a standalone Shell command: `"$KITE_DOCUMENTS_BUN" --no-install "$KITE_DOCUMENTS_HELPER" history --input latest` (PowerShell prefix: `& $env:KITE_DOCUMENTS_BUN --no-install $env:KITE_DOCUMENTS_HELPER`). Page with next if needed. Select the matching fileId by name and time. Ask if ambiguous. Use the same prefix with `checkout --input <fileId>` for ordinary edits. It prefers the latest saved workspace file, including local edits, and falls back to the archive only if missing. Honor an explicitly supplied current file or new upload first. Only for explicit restoration or a specific archived version, use `checkout --input <fileId> --mode archived`. Work on the returned scratch draft, preserve local changes and publish under a new name. For exact restoration publish the unchanged draft. On document_version_conflict or an unverified source, stop and explain that nothing was published. The latest local contents are unknown. Omit stale draft values and ask whether to retry from the latest saved file. Never bypass it by copying, staging or switching to the archive.',
  );
  return lines.join('\n');
}
