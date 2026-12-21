import { expect, test } from 'bun:test';
import { configuration, fixture } from './native-provider-model-settings-dom.fixture';

test('saved credential metadata is not rendered as healthy when the local Vault cannot read it', async () => {
  const { providers, models } = configuration();
  const [first, second] = providers.providers[0]!.connections;
  first!.credentialReadiness = 'unavailable';
  second!.credentialReadiness = 'available';
  first!.name = 'Needs repair';
  second!.name = 'Ready locally';
  const f = fixture(async (input) =>
    input.method === 'settings.providers.read'
      ? structuredClone(providers)
      : input.method === 'settings.models.read'
        ? structuredClone(models)
        : null,
  );
  try {
    await f.render();
    const failed = f.element.querySelector('[data-status="credentialUnavailable"]');
    const available = f.element.querySelector('[data-status="credentialAvailable"]');
    expect(failed?.textContent).toContain('凭据不可用');
    expect(available).not.toBeNull();
    expect(available?.closest('button')?.title).toContain('本地凭据可读取（未验证远端）');
    const detail = await f.openModels('Needs repair');
    expect(detail.textContent).toContain('本机无法读取已保存的凭据');
    expect(f.calls.some((input) => input.method === 'settings.providers.discover')).toBe(false);
    expect(f.calls.some((input) => input.method === 'settings.providers.save')).toBe(false);
  } finally {
    await f.close();
  }
});
