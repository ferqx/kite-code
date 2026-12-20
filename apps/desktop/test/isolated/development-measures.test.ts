import { expect, test } from 'bun:test';
import { releaseReactMeasures } from '../../src/development-measures';

test('React development measurements are cleared once per name without clearing unrelated tracks', () => {
  const entries: PerformanceEntry[] = [
    measure('component', { track: 'Components ⚛' }),
    measure('component', { track: 'Components ⚛' }),
    measure('scheduler', { trackGroup: 'Scheduler ⚛' }),
    measure('other', { track: 'Timing' }),
    measure('component-like', { track: 'Components' }),
    performance.mark('unrelated-mark'),
  ];
  const removed: (string | undefined)[] = [];
  releaseReactMeasures(entries, {
    clearMeasures: (name) => {
      removed.push(name);
    },
  });
  expect(removed).toEqual(['component', 'scheduler']);
  performance.clearMarks('unrelated-mark');
});
function measure(name: string, devtools: object) {
  const entry = performance.measure(name, { start: 0, detail: { devtools } });
  performance.clearMeasures(name);
  return entry;
}
