import { expect, test } from 'bun:test';
import { desktopSkill } from '../../../src/skills/registry';

test('computer-use publishes one platform guide with a common delivery contract', async () => {
  const versions = new Set<string>();
  for (const platform of ['win32', 'darwin'] as const) {
    const { id, source } = desktopSkill(platform);
    try {
      const { entries } = await source.list();
      expect(id).toBe('computer-use');
      expect(entries).toHaveLength(1);
      const entry = entries[0]!;
      const capability = platform === 'win32' ? 'computer.execute' : 'shell.execute';
      expect(entry.requiredCapabilities).toEqual([capability]);
      const request = { id: entry.id, version: entry.version };
      const { body } = await source.load({ ...request, availableCapabilities: [capability] });
      versions.add(entry.version);
      expect((await source.readDocument({ ...request, maxTextBytes: 16384 })).body).toBe(body);
      expect(body).toContain(`required-capabilities: ${capability}`);
      expect(body.match(/^name: computer-use$/gm)).toHaveLength(1);
      expect(body).toContain('delivery_uncertain');
      expect(body).toContain('STALE_REF');
      expect(body).not.toMatch(/--headed|npx |agent-desktop-ffi|agent-desktop skills/);
      if (platform === 'win32') {
        expect(body).toContain('default-browser');
        expect(body).toContain('computer.launch({url:');
        expect(body).toContain('CalculatorApp');
        expect(body).not.toMatch(/KITE_AGENT_DESKTOP|AT-SPI|--app|computer\.save/);
        expect(body).toContain('computer.drag({imageRef,x,y,toX,toY})');
        expect(body).toContain('visual:true');
      } else {
        expect(body).toContain('computer.save(');
        expect(body).toContain('computer.drag({imageRef,x,y,toX,toY})');
        expect(body).toContain('single-use');
        expect(body).toContain('sent_unverified');
        expect(body).toContain('Never switch to Shell after a denial');
        expect(body).not.toMatch(/AT-SPI|CalculatorApp|PowerShell/);
      }
    } finally {
      await source.dispose();
    }
  }
  expect(versions.size).toBe(2);
});
