import { expect, test } from 'bun:test';
import { act } from 'react';
import type { NativeBridge, NativeRequest } from '../../src/native-bridge';
import { fixture, NativeDesktop } from './native-new-conversation-dom/fixture';

test('ordinary sessions omit recovery and extension controls even with extension access', async () => {
  const f = fixture(true);
  const port = f.dom.window.kiteNative! as NativeBridge;
  const request = port.request.bind(port);
  const calls: NativeRequest[] = [];
  port.request = async (input) => {
    calls.push(input);
    const value = await request(input);
    if (value && 'selection' in value && value.selection && 'session' in value.selection)
      return {
        ...value,
        selection: { ...value.selection, canReadExtensions: true, canInvokeExtensions: true },
      };
    return value;
  };
  try {
    await act(async () => f.root.render(<NativeDesktop />));
    const checkSession = async (title: string) => {
      await f.until(() => !!f.host.querySelector('.session-header')?.textContent?.includes(title));
      expect(f.host.querySelector('button[aria-label="恢复与扩展"]')).toBeNull();
      expect(f.host.querySelector('#native-session-tools, .session-action-sections')).toBeNull();
      for (const label of ['读取检查点', '准备恢复原操作', '扩展能力', '会话工具'])
        expect(f.host.body.textContent).not.toContain(label);
    };
    await checkSession('Original A');
    await f.click('Other B');
    await checkSession('Other B');
    expect(calls.filter((r) => /^(fileRecovery|recovery|extensions)\./.test(r.method))).toEqual([]);
  } finally {
    await f.close();
  }
});
