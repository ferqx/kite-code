import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Evaluate the actual class without Electron/Office imports. Only bounds() is invoked;
// Renderer initialization and native-view creation remain covered by the real Electron fixture.
const source = readFileSync(new URL('../electron/output-preview.ts', import.meta.url), 'utf8');
const emitted = ts
  .transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  })
  .outputText.replace(/^import[\s\S]*?;\n/gm, '')
  .replace(/^export /gm, '');
const Preview = new Function(`${emitted}\nreturn NativeOutputPreview;`)() as new () => {
  active?: {
    id: string;
    bounds: Rect;
    view?: { setBounds(bounds: Rect): void };
    layout?: { sync(): void };
  };
  bounds(id: string, bounds: Rect): void;
};
type Rect = { x: number; y: number; width: number; height: number };

test('pending preview retains latest bounds for the eventual native view', () => {
  const preview = new Preview();
  const initial = { x: 0, y: 0, width: 400, height: 600 };
  preview.active = { id: 'current', bounds: initial };
  const latest = { x: 700, y: 80, width: 500, height: 640 };
  preview.bounds('current', latest);
  latest.x = -1;
  assert.deepEqual(preview.active.bounds, { x: 700, y: 80, width: 500, height: 640 });
  preview.bounds('old', initial);
  assert.equal(preview.active.bounds.x, 700);
  // Guard the exact initialization site that previously reused input.bounds.
  assert.match(source, /nativeContentBounds\(cssBounds/);
  assert.match(source, /active\.projection \?\? active\.presentation/);
  assert.doesNotMatch(source, /view\.setBounds\(input\.bounds\)/);
  const applied: Rect[] = [];
  preview.active.layout = { sync: () => applied.push(preview.active!.bounds) };
  preview.bounds('current', { ...initial, x: 800 });
  assert.equal(preview.active.bounds.x, 800);
  assert.deepEqual(applied, [preview.active.bounds]);
});

test('native view navigates detached and waits for its installed content and original paint', () => {
  const nativeView = source.slice(source.indexOf('const view = new WebContentsView('));
  const navigation = nativeView.slice(nativeView.indexOf('await view.webContents.loadURL'));
  assert.match(
    navigation,
    /contentReady = true;\s*sync\(\);\s*return \{\s*kind: 'outputs\.preview' as const,\s*status: 'ready' as const,\s*mediaType,/,
  );
  const steps = [
    'await view.webContents.loadURL',
    'addNativeWindowView(input.window, view)',
    'await view.webContents.executeJavaScriptInIsolatedWorld',
    'contentReady = true;',
    "status: 'ready' as const",
  ].map((step) => navigation.indexOf(step));
  assert.ok(steps.every((position) => position >= 0));
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i]! > steps[i - 1]!);
  assert.match(nativeView, /view\.setVisible\(false\);\s*active\.view = view;/);
  assert.match(nativeView, /!contentReady\s*\|\|/);
  assert.match(source, /current\(\);\s*contentReady = true;\s*sync\(\)/);
  assert.match(
    nativeView,
    /await waitForNativeFrame\([\s\S]*?if \(!currentPaint\(\)\) throw Error[^\n]+\s*drawable = true;/,
  );
  assert.equal(source.match(/drawable = true;/g)?.length, 1);
  assert.match(source, /this.active !== active \|\|/);
  assert.match(source, /active\.layout\?\.dispose\(\)/);
});

test('isolated Office frame confirms interaction readiness before applying its original controls', () => {
  const frame = source.slice(source.indexOf('active.frameBoot = async (world) =>'));
  assert.match(
    frame,
    /kiteOfficePreviewReady[\s\S]*?if \(result !== true\) throw Error\('preview_office_not_ready'\);\s*const initialControls/,
  );
  assert.match(frame, /initialControls\.length > 4/);
  assert.match(
    frame,
    /for \(const command of initialControls\) \{\s*current\(\);\s*await world\.evaluate\(officeInteractionControlScript\(command\)\)/,
  );
});
