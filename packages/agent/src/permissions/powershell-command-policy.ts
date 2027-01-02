import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { win32 } from 'node:path';
import {
  powerShellLaunchIdentities,
  runWindowsPowerShellInspection,
  type WindowsPowerShell,
} from '../jobs/windows-powershell';
import { AgentError } from '../storage/types';
import { sensitive } from './file-path-hazards';
import { gitQuery as buildGitQuery } from './git-read';
import { reviewFileCandidates } from './shell-file-evidence';
// ParseInput comes from the same PowerShell installation as the job. The helper
// projects syntax only. It never resolves a model-supplied name by importing a module.
import { collectHazards, type ShellAction } from './shell-hazards';
import { readOnlyRipgrepPaths } from './shell-search';

const inspectAst = `
function Get-Literal($node, $allowNumber = $false) {
    if ($node -is [System.Management.Automation.Language.StringConstantExpressionAst]) { return $node.Value }
    if ($allowNumber -and $node -is [System.Management.Automation.Language.ConstantExpressionAst] -and
        ($node.Value -is [int] -or $node.Value -is [long]) -and $node.Extent.Text -match '^(?:0|-?[1-9][0-9]*)$') { return $node.Extent.Text }
    return $null
}
$tokens = $null
$errors = $null
$root = [System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(), [ref]$tokens, [ref]$errors)
$nodes = $root.FindAll({ param($node) $true }, $true)
if ($nodes.Count -gt 4096) { throw 'AST node limit' }
$entryScript = $null
$singleInvocation = $false
$officeCliAlias = $false
if ($errors.Count -eq 0 -and $null -eq $root.ScriptRequirements -and
    $null -eq $root.ParamBlock -and $null -eq $root.BeginBlock -and $null -eq $root.ProcessBlock -and
    $root.UsingStatements.Count -eq 0 -and $root.EndBlock.Unnamed -and
    $root.EndBlock.Statements.Count -eq 1 -and $root.EndBlock.Traps.Count -eq 0) {
    $statement = $root.EndBlock.Statements[0]
    if ($statement -is [System.Management.Automation.Language.PipelineAst] -and $statement.PipelineElements.Count -eq 1) {
        $invocation = $statement.PipelineElements[0]
        if ($invocation -is [System.Management.Automation.Language.CommandAst] -and $invocation.Redirections.Count -eq 0 -and
            $invocation.InvocationOperator.ToString() -in 'Unknown','Ampersand') {
            $name = $invocation.GetCommandName()
            $singleInvocation = $true
            $first = $invocation.CommandElements[0]
            if ($invocation.InvocationOperator.ToString() -eq 'Ampersand' -and
                $first -is [System.Management.Automation.Language.VariableExpressionAst] -and
                $first.Extent.Text -match '^\\$(?:env:KITE_OFFICE_CLI|[{]env:KITE_OFFICE_CLI[}])$') {
                $officeCliAlias = $true
            }
            if ($name -match '[.]ps1$' -and ($name.Contains('\\') -or $name.Contains('/'))) {
                $entryScript = $name
            }
        }
    }
}
$commands = [System.Collections.Generic.List[object]]::new()
$redirects = [System.Collections.Generic.List[object]]::new()
$simple = $errors.Count -eq 0 -and $null -eq $root.ScriptRequirements
foreach ($node in $nodes) {
    switch ($node.GetType().Name) {
        'CommandAst' {
            $arguments = @(
                for ($index = 1; $index -lt $node.CommandElements.Count; $index++) {
                    $element = $node.CommandElements[$index]
                    if ($element -is [System.Management.Automation.Language.CommandParameterAst]) {
                        @{ parameter = $element.ParameterName; value = (Get-Literal $element.Argument $true); attached = $null -ne $element.Argument }
                    } else {
                        @{ value = (Get-Literal $element $true) }
                    }
                }
            )
            $commands.Add(@{ name = $node.GetCommandName(); arguments = $arguments;
                statement = $node.Extent.Text;
                standalone = $node.Parent -is [System.Management.Automation.Language.PipelineAst] -and
                    $node.Parent.Parent -eq $root.EndBlock -and $node.Parent.Extent.Text -ceq $node.Extent.Text;
                bareStatement = $node.Parent -is [System.Management.Automation.Language.PipelineAst] -and
                    $node.Parent.PipelineElements.Count -eq 1 -and $node.Redirections.Count -eq 0;
                piped = $node.Parent -is [System.Management.Automation.Language.PipelineAst] -and $node.Parent.PipelineElements[0] -ne $node })
            if ($node.InvocationOperator.ToString() -ne 'Unknown') { $simple = $false }
        }
        'FileRedirectionAst' { $redirects.Add(@{ value = (Get-Literal $node.Location) }) }
        'ConstantExpressionAst' {
            if (($node.Parent -isnot [System.Management.Automation.Language.CommandAst] -and
                 $node.Parent -isnot [System.Management.Automation.Language.CommandParameterAst]) -or
                 $null -eq (Get-Literal $node $true)) { $simple = $false }
        }
        { $_ -in 'ScriptBlockAst','NamedBlockAst','PipelineAst','StringConstantExpressionAst','CommandParameterAst','MergingRedirectionAst' } { }
        default { $simple = $false }
    }
}
if ($tokens.Text -contains '--%') { $simple = $false }
[Console]::WriteLine((ConvertTo-Json -Depth 6 -Compress -InputObject @{
    valid = $errors.Count -eq 0; simple = $simple; commands = $commands.ToArray(); redirects = $redirects.ToArray(); entryScript = $entryScript
    singleInvocation = $singleInvocation; officeCliAlias = $officeCliAlias; officeCliPlain = $tokens.Kind -notcontains 'Semi'
}))`;

type Argument = { value: string | null; parameter?: string; attached?: boolean };
type Invocation = {
  name: string | null;
  arguments: Argument[];
  piped: boolean;
  bareStatement: boolean;
  standalone: boolean;
  statement: string;
};
type Syntax = {
  valid: boolean;
  simple: boolean;
  commands: Invocation[];
  redirects: Argument[];
  entryScript: string | null;
  singleInvocation: boolean;
  officeCliAlias?: boolean;
  officeCliPlain?: boolean;
};
// Competing parent, child and step policies can assess the same exact command.
// The syntax key binds the parser identity. Recompute scope on every call.
const syntaxCache = new Map<string, Syntax>();
type PathUse = 'read' | 'write' | 'remove';
type PathInput = { value: string; use: PathUse };
type Parameter = PathUse | 'text' | 'switch';
type Command = {
  module: 'core' | 'management' | 'utility';
  positional?: readonly Parameter[];
  parameters?: Record<string, Parameter>;
  network?: boolean;
};

const path = { path: 'read', literalpath: 'read' } as const;
const destination = { path: 'write', literalpath: 'write' } as const;
const removal = { path: 'remove', literalpath: 'remove' } as const;
const commands: Readonly<Record<string, Command>> = {
  'get-location': { module: 'management' },
  'get-childitem': {
    module: 'management',
    positional: ['read'],
    parameters: {
      ...path,
      name: 'switch',
      file: 'switch',
      directory: 'switch',
      force: 'switch',
      filter: 'text',
      recurse: 'switch',
      depth: 'text',
    },
  },
  'get-item': {
    module: 'management',
    positional: ['read'],
    parameters: { ...path, force: 'switch' },
  },
  'test-path': {
    module: 'management',
    positional: ['read'],
    parameters: { ...path, pathtype: 'text' },
  },
  'get-content': {
    module: 'management',
    positional: ['read'],
    parameters: { ...path, raw: 'switch', encoding: 'text', totalcount: 'text', tail: 'text' },
  },
  'select-string': {
    module: 'utility',
    positional: ['text', 'read'],
    parameters: {
      ...path,
      pattern: 'text',
      simplematch: 'switch',
      casesensitive: 'switch',
      list: 'switch',
      quiet: 'switch',
      encoding: 'text',
    },
  },
  'select-object': {
    module: 'utility',
    parameters: {
      first: 'text',
      last: 'text',
      skip: 'text',
      unique: 'switch',
      property: 'text',
    },
  },
  'measure-object': {
    module: 'utility',
    parameters: { line: 'switch', word: 'switch', character: 'switch' },
  },
  'out-string': {
    module: 'utility',
    parameters: { stream: 'switch', width: 'text' },
  },
  'write-output': {
    module: 'utility',
    positional: ['text'],
    parameters: { inputobject: 'text', noenumerate: 'switch' },
  },
  'set-content': {
    module: 'management',
    positional: ['write', 'text'],
    parameters: {
      ...destination,
      value: 'text',
      encoding: 'text',
      nonewline: 'switch',
      force: 'switch',
    },
  },
  'add-content': {
    module: 'management',
    positional: ['write', 'text'],
    parameters: {
      ...destination,
      value: 'text',
      encoding: 'text',
      nonewline: 'switch',
      force: 'switch',
    },
  },
  'out-file': {
    module: 'utility',
    positional: ['write'],
    parameters: {
      filepath: 'write',
      literalpath: 'write',
      encoding: 'text',
      append: 'switch',
      noclobber: 'switch',
      nonewline: 'switch',
    },
  },
  'copy-item': {
    module: 'management',
    positional: ['read', 'write'],
    parameters: { ...path, destination: 'write', force: 'switch' },
  },
  'move-item': {
    module: 'management',
    positional: ['remove', 'write'],
    parameters: { ...removal, destination: 'write', force: 'switch' },
  },
  'remove-item': {
    module: 'management',
    positional: ['remove'],
    parameters: { ...removal, force: 'switch' },
  },
  'invoke-webrequest': {
    module: 'utility',
    positional: ['text'],
    network: true,
    parameters: {
      uri: 'text',
      usebasicparsing: 'switch',
      outfile: 'write',
      infile: 'read',
      method: 'text',
    },
  },
  'invoke-restmethod': {
    module: 'utility',
    positional: ['text'],
    network: true,
    parameters: {
      uri: 'text',
      usebasicparsing: 'switch',
      outfile: 'write',
      infile: 'read',
      method: 'text',
    },
  },
};
const aliases: Readonly<Record<string, string>> = {
  pwd: 'get-location',
  gl: 'get-location',
  dir: 'get-childitem',
  ls: 'get-childitem',
  gci: 'get-childitem',
  gi: 'get-item',
  cat: 'get-content',
  type: 'get-content',
  gc: 'get-content',
  sls: 'select-string',
  select: 'select-object',
  measure: 'measure-object',
  echo: 'write-output',
  write: 'write-output',
  sc: 'set-content',
  ac: 'add-content',
  cp: 'copy-item',
  copy: 'copy-item',
  cpi: 'copy-item',
  mv: 'move-item',
  move: 'move-item',
  mi: 'move-item',
  rm: 'remove-item',
  rmdir: 'remove-item',
  del: 'remove-item',
  erase: 'remove-item',
  rd: 'remove-item',
  ri: 'remove-item',
  iwr: 'invoke-webrequest',
  curl: 'invoke-webrequest',
  wget: 'invoke-webrequest',
  irm: 'invoke-restmethod',
  icm: 'invoke-command',
  saps: 'start-process',
  start: 'start-process',
  ii: 'invoke-item',
};
const networkCommands = new Set([
  'curl.exe',
  'wget.exe',
  'ssh',
  'ssh.exe',
  'scp',
  'scp.exe',
  'sftp',
  'sftp.exe',
  'ftp.exe',
  'ping',
  'ping.exe',
  'tracert',
  'tracert.exe',
  'nslookup',
  'nslookup.exe',
  'test-connection',
  'test-netconnection',
  'resolve-dnsname',
  'invoke-command',
  'enter-pssession',
  'new-pssession',
]);
const delegatedCommands = new Set([
  'invoke-command',
  'enter-pssession',
  'new-pssession',
  'invoke-wmimethod',
  'invoke-cimmethod',
  'register-scheduledtask',
  'start-scheduledtask',
  'schtasks.exe',
  'register-scheduledjob',
  'start-bitstransfer',
  'bitsadmin.exe',
  'start-service',
  'stop-service',
  'set-service',
  'restart-service',
  'new-service',
  'sc.exe',
  'invoke-item',
  'wmic.exe',
]);
const destructiveCommands = new Set([
  'format-volume',
  'clear-disk',
  'remove-partition',
  'format',
  'format.com',
]);

function commandName(value: string) {
  const name = value.toLowerCase();
  const bare = !/[\\/:]/u.test(name);
  const leaf = win32.basename(name);
  return {
    name: bare && Object.hasOwn(aliases, leaf) ? aliases[leaf]! : leaf,
    bare,
    module: /^microsoft\.powershell\.(core|management|utility)\\[^\\/:]+$/u.exec(name)?.[1],
  };
}

function pathText(value: string) {
  return value.replace(/^(?:Microsoft\.PowerShell\.Core\\)?FileSystem::/iu, '');
}

function argumentPaths(invocation: Invocation, command: Command, paths: PathInput[]) {
  let known = true;
  let positional = 0;
  let namedValue = false;
  const pathStart = paths.length;
  const arguments_ = invocation.arguments;
  for (let index = 0; index < arguments_.length; index++) {
    const argument = arguments_[index]!;
    const parameter = argument.parameter?.toLowerCase();
    const role = parameter ? command.parameters?.[parameter] : command.positional?.[positional++];
    if (role === 'switch') {
      if (argument.attached) known = false;
      continue;
    }
    if (!role) {
      known = false;
      continue;
    }
    if (parameter) namedValue = true;
    const value =
      parameter && !argument.attached && arguments_[index + 1]?.parameter === undefined
        ? arguments_[++index]?.value
        : argument.value;
    if (typeof value !== 'string') known = false;
    else if (role !== 'text') paths.push({ value, use: role });
  }
  const explicitPaths = paths.slice(pathStart);
  // Mixed binding and pipeline-supplied path arguments can target a different object.
  if (namedValue && positional > 0) return false;
  const expected = command.positional ?? [];
  for (const role of ['write', 'remove'] as const)
    if (expected.includes(role) && !explicitPaths.some((path) => path.use === role)) return false;
  if (
    invocation.piped &&
    expected.includes('read') &&
    !explicitPaths.some((path) => path.use === 'read')
  )
    return false;
  return known;
}

function nativeArguments(invocation: Invocation) {
  const args: string[] = [];
  for (const argument of invocation.arguments) {
    if (argument.attached) return;
    const value = argument.parameter ? `-${argument.parameter}` : argument.value;
    if (
      value === null ||
      value.includes('"') ||
      value === '--%' ||
      (value.endsWith('\\') && /\s/u.test(value)) ||
      Array.from(value).some((character) => character.charCodeAt(0) < 32)
    )
      return;
    args.push(value);
  }
  return args;
}

// Platform-native spellings of the same deliberately narrow POSIX reads.
function sha256LiteralPath(invocation: Invocation): string | undefined {
  const args = invocation.arguments;
  if (args.length !== 2 && args.length !== 4) return;
  let file: string | undefined;
  let algorithm = false;
  for (let i = 0; i < args.length; i += 2) {
    const [parameter, value] = [args[i], args[i + 1]];
    if (parameter?.attached || value?.parameter || !value?.value) return;
    const name = parameter?.parameter?.toLowerCase();
    if (name === 'literalpath' && file === undefined) file = value.value;
    else if (name === 'algorithm' && !algorithm && value.value.toLowerCase() === 'sha256')
      algorithm = true;
    else return;
  }
  return file;
}

async function verifiedQueryInput(
  workspace: string,
  cwd: string,
  operand: string,
  signal?: AbortSignal,
) {
  if (
    operand.startsWith('-') ||
    /^[\\/]{2}|^[a-z]:(?![\\/])/iu.test(operand) ||
    /[*?[\]\p{Cc}\p{Cf}:]/u.test(operand.replace(/^[a-z]:/iu, '')) ||
    operand
      .split(/[\\/]/u)
      .some((part) => part === '..' || (part.startsWith('.') && part !== '.')) ||
    /\.(?:pem|key|p12|pfx)$/iu.test(operand)
  )
    return false;
  const resolved = win32.resolve(cwd, operand);
  if (!within(workspace, resolved) || !(await ordinaryWorkspacePath(workspace, resolved, signal)))
    return false;
  try {
    const file = await lstat(resolved);
    return file.isFile() && file.nlink === 1;
  } catch {
    return false;
  }
}

function within(root: string, path: string) {
  const relative = win32.relative(root, path);
  return relative !== '..' && !relative.startsWith('..\\') && !win32.isAbsolute(relative);
}

function networkPath(value: string) {
  return /^[\\/]{2}(?:[^?.]|\?[\\/]unc[\\/])/iu.test(value);
}

async function ordinaryWorkspacePath(root: string, path: string, signal?: AbortSignal) {
  let current = root;
  for (const segment of win32.relative(root, path).split('\\').filter(Boolean)) {
    signal?.throwIfAborted();
    current = win32.join(current, segment);
    try {
      if ((await lstat(current)).isSymbolicLink()) return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
  }
  return true;
}

export interface PowerShellAssessment {
  readonly readOnly: boolean;
  readonly uncertain: boolean;
  readonly network: boolean;
  readonly outsideWrite: boolean;
  readonly denial: string | null;
}

export interface PowerShellClassification extends PowerShellAssessment {
  readonly fileOperands?: readonly { path: string; write: boolean }[];
  hazards?: ShellAction[];
  operandCommands?: string[][];
  readonly entryScript?: string;
  /** Investigation hints only. Never establish native execution semantics or a safe read. */
  readonly literalArgv?: readonly string[];
  readonly reviewFiles?: ReturnType<typeof reviewFileCandidates>;
  readonly usesRipgrep?: true;
  readonly pinRipgrep?: 'command' | 'script';
  readonly gitQuery?: readonly string[];
  readonly gitSteps?: readonly {
    command: string;
    pinRipgrep: boolean;
    argv?: readonly string[];
    query?: readonly string[];
  }[];
  readonly officeCli?: { readonly argv: readonly string[]; readonly configuredAlias: boolean };
}

const ripgrepNames = ['rg', 'rg.exe'];

export function createPowerShellCommandPolicy(
  shell: WindowsPowerShell,
  workspace: string,
  rg: string,
  gitAvailable = false,
) {
  const identities = powerShellLaunchIdentities(shell);
  const parserIdentity = createHash('sha256')
    .update(JSON.stringify([shell.systemDirectory, identities]))
    .digest('hex');
  const systemRoot = win32.dirname(shell.systemDirectory);
  const systemTar = win32.join(shell.systemDirectory, 'tar.exe');
  const bundledRg = rg.toLowerCase().replaceAll('/', '\\');
  return {
    assets: identities.map((identity) => ({ path: identity.canonical, digest: identity.digest! })),
    async assess(
      source: string,
      cwd = workspace,
      signal?: AbortSignal,
    ): Promise<PowerShellClassification> {
      if (source.includes('\0') || Buffer.from(source).toString('utf8') !== source)
        throw new AgentError('invalid_shell_arguments');
      const cacheKey = source.length <= 8192 ? `${parserIdentity}:${source}` : undefined;
      let syntax = cacheKey === undefined ? undefined : syntaxCache.get(cacheKey);
      if (!syntax) {
        try {
          syntax = JSON.parse(
            await runWindowsPowerShellInspection(shell, inspectAst, source, signal),
          ) as Syntax;
          if (!Array.isArray(syntax.commands) || !Array.isArray(syntax.redirects)) throw Error();
          if (cacheKey !== undefined) {
            if (syntaxCache.size >= 32) syntaxCache.delete(syntaxCache.keys().next().value!);
            syntaxCache.set(cacheKey, syntax);
          }
        } catch (error) {
          signal?.throwIfAborted();
          if (error instanceof Error && error.message === 'confined_launch_asset_changed')
            throw new AgentError('shell_parser_asset_changed');
          throw new AgentError('shell_parser_failed');
        }
      }
      signal?.throwIfAborted();
      let uncertain = !syntax.simple || !within(workspace, cwd);
      let network = networkPath(cwd);
      let outsideWrite = false;
      const operandCommands = syntax.commands.flatMap((c) => {
        const args = nativeArguments(c);
        return c.name && args ? [[c.name, ...args]] : [];
      });
      const hazards: ShellAction[] = [];
      for (const cmd of syntax.commands) {
        if (!cmd.name) continue;
        const name = commandName(cmd.name).name;
        collectHazards(
          hazards,
          [
            name,
            ...cmd.arguments.map((arg) =>
              arg.parameter
                ? '-' + arg.parameter + (arg.attached ? ':attached' : '')
                : (arg.value ?? '\0'),
            ),
          ],
          true,
        );
      }
      for (const redirect of syntax.redirects)
        if (redirect.value) collectHazards(hazards, ['redirect', redirect.value]);
      // Syntax errors disable the read shortcut. The authorized interpreter reports them.
      let denial: string | null = null;
      const paths: PathInput[] = [];
      let pinRipgrep = false;
      let usesRipgrep = false;
      let gitQuery: readonly string[] | undefined;
      const batch =
        syntax.simple &&
        syntax.commands.length > 1 &&
        syntax.commands.length <= 16 &&
        syntax.redirects.length === 0 &&
        syntax.commands.every(
          (c) =>
            c.standalone &&
            c.bareStatement &&
            c.name &&
            [
              'git',
              'git.exe',
              ...ripgrepNames,
              'get-location',
              'get-childitem',
              'get-content',
              'write-output',
              'get-item',
            ].includes(c.name.toLowerCase()),
        );
      const approvedGit = new Map<
        Invocation,
        { argv: readonly string[]; query: readonly string[] }
      >();
      for (const invocation of syntax.commands) {
        if (!invocation.name) {
          uncertain = true;
          continue;
        }
        const { name, bare, module } = commandName(invocation.name);
        const specification = Object.hasOwn(commands, name) ? commands[name] : undefined;
        if (specification?.network || networkCommands.has(name)) network = true;
        const parameters = invocation.arguments.filter((argument) => argument.parameter);
        if (parameters.some((argument) => argument.parameter!.toLowerCase() === 'computername'))
          network = true;
        if (destructiveCommands.has(name)) denial = 'shell_command_hard_denied';
        if (
          delegatedCommands.has(name) ||
          (name === 'start-process' &&
            (!parameters.some(
              (argument) =>
                argument.parameter!.toLowerCase() === 'nonewwindow' && !argument.attached,
            ) ||
              parameters.some((argument) => argument.parameter!.toLowerCase() === 'verb')))
        )
          denial = 'shell_powershell_delegation_unsupported';
        if (
          invocation.name.toLowerCase().replaceAll('/', '\\') === bundledRg ||
          (bare && ripgrepNames.includes(name))
        ) {
          const args = nativeArguments(invocation);
          const operands = args && readOnlyRipgrepPaths(args);
          if (!operands) uncertain = true;
          else {
            for (const value of operands) if (value !== '-') paths.push({ value, use: 'read' });
            usesRipgrep = true;
            pinRipgrep ||= bare;
          }
        } else if (gitAvailable && bare && ['git', 'git.exe'].includes(name)) {
          const args = nativeArguments(invocation);
          const query = args && buildGitQuery(args);
          if (
            !query ||
            (!batch && syntax.commands.length !== 1) ||
            !invocation.bareStatement ||
            args?.some(networkPath)
          )
            uncertain = true;
          else {
            if (batch) approvedGit.set(invocation, { argv: [invocation.name, ...args!], query });
            else gitQuery = query;
          }
        } else if (
          (name === 'get-filehash' && (bare || module === 'utility')) ||
          invocation.name.toLowerCase().replaceAll('/', '\\') === systemTar.toLowerCase()
        ) {
          const sha = name === 'get-filehash';
          const args = nativeArguments(invocation);
          const file = sha
            ? sha256LiteralPath(invocation)
            : args?.length === 2 && args[0] === '-tf' && /\.zip$/iu.test(args[1] ?? '')
              ? args[1]
              : undefined;
          if (
            !syntax.singleInvocation ||
            syntax.commands.length !== 1 ||
            syntax.redirects.length > 0 ||
            !file ||
            !(await verifiedQueryInput(workspace, cwd, file, signal)) ||
            (!sha &&
              !(
                (await lstat(systemTar).catch(() => null))?.isFile() &&
                (await realpath(systemTar).catch(() => '')).toLowerCase() ===
                  systemTar.toLowerCase()
              ))
          )
            uncertain = true;
          else {
            // Ampersand by itself is not a simple PowerShell invocation. The
            // proven single literal call to the system tar is the exception.
            if (!sha) uncertain = !within(workspace, cwd) || !syntax.valid;
            paths.push({ value: file, use: 'read' });
          }
        } else if (specification) {
          if (!bare && module !== specification.module) uncertain = true;
          if (!argumentPaths(invocation, specification, paths)) uncertain = true;
          if (name === 'remove-item') {
            // Scan literal candidates even when an unknown option prevents exact binding.
            for (const argument of invocation.arguments)
              if (argument.value !== null && !argument.parameter)
                paths.push({ value: argument.value, use: 'remove' });
          }
        } else uncertain = true;
        if (uncertain)
          for (const argument of invocation.arguments)
            if (argument.value && networkPath(pathText(argument.value))) network = true;
      }
      for (const redirect of syntax.redirects) {
        if (redirect.value === null) uncertain = true;
        else paths.push({ value: redirect.value, use: 'write' });
      }
      const knownPaths = !uncertain && !network;
      let writes = false;
      for (const input of paths) {
        const value = pathText(input.value);
        const writing = input.use !== 'read';
        writes ||= writing;
        if (networkPath(value)) {
          network = true;
          outsideWrite ||= writing;
          continue;
        }
        if (
          !value ||
          /^[\\/]{2}/u.test(value) ||
          /^[a-z]:(?![\\/])/iu.test(value) ||
          /:/u.test(value.replace(/^[a-z]:/iu, ''))
        ) {
          uncertain = true;
          outsideWrite ||= writing && !!value;
          continue;
        }
        const resolved = win32.resolve(cwd, value);
        if (!writing && sensitive.test(win32.relative(workspace, resolved))) uncertain = true;
        const wildcard = resolved.search(/[*?[\]]/u);
        const base = wildcard < 0 ? resolved : resolved.slice(0, wildcard);
        if (
          input.use === 'remove' &&
          (base === win32.parse(resolved).root ||
            within(systemRoot, base) ||
            (wildcard >= 0 && systemRoot.toLowerCase().startsWith(base.toLowerCase())))
        )
          denial = 'shell_command_hard_denied';
        if (wildcard >= 0) uncertain = true;
        if (!within(workspace, resolved)) {
          outsideWrite ||= writing;
          if (!writing) uncertain = true;
        } else if (!(await ordinaryWorkspacePath(workspace, resolved, signal))) uncertain = true;
      }
      const readOnly = !denial && !uncertain && !network && !writes;
      const single =
        syntax.singleInvocation && syntax.commands.length === 1 ? syntax.commands[0] : undefined;
      const args = single && nativeArguments(single);
      const officeName = syntax.officeCliAlias ? 'officecli' : single?.name;
      const officeCli =
        syntax.valid &&
        syntax.officeCliPlain &&
        !syntax.redirects.length &&
        !network &&
        args &&
        officeName &&
        /(?:^|[\\/])officecli(?:[.]exe)?$/iu.test(officeName)
          ? { argv: [officeName, ...args], configuredAlias: syntax.officeCliAlias === true }
          : undefined;
      const reviewFiles =
        single?.name && args ? reviewFileCandidates([single.name, ...args]) : undefined;
      return {
        ...(hazards.length ? { hazards } : {}),
        ...(syntax.valid &&
        syntax.commands.length === operandCommands.length &&
        !syntax.redirects.length
          ? { operandCommands }
          : {}),
        uncertain,
        network,
        outsideWrite,
        ...(knownPaths &&
        !network &&
        !denial &&
        paths.length &&
        paths.every((item) => !/[?*[\]]/u.test(item.value))
          ? {
              fileOperands: paths.map((item) => ({
                path: pathText(item.value),
                write: item.use !== 'read',
              })),
            }
          : {}),
        denial,
        readOnly,
        ...(syntax.entryScript ? { entryScript: syntax.entryScript } : {}),
        ...(single?.name && args ? { literalArgv: [single.name, ...args] } : {}),
        ...(reviewFiles ? { reviewFiles } : {}),
        ...(officeCli ? { officeCli } : {}),
        ...(readOnly && usesRipgrep ? { usesRipgrep: true as const } : {}),
        ...(readOnly && pinRipgrep
          ? {
              pinRipgrep:
                syntax.commands.length === 1 && syntax.commands[0]?.bareStatement
                  ? ('command' as const)
                  : ('script' as const),
            }
          : {}),
        ...(readOnly && gitQuery ? { gitQuery } : {}),
        ...(readOnly && approvedGit.size
          ? {
              gitSteps: syntax.commands.map((c) => ({
                command: c.statement,
                pinRipgrep: ripgrepNames.includes(c.name!.toLowerCase()),
                ...approvedGit.get(c),
              })),
            }
          : {}),
      };
    },
  };
}

export function powerShellScopeDenial(
  assessment: PowerShellAssessment,
  scope: { filesystem: string; network: string },
) {
  if (assessment.denial) return assessment.denial;
  if (assessment.network && scope.network !== 'internet')
    return 'shell_network_permission_required';
  if (assessment.outsideWrite && scope.filesystem !== 'full_access')
    return 'shell_filesystem_permission_required';
  return null;
}
