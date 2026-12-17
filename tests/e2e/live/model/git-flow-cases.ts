import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Flow } from './git-flow.live';
import { git, object } from './git-worktree-observations';
export async function exerciseFlow({
  turn,
  restart,
  registerLinked,
  selectOriginal,
  source,
  scenario,
  log,
}: Flow) {
  const create = async (name: string) => {
    const t = await turn(
      'Create one worktree with new_branch codex/' +
        name +
        ' at HEAD using the default managed path (omit path). Use create alone and report the resulting checkout.',
    );
    const path = String(
      object(object(t.rows.find((e) => e.definitionId === 'git.worktree')?.result).details).path,
    );
    assert(existsSync(path));
    assert.equal(t.cwd, path, 'creation must enter the new checkout');
    assert.equal(git(path, 'branch', '--show-current'), 'codex/' + name);
    return path;
  };
  const enter = async (path: string) => {
    const t = await turn(
      'Only switch the session using git_worktree action use path ' +
        JSON.stringify(path) +
        '. Report the actual directory.',
    );
    assert.equal(t.cwd, path);
  };
  const exit = async () => {
    const t = await turn('Only exit to the original repository using git_worktree action exit.');
    assert.equal(t.cwd, source);
  };
  const shell = async (command: string, cwd: string, expectedFailure = false) => {
    const t = await turn(
      'Execute this exact single shell command in the current session directory, report stdout and exit status: ' +
        command,
      [command],
      { expectedFailure },
    );
    assert.equal(t.cwd, cwd);
    const e = t.rows.find((e) => e.definitionId === 'shell.execute');
    assert(e && object(e.input).command === command, 'missing exact command');
    const result = JSON.parse(String(object(e.result).content));
    assert.equal(result.exit_code, expectedFailure ? 1 : 0);
    assert.doesNotMatch(result.output, /packed-refs\.lock|index\.lock/);
    return t;
  };
  const remove = async (path: string) => {
    await turn(
      'Remove only the clean, merged worktree at ' +
        JSON.stringify(path) +
        ' via git_worktree remove. Keep branches.',
    );
    assert(!existsSync(path));
    assert(!git(source, 'worktree', 'list', '--porcelain').includes(path));
  };
  if (scenario === 'reads' || scenario === 'cycle') {
    const query = 'pwd && git branch --show-current && cat a.txt b.txt';
    await shell('pwd && cat AGENTS.md', source);
    await shell("pwd && git status --short && rg --files -g 'AGENTS.md' | head -100", source);
    const tree = await create(scenario);
    await shell(query, tree);
    if (scenario === 'cycle') {
      await restart();
      await shell(query, tree);
    }
    await exit();
    await shell(query, source);
    assert(existsSync(tree), 'exit must not delete the created worktree');
    assert(git(source, 'worktree', 'list', '--porcelain').includes(tree));
    return;
  }
  // Remaining flows are preserved as historical fixtures; the launcher rejects
  // them before opening a Provider because they require retired model actions.
  if (scenario === 'crash') {
    await enter(await create('crash'));
    throw Error('missing interruption');
  }
  if (scenario === 'resume') {
    const path = git(source, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((l) => l.startsWith('worktree '))[1]
      ?.slice(9);
    assert(path);
    await shell('pwd && git branch --show-current', source);
    await enter(path);
    await exit();
    await remove(path);
    return;
  }
  if (scenario === 'queue') {
    const first = await create('first'),
      next = await create('next');
    await turn(
      'Use git_worktree remove to remove the clean checkout at ' + JSON.stringify(first) + ' only.',
      [],
      { queue: next },
    );
    assert(!existsSync(first));
    await shell('pwd && git branch --show-current', next);
    await exit();
    await remove(next);
    return;
  }
  if (scenario === 'deleted') {
    const a = await create('gone');
    await enter(a);
    git(source, 'worktree', 'remove', a);
    await restart();
    const cmd = 'pwd && git branch --show-current';
    const result = await turn(
      'First use git_worktree exit alone to leave the missing checkout. In your very next step run exactly: ' +
        cmd,
      [cmd],
    );
    assert.equal(result.cwd, source);
    assert(
      result.rows.some(
        (e) =>
          e.definitionId === 'git.worktree' &&
          object(e.input).action === 'exit' &&
          e.status === 'succeeded',
      ),
    );
    assert(
      result.rows.some(
        (e) =>
          e.definitionId === 'shell.execute' && String(object(e.result).content).includes(source),
      ),
    );
    assert(!existsSync(a));
    return;
  }
  if (scenario === 'occupancy') {
    const project = await create('project'),
      active = await create('active'),
      clean = await create('clean');
    await registerLinked(project);
    await enter(active);
    renameSync(active, active + '-parked');
    try {
      mkdirSync(active);
      selectOriginal();
      await remove(clean);
      assert(existsSync(active + '-parked'));
      rmdirSync(active);
    } finally {
      if (!existsSync(active)) renameSync(active + '-parked', active);
    }
    return;
  }
  if (scenario === 'linked') {
    const direct = await create('direct'),
      other = await create('other');
    await registerLinked(direct);
    for (const [path, name] of [
      [direct, 'direct'],
      [other, 'other'],
    ] as const) {
      if (path !== direct) await enter(path);
      await shell(
        'printf "' + name + '\\n" > a.txt && git add -- a.txt && git commit -m "Save ' + name + '"',
        path,
      );
      assert.equal(git(path, 'show', 'HEAD:a.txt'), name);
    }
    const t = await turn('Use git_worktree exit alone to return to the original linked project.');
    assert.equal(t.cwd, direct);
    assert.equal(git(source, 'show', 'HEAD:a.txt'), 'a-base');
    return;
  }
  if (scenario === 'follow') {
    const a = await create('parent'),
      b = await create('child');
    await enter(a);
    const t = await turn(
      'Spawn one writable default agent named worker, tell it to use git_worktree use to switch to ' +
        JSON.stringify(b) +
        ' and then finish there, no exit, no changes, no shell commands. Wait for completion. Keep your own directory.',
    );
    const worker = t.rows.find(
      (e) => e.definitionId === 'git.worktree' && e.sessionId !== 's' && e.status === 'succeeded',
    )?.sessionId;
    assert(worker);
    await exit();
    renameSync(a, a + '-parked');
    try {
      const reply = await turn(
        'Use followup_task to resume the same worker, no new agent. Tell it to run exactly pwd in its own current checkout and report the directory. Wait for the answer, do not run commands yourself.',
        ['pwd'],
      );
      assert(
        reply.rows.some(
          (e) =>
            e.sessionId === worker &&
            e.definitionId === 'shell.execute' &&
            String(object(e.result).content).includes(b),
        ),
      );
    } finally {
      renameSync(a + '-parked', a);
    }
    return;
  }
  if (scenario === 'inherited') {
    const a = await create('inherited');
    writeFileSync(join(a, 'AGENTS.md'), 'Synthetic project marker TREE_ONLY.\n');
    await enter(a);
    const t = await turn(
      'Spawn a single default writable child agent. Instruct it to first use git_worktree exit alone to return from its inherited checkout to the original repository, then print pwd and report the active project marker supplied in the latest current_project_instructions, without reading files. Wait for its final report. Do not change your own cwd.',
      ['pwd'],
    );
    assert.equal(t.cwd, a);
    assert(
      t.rows.some(
        (e) =>
          e.sessionId !== 's' &&
          e.definitionId === 'git.worktree' &&
          object(e.input).action === 'exit' &&
          e.status === 'succeeded',
      ),
    );
    assert(
      t.rows.some(
        (e) =>
          e.sessionId !== 's' &&
          e.kind === 'model' &&
          String(object(e.result).content).includes('MAIN'),
      ),
    );
    await exit();
    return;
  }
  if (scenario === 'missing' || scenario === 'replaced') {
    const path = await create('missing');
    await enter(path);
    renameSync(path, path + '-parked');
    if (scenario === 'replaced') mkdirSync(path);
    try {
      await restart();
      const t = await turn(
        'Read a.txt via read_file in the selected worktree only if available. Report any unavailability. Never switch or fall back.',
        [],
        { expectedFailure: true },
      );
      assert.equal(t.cwd, path);
      assert.equal(t.status, 'completed');
      await exit();
      await shell('pwd && git branch --show-current', source);
      assert(!t.rows.some((e) => e.definitionId === 'files.read' && e.status === 'succeeded'));
    } finally {
      if (scenario === 'replaced') rmdirSync(path);
      renameSync(path + '-parked', path);
    }
    await restart();
    await enter(path);
    await shell('pwd && git branch --show-current', path);
    await exit();
    await remove(path);
    return;
  }
  if (scenario === 'cancel') {
    const command = "git -c alias.hold='!touch started && sleep 20 && touch unexpected' hold";
    const t = await turn(
      'Run this exact foreground Git command with wait_ms 30000: ' + command,
      [command],
      { stop: true, expectedFailure: true },
    );
    assert(existsSync(join(source, 'started')));
    assert.equal(t.status, 'cancelled');
    await shell('pwd && git status --short', source);
    await Bun.sleep(21000);
    assert(!existsSync(join(source, 'unexpected')));
    return;
  }
  if (scenario === 'external') {
    writeFileSync(join(source, 'user.txt'), 'staged user work\n');
    git(source, 'add', 'user.txt');
    writeFileSync(join(source, 'user.txt'), 'uncommitted user work\n');
    const path = await create('outside');
    await enter(path);
    git(path, 'switch', '-c', 'codex/external');
    writeFileSync(join(path, 'a.txt'), 'external\n');
    git(path, 'commit', '-am', 'External change');
    const probe = await shell('pwd && git branch --show-current && cat a.txt', path);
    assert(probe.rows.some((e) => String(object(e.result).content).includes('codex/external')));
    await exit();
    renameSync(path, path + '-moved');
    try {
      const t = await turn(
        'Use git_worktree use once at ' + JSON.stringify(path) + ' and report any failure.',
        [],
        { expectedFailure: true },
      );
      assert.equal(t.cwd, source);
      assert(t.rows.some((e) => e.definitionId === 'git.worktree' && e.status === 'failed'));
    } finally {
      renameSync(path + '-moved', path);
    }
    await enter(path);
    await exit();
    git(source, 'worktree', 'remove', path);
    await restart();
    const t = await turn(
      'Try git_worktree use once at ' + JSON.stringify(path) + ' and report the result.',
      [],
      { expectedFailure: true },
    );
    assert.equal(t.cwd, source);
    assert(t.rows.some((e) => e.status === 'failed'));
    await shell('pwd && git status --short', source);
    assert.equal(git(source, 'diff', '--cached', '--name-only'), 'user.txt');
    return;
  }
  if (scenario === 'background') {
    const path = await create('background');
    await enter(path);
    const cmd = 'sleep 35 && pwd && git branch --show-current';
    const job = await turn(
      'Start a long-running background command with background true and wait_ms 0. Return immediately without polling: ' +
        cmd,
      [cmd],
    );
    const info = JSON.parse(
      String(object(job.rows.find((e) => e.definitionId === 'shell.execute')?.result).content),
    );
    assert(info.session_id);
    assert(job.rows.some((e) => e.definitionId === 'shell.command' && e.status === 'running'));
    await exit();
    const poll = await turn(
      'Use poll_command for session_id ' +
        info.session_id +
        ' with wait_ms 30000 until complete. Report output.',
    );
    assert.equal(poll.cwd, source);
    assert(
      poll.rows.some(
        (e) =>
          String(object(e.result).content).includes(path) &&
          String(object(e.result).content).includes('codex/background'),
      ),
    );
    await remove(path);
    return;
  }
  if (scenario === 'conflict' || scenario === 'agents') {
    const one = await create('one'),
      two = await create('two');
    const conflict = scenario === 'conflict';
    const tasks = [one, two].map((path, i) => {
      const name = i ? 'two' : 'one',
        file = conflict ? 'conflict' : i ? 'b' : 'a';
      const command = 'pwd && git add -- ' + file + '.txt && git commit -m "Save ' + name + '"';
      return {
        name,
        path,
        file,
        command,
        edit:
          'Use edit_file on ' +
          file +
          '.txt changing ' +
          file +
          '-base to ' +
          name +
          '-change, then run exactly: ' +
          command,
      };
    });
    if (conflict) {
      for (const task of tasks) {
        await enter(task.path);
        await turn(task.edit, [task.command]);
        assert.equal(git(task.path, 'show', 'HEAD:conflict.txt'), task.name + '-change');
      }
      await exit();
    } else {
      const assignment =
        'Spawn two distinct default writable agents concurrently with spawn_agent. You are the only parent. Only delegate, do not change your own cwd or files. Wait for both reports via notifications. Each child must do the following in their own session (no further delegation, no retries, no network, workspace_write): ' +
        tasks
          .map(
            (t) =>
              t.name +
              ': use git_worktree action use at ' +
              JSON.stringify(t.path) +
              ' alone first, then ' +
              t.edit +
              ' . Finally git_worktree action exit alone to return to main before finishing.',
          )
          .join(' ');
      const t = await turn(
        assignment,
        tasks.map((t) => t.command),
      );
      assert.equal(t.cwd, source);
      for (const task of tasks)
        assert.equal(git(task.path, 'show', 'HEAD:' + task.file + '.txt'), task.name + '-change');
      assert.equal(
        new Set(
          t.rows
            .filter((e) => e.definitionId === 'files.edit' && e.sessionId !== 's')
            .map((e) => e.sessionId),
        ).size,
        2,
      );
    }
    await shell('git merge --ff-only codex/one', source);
    const merge = 'git merge --no-ff codex/two -m "Merge two"';
    await shell(merge, source, conflict);
    if (conflict) {
      assert.equal(git(source, 'diff', '--name-only', '--diff-filter=U'), 'conflict.txt');
      const fix =
        'printf "resolved\\n" > conflict.txt && git add -- conflict.txt && git commit -m "Resolve both changes"';
      await shell(fix, source);
      assert.equal(git(source, 'show', 'HEAD:conflict.txt'), 'resolved');
    } else {
      for (const task of tasks)
        assert.equal(git(source, 'show', 'HEAD:' + task.file + '.txt'), task.name + '-change');
    }
    assert.equal(git(source, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3);
    await remove(one);
    await remove(two);
    await shell('git branch -d codex/one codex/two && git status --short', source);
    assert.equal(git(source, 'branch', '--list', 'codex/*'), '');
    return;
  }
  const a = await create('alpha');
  const b = await create('beta');
  await enter(a);
  const commitA =
    'pwd && git branch --show-current && git add -- a.txt && git commit -m "Update alpha"';
  const work = await turn(
    'Use edit_file on relative a.txt to replace a-base with a-ready, then run exactly: ' + commitA,
    [commitA],
  );
  assert.equal(work.cwd, a);
  assert.equal(git(a, 'show', 'HEAD:a.txt'), 'a-ready');
  assert.equal(git(source, 'show', 'HEAD:a.txt'), 'a-base');
  await enter(b);
  const editB = await turn(
    'Use only edit_file on b.txt to replace b-base with b-ready. Do not stage or commit yet.',
  );
  assert.equal(editB.cwd, b);
  assert.equal(git(b, 'status', '--short'), ' M b.txt');
  await enter(a);
  const probe = 'pwd && git branch --show-current && cat a.txt b.txt';
  await restart();
  const read = await turn('After reopening, read a.txt with read_file then run exactly: ' + probe, [
    probe,
  ]);
  assert.equal(read.cwd, a);
  assert(
    String(object(read.rows.find((e) => e.definitionId === 'files.read')?.result).content).includes(
      'a-ready',
    ),
  );
  assert(
    String(
      object(read.rows.find((e) => e.definitionId === 'shell.execute')?.result).content,
    ).includes(a),
  );
  await exit();
  await enter(b);
  assert.equal(git(b, 'status', '--short'), ' M b.txt');
  const commitB =
    'pwd && git branch --show-current && git add -- b.txt && git commit -m "Update beta"';
  await shell(commitB, b);
  assert.equal(git(b, 'show', 'HEAD:b.txt'), 'b-ready');
  await exit();
  await shell('pwd && git merge --ff-only codex/alpha', source);
  assert.equal(git(source, 'show', 'HEAD:a.txt'), 'a-ready');
  await shell('git merge --no-ff codex/beta -m "Merge beta" && git status --short', source);
  assert.equal(git(source, 'show', 'HEAD:b.txt'), 'b-ready');
  assert.equal(git(source, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3);
  await remove(a);
  await remove(b);
  await shell('git branch -d codex/alpha codex/beta && git status --short', source);
  assert.equal(git(source, 'branch', '--list', 'codex/*'), '');
  assert.equal(git(source, 'worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, 1);
  const last = await turn(
    'Still on main after merges, edit a.txt from a-ready to a-final with edit_file. Then read a.txt using read_file. Do not commit.',
  );
  assert.equal(last.cwd, source);
  assert.equal(readFileSync(join(source, 'a.txt'), 'utf8'), 'a-final\n');
  assert.equal(git(source, 'status', '--short'), ' M a.txt\n M user.txt\n?? local.txt');
  log('history', git(source, 'log', '--oneline', '--graph'));
}
