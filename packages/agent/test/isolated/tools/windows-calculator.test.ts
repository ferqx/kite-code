import { expect, test } from 'bun:test';
import {
  calculatorDisplay,
  verifiedCalculatorKey,
  windowsCalculator,
} from '../../../src/tools/windows-calculator';

test('Windows Calculator launches by its exact Store identity and observes the process image', () => {
  for (const app of [
    '计算器',
    '計算機',
    '計算器',
    'CalculatorApp',
    'CalculatorApp.exe',
    'CALCULATOR',
    'Windows Calculator',
    'calc.exe',
    'calc',
  ]) {
    expect(windowsCalculator(app)).toEqual({
      launch: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
      process: 'CalculatorApp',
    });
  }
});

test('Calculator aliases cannot rewrite partial matches, arbitrary package IDs or paths', () => {
  for (const app of [
    'MyCalculatorApp',
    'CalculatorApp2',
    'calc.exe --activate',
    'C:\\calc.exe',
    'CalculatorApp\n',
    'Other_8wekyb3d8bbwe!App',
    '计算器助手',
  ]) {
    expect(windowsCalculator(app)).toBeUndefined();
  }
});

test('calculator readback checks the intended key on the display, ignoring unrelated labels', () => {
  const view = (result: string, expression: string, key: string) =>
    calculatorDisplay({
      children: [
        { native_id: { kind: 'automation_id', value: 'CalculatorResults' }, name: result },
        { native_id: { kind: 'automation_id', value: 'CalculatorExpression' }, name: expression },
        { native_id: { kind: 'automation_id', value: key }, ref_id: '@s:e1' },
      ],
    });
  const one = view('1', '', 'num0Button'),
    ten = view('10', '', 'multiplyButton'),
    times = view('10', '10 ×', 'num9Button');
  expect(verifiedCalculatorKey(one, '@s:e1', ten)).toBe(true);
  expect(verifiedCalculatorKey(one, '@s:e1', one)).toBe(false);
  expect(verifiedCalculatorKey(ten, '@s:e1', times)).toBe(true);
  expect(verifiedCalculatorKey(times, '@s:e1', view('8', '10 ×', 'num9Button'))).toBe(false);
  expect(verifiedCalculatorKey(times, '@s:e1', view('9', '10 ×', 'num9Button'))).toBe(true);
});
