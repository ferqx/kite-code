import { expect, test } from 'bun:test';
import { verifyWindowsProduct } from '../../../scripts/release/verify-windows-product';

test('desktop probes reject servers, older clients and mismatched desktop versions', () => {
  verifyWindowsProduct('win10', 1, 19045);
  verifyWindowsProduct('win11', 1, 22000);
  verifyWindowsProduct('server', 3, 26100);
  for (const [name, product, build] of [
    ['win10', 1, 19044],
    ['win10', 1, 22000],
    ['win10', 3, 19045],
    ['win11', 3, 26100],
    ['server', 1, 26100],
    ['win11', 1, 19045],
    ['win11', 1, NaN],
    ['win10', '1', 19045],
    ['unknown', 1, 19045],
  ] as const)
    expect(() => verifyWindowsProduct(name, product, build)).toThrow();
});
