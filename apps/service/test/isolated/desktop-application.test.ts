import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import {
  desktopCapability,
  desktopLaunch,
  desktopTarget,
  parseDesktopCommand,
} from '../../../../packages/agent/src/jobs/desktop-application';
import { nativeTest } from './shell-configuration.fixture';

const status = '"$KITE_AGENT_DESKTOP" status --app Calculator';
const click = '"$KITE_AGENT_DESKTOP" click --app Calculator --name \'乘\'';
test('only fixed desktop invocations with one exact target qualify', () => {
  expect(parseDesktopCommand(click)).toStrictEqual({
    action: 'click',
    app: 'Calculator',
    name: '乘',
    windowId: undefined,
    text: undefined,
    file: undefined,
  });
  for (const cmd of [
    `${status}; echo bad`,
    `${status}\n`,
    `${status} --headed`,
    `${status} | cat`,
    status.replace('Calculator', '../App'),
    status.replace('status', 'eval'),
    click.replace("'乘'", "'乘' --debug"),
    click.replace("--name '乘'", '@s123:e3'),
    'echo "$KITE_AGENT_DESKTOP" status --app Calculator',
  ])
    expect(parseDesktopCommand(cmd)).toBeUndefined();
});
nativeTest(
  'a desktop grant never matches another app, a false GUI label or an unverified binary',
  () => {
    const target = desktopTarget(status, 'Calculator', '/not-an-executable')!;
    const capture =
      "computer_execute capture --app 'Calculator' --window-id w-4 --state 0123456789ab";
    const visual = desktopTarget(capture, 'Calculator', target.cli)!;
    expect(visual.digest).not.toBe(target.digest);
    expect(
      desktopTarget(
        capture.replace('capture', 'point') + ' --pixels 10,110',
        'Calculator',
        target.cli,
      )?.digest,
    ).toBe(visual.digest);
    expect(desktopCapability(capture, 'Calculator', target.cli).guiTarget).toEqual(
      desktopCapability(status, 'Calculator', target.cli).guiTarget,
    );
    expect(target.digest).toBe(desktopTarget(click, 'Calculator', target.cli)!.digest);
    for (const action of [
      'snapshot --app Calculator --window-id w-4',
      "set-value --app Calculator --window-id w-4 --name '输入' --text '一\n二'",
      "open --app Calculator --file '目录/文档.txt'",
      "save --app Calculator --window-id w-4 --file '目录/文档.txt'",
    ]) {
      const command = `"$KITE_AGENT_DESKTOP" ${action}`;
      expect(desktopTarget(command, 'Calculator', target.cli)?.digest).toBe(target.digest);
      expect(desktopTarget(command, 'Clock', target.cli)).toBeUndefined();
    }
    expect(desktopTarget(status, 'Clock', target.cli)).toBeUndefined();
    expect(desktopCapability('echo hi', 'Calculator', target.cli)).toEqual({});
    expect(() => desktopLaunch(status, target.cli, target.digest, tmpdir())).toThrow();
    expect(() =>
      desktopLaunch(status.replace('Calculator', 'Clock'), target.cli, target.digest, tmpdir()),
    ).toThrow('desktop_application_changed');
  },
);

test('desktop field values are data and document actions require scoped targets', () => {
  const cli = '"$KITE_AGENT_DESKTOP"';
  const edit = `${cli} set-value --app Editor --window-id w-98 --name '正文' --text '中文\\n$(id)'`;
  expect(parseDesktopCommand(edit)).toMatchObject({
    windowId: 'w-98',
    text: '中文\n$(id)',
    name: '正文',
  });
  expect(parseDesktopCommand(edit.replace('\\n', '\n'))).toEqual(parseDesktopCommand(edit));
  expect(parseDesktopCommand(edit + '\nid')).toBeUndefined();
  expect(parseDesktopCommand(`${edit} --file '订单/清单.txt'`)?.file).toBe('订单/清单.txt');
  expect(parseDesktopCommand(`${edit} --file '../清单.txt'`)).toBeUndefined();
  const open = `${cli} open --app Editor --file '目录/新文件.txt'`;
  expect(parseDesktopCommand(open)?.file).toBe('目录/新文件.txt');
  const save = open.replace(' open ', ' save ').replace(' --file', ' --window-id w-98 --file');
  expect(parseDesktopCommand(save)?.windowId).toBe('w-98');
  for (const invalid of [
    edit.replace(' --window-id w-98', ''),
    edit + '; id',
    edit.replace('w-98', '-1'),
    save.replace(' --window-id w-98', ''),
    open.replace('open', 'launch'),
    open.replace('.txt', '.sh'),
    ...['..', '/etc', '.git', 'a//b', 'a/..', 'a/.env'].map((dir) => open.replace('目录', dir)),
  ]) {
    expect(parseDesktopCommand(invalid)).toBeUndefined();
  }
});

test('background document input is a single app-scoped invocation, never a close selector', () => {
  const open = '"$KITE_AGENT_DESKTOP" open --app Editor';
  const body = " --text '中文\\n第二行'";
  const file = " --file '目录/协作结果.txt'";
  expect(parseDesktopCommand(open + " --text '金额\t数量\\t总计'" + file)?.text).toBe(
    '金额\t数量\t总计',
  );
  expect(parseDesktopCommand(open + " --text '金额\u0000'" + file)).toBeUndefined();
  expect(parseDesktopCommand(open + body + file)).toMatchObject({
    app: 'Editor',
    action: 'open',
    text: '中文\n第二行',
    file: '目录/协作结果.txt',
  });
  for (const cmd of [
    open + body,
    open + ' --window-id w-1' + body + file,
    open + body + file + ' --close',
    open + body + file + '; echo bad',
    open + body + " --file '../未授权.txt'",
    open.replace('open', 'save') + ' --window-id w-1' + body + file,
  ])
    expect(parseDesktopCommand(cmd)).toBeUndefined();
});

test('observed interface state is bound to a specific window without changing app identity', () => {
  const scoped = click.replace('--name', '--window-id w-101 --name');
  const state = '40ea56f102ce';
  const command = scoped + ' --state ' + state;
  expect(parseDesktopCommand(command)).toMatchObject({ windowId: 'w-101', state });
  for (const invalid of [
    click + ' --state ' + state,
    command + ' --state ' + state,
    scoped + ' --state abc',
    status + ' --state ' + state,
  ]) {
    expect(parseDesktopCommand(invalid)).toBeUndefined();
  }
  if (process.platform === 'darwin') {
    const cli = '/not-an-executable';
    expect(desktopTarget(command, 'Calculator', cli)?.digest).toBe(
      desktopTarget(status, 'Calculator', cli)?.digest,
    );
  }
});
