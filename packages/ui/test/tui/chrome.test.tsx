import { expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import stringWidth from 'string-width';
import { TuiFooter, TuiHeader, TuiOverlayFrame, truncateDisplayWidth } from '../../src/tui/chrome';
import { TuiText as Text } from '../../src/tui/presentation';

test('pure chrome retains observed facts, original interaction content and complete narrow graphemes', () => {
  const header = render(
    <TuiHeader
      modelName="actual-model"
      effort="high"
      workspacePath="/owned/workspace"
      columns={60}
    />,
  );
  expect(header.lastFrame()).toContain('Kite Code');
  expect(header.lastFrame()).toContain('actual-model high');
  expect(header.lastFrame()).toContain('/owned/workspace');
  header.unmount();
  const unknownWidth = render(
    <TuiHeader columns={0} modelName="actual-model" workspacePath="/owned/workspace" />,
  );
  expect(unknownWidth.lastFrame()).toContain('actual-model');
  expect(unknownWidth.lastFrame()).toContain('/owned/workspace');
  unknownWidth.unmount();
  const footer = render(
    <TuiFooter activity="Cancelling" permissionMode="auto">
      <Text>❯ original draft</Text>
    </TuiFooter>,
  );
  expect(footer.lastFrame()).toContain('Cancelling');
  expect(footer.lastFrame()).toContain('original draft');
  expect(footer.lastFrame()).toContain('[Automatic check]');
  expect(footer.lastFrame()).not.toContain('seconds');
  footer.unmount();
  const overlay = render(
    <TuiOverlayFrame title={<Text>Original approval</Text>}>
      <Text>unknown remains unknown</Text>
    </TuiOverlayFrame>,
  );
  expect(overlay.lastFrame()).toContain('Original approval');
  expect(overlay.lastFrame()).toContain('unknown remains unknown');
  overlay.unmount();
  const narrow = truncateDisplayWidth('中文👩‍💻é/path/终点', 10);
  expect(stringWidth(narrow)).toBeLessThanOrEqual(10);
  expect(narrow).not.toContain('\u200d…');
  expect(truncateDisplayWidth('abc', 0)).toBe('');
  expect(truncateDisplayWidth('abc', 1)).toBe('…');
  expect(truncateDisplayWidth('safe\u001b[2J', 30)).toBe('safe\\u001b[2J');
});

test('footer never treats a last request receipt or cumulative tokens as current occupancy', () => {
  const context = {
    source: 'model_input' as const,
    storeId: 'store',
    sessionId: 'session',
    runId: 'run',
    executionId: 'model',
    modelId: 'actual',
    bodyHash: 'a'.repeat(64),
  };
  const footer = render(
    <TuiFooter
      modelName="actual"
      context={context}
      usage={{ inputTokens: 99999, executionCount: 5 }}
    />,
  );
  try {
    expect(footer.lastFrame()).not.toContain('% context');
    expect(footer.lastFrame()).not.toContain('100.0k');
  } finally {
    footer.unmount();
  }
  for (const reportedInputTokens of [0, 2345]) {
    const measured = render(
      <TuiFooter modelName="actual" context={{ ...context, reportedInputTokens }} />,
    );
    try {
      expect(measured.lastFrame()).toContain(
        `${reportedInputTokens === 0 ? '0' : '2.3k'} last actual input`,
      );
      expect(measured.lastFrame()).not.toContain('context est.');
    } finally {
      measured.unmount();
    }
  }
});
test('footer identifies next-request forecast separately from actual last input and cumulative usage', () => {
  const rendered = render(
    <TuiFooter
      modelName="custom"
      usage={{ inputTokens: 999999, executionCount: 300 }}
      nextContext={{
        storeId: 's',
        sessionId: 's',
        runId: 'r',
        modelId: 'custom',
        modelInputExecutionId: 'm',
        contextSelectionId: 'selection',
        highWaterSeq: '20',
        source: 'reported_baseline',
        measuredInputTokens: 100,
        estimatedInputTokens: 35,
        totalInputTokens: 135,
        contextWindowTokens: 500,
        usableInputTokens: 400,
        utilization: 135 / 400,
      }}
    />,
  );
  try {
    expect(rendered.lastFrame()).toContain('135 next context est. (27% full window)');
    expect(rendered.lastFrame()).not.toContain('999');
  } finally {
    rendered.unmount();
  }
});

test('TUI cache reports exact paired subset and coverage, not cumulative input or unavailable attempts', () => {
  const rendered = render(
    <TuiFooter
      modelName="actual"
      usage={{
        inputTokens: 9000,
        executionCount: 62,
        missingInputCount: 4,
        reportedCache: {
          inputTokens: 1000,
          cachedInputTokens: 966,
          executionCount: 58,
          missingCount: 4,
        },
      }}
    />,
  );
  try {
    expect(rendered.lastFrame()).toContain('97% cache');
    expect(rendered.lastFrame()).not.toContain('58/62');
    expect(rendered.lastFrame()).not.toContain('11% cache');
  } finally {
    rendered.unmount();
  }
});

test('unavailable next forecast is not presented as current occupancy in the terminal', () => {
  const rendered = render(
    <TuiFooter
      modelName="actual"
      nextContext={{
        storeId: 's',
        sessionId: 's',
        runId: 'r',
        modelId: 'actual',
        modelInputExecutionId: 'm',
        contextSelectionId: 'sel',
        highWaterSeq: '2',
        source: 'reported_baseline',
        measuredInputTokens: 177898,
        estimatedInputTokens: 0,
        totalInputTokens: 177898,
        contextWindowTokens: 262144,
        forecastUnavailable: true,
        lastActualInput: { executionId: 'm', inputTokens: 177898 },
      }}
    />,
  );
  try {
    expect(rendered.lastFrame()).toContain('177.9k last actual input (next estimate unavailable)');
    expect(rendered.lastFrame()).not.toContain('full window');
  } finally {
    rendered.unmount();
  }
});
