import type { Json } from '../extensions';

// Store applications are launched by Application User Model ID. The native
// window APIs instead match the process image, independent of display locale.
const calculator = Object.freeze({
  launch: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
  process: 'CalculatorApp',
});

const names = new Set([
  'calculatorapp',
  'calculatorapp.exe',
  'calculator',
  'windows calculator',
  'calc',
  'calc.exe',
  '计算器',
  '計算機',
  '計算器',
]);

export function windowsCalculator(app: string) {
  return names.has(app.toLowerCase()) ? calculator : undefined;
}

export function calculatorDisplay(tree: Json) {
  const fields = new Map<string, string>();
  const keys = new Map<string, string>();
  function visit(node: Json) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    if (Array.isArray(node.states) && node.states.includes('protected')) return;
    const native = node.native_id;
    if (
      native &&
      typeof native === 'object' &&
      !Array.isArray(native) &&
      native.kind === 'automation_id' &&
      typeof native.value === 'string'
    ) {
      if (
        /^(CalculatorResults|CalculatorExpression|NormalOutput|ExpressionContainer)$/.test(
          native.value,
        )
      )
        fields.set(native.value, String(node.name ?? node.value ?? ''));
      if (typeof node.ref_id === 'string') keys.set(node.ref_id, native.value);
    }
    if (Array.isArray(node.children)) node.children.forEach(visit);
  }
  visit(tree);
  return {
    keys,
    result: fields.get('CalculatorResults') ?? fields.get('NormalOutput') ?? '',
    expression: fields.get('CalculatorExpression') ?? fields.get('ExpressionContainer') ?? '',
  };
}

// A successful UIA Invoke only confirms delivery. Require an observable calculator
// postcondition and never resend an unconfirmed key.
export function verifiedCalculatorKey(
  before: ReturnType<typeof calculatorDisplay>,
  ref: string,
  after: ReturnType<typeof calculatorDisplay>,
) {
  const key = before.keys.get(ref);
  if (!key || !after.result) return false;
  const digit = /^num([0-9])Button$/.exec(key)?.[1];
  const digits = (s: string) => s.replace(/[^0-9]/g, '');
  if (digit)
    return (
      digits(after.result).endsWith(digit) &&
      (after.result !== before.result || after.expression !== before.expression)
    );
  if (key === 'clearButton' || key === 'clearEntryButton')
    return (
      digits(after.result) === '0' && (key === 'clearEntryButton' || !digits(after.expression))
    );
  if (key === 'equalButton')
    return after.expression !== before.expression && after.expression.includes('=');
  const operator = new Map([
    ['multiplyButton', '×'],
    ['divideButton', '÷'],
    ['plusButton', '+'],
    ['minusButton', '−'],
  ]).get(key);
  return (
    !!operator && after.expression !== before.expression && after.expression.includes(operator)
  );
}
