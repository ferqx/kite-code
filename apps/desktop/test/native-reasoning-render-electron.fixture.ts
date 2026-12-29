import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _electron, type Locator } from 'playwright';
import { loopbackModelEnvironment } from '../../../tests/fixtures/loopback-model-environment';
import type { NativeState } from '../src/native-bridge';
import { selectNativeFixtureModel } from './native-model-selection.fixture';
import { nativeRootPage } from './native-root-page.fixture';

const [outdir, root, executablePath, control, modelId] = process.argv.slice(2) as string[];
const app = await _electron.launch({
  executablePath,
  args: [outdir!, `--user-data-dir=${join(root!, 'electron-data')}`],
  cwd: outdir,
  env: {
    HOME: root!,
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    ...loopbackModelEnvironment(new URL(control!)),
  },
  timeout: 15000,
});
let phase = 'launch';
const diagnostics: string[] = [];
try {
  const page = await nativeRootPage(app, 15000);
  await page.bringToFront();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => diagnostics.push(error.message));
  const state = () =>
    page.evaluate(
      async () =>
        (await window.kiteNative!.request({ method: 'state', generation: 1 })) as NativeState,
    );
  async function until<T>(read: () => Promise<T>, check: (value: T) => boolean, label: string) {
    const deadline = Date.now() + 20000;
    for (;;) {
      const value = await read();
      if (check(value)) return value;
      assert.ok(Date.now() < deadline, label);
      await page.waitForTimeout(20);
    }
  }
  const waitForDisclosure = (locator: Locator) =>
    locator.evaluate(async (element) => {
      // Scroll-linked edge fades do not finish while stationary.
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .filter(
            (animation) =>
              animation.timeline === element.ownerDocument.timeline &&
              Number.isFinite(animation.effect?.getComputedTiming().endTime) &&
              animation.playState !== 'finished' &&
              animation.playState !== 'idle',
          )
          .map((animation) => animation.finished.catch(() => {})),
      );
    });
  const select = async (title: string, id: string) => {
    await page.getByRole('button', { name: title, exact: true }).click();
    await until(
      state,
      (value) => value.selection?.session.id === id && !value.selection.viewLoading,
      `selected ${id}`,
    );
  };
  await select('Reasoning Stream', 'parent');
  await app.evaluate(({ app, BaseWindow }) => {
    const windows = BaseWindow.getAllWindows();
    if (windows.length !== 1) throw Error('reasoning_window_identity_changed');
    windows[0]!.show();
    windows[0]!.focus();
    app.focus({ steal: true });
  });
  await page.bringToFront();
  await until(
    () => page.evaluate(() => document.hasFocus()),
    Boolean,
    'ordinary reasoning window focused',
  );
  assert.equal(await page.getByRole('button', { name: '会话工具', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: '保留草稿', exact: true }).count(), 0);
  for (const kind of ['permission.trust', 'permission.mode'] as const) {
    await page.evaluate(async (kind) => {
      for (let attempt = 0; attempt < 6; attempt++) {
        const fresh = (await window.kiteNative!.request({
          method: 'permission.refresh',
          generation: 1,
        })) as NativeState;
        const observationId = fresh.selection!.permissions!.observationId;
        try {
          await window.kiteNative!.request(
            kind === 'permission.trust'
              ? { method: kind, generation: 1, observationId, trusted: true }
              : { method: kind, generation: 1, observationId, mode: 'full', makeDefault: false },
          );
          return;
        } catch (cause) {
          if (
            attempt === 5 ||
            !(cause instanceof Error) ||
            cause.message !== 'permission_observation_changed'
          )
            throw cause;
        }
      }
    }, kind);
  }
  await app.evaluate(() => {
    const global = globalThis as typeof globalThis & {
      reasoningMessages: import('@kite-ai/client').Message[];
      toolFactGate: { hold: boolean; blocked: number; releases: (() => void)[] };
    };
    global.reasoningMessages = [];
    global.toolFactGate = { hold: true, blocked: 0, releases: [] };
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        const response = await original(...args);
        const path = new URL(args[0] instanceof Request ? args[0].url : String(args[0])).pathname;
        if (response.ok && /\/executions\/[^/]+$/.test(path)) {
          const execution = (await response.clone().json()) as { kind?: string; status?: string };
          if (
            execution.kind === 'tool' &&
            !['planned', 'dispatching', 'running'].includes(execution.status ?? '') &&
            global.toolFactGate.hold
          ) {
            global.toolFactGate.blocked++;
            await new Promise<void>((resolve) => global.toolFactGate.releases.push(resolve));
          }
        }
        if (
          response.ok &&
          /\/(?:messages|message-changes)$/.test(
            new URL(args[0] instanceof Request ? args[0].url : String(args[0])).pathname,
          )
        ) {
          const result = (await response.clone().json()) as
            | import('@kite-ai/client').Message[]
            | { messages: import('@kite-ai/client').Message[] };
          for (const message of Array.isArray(result) ? result : result.messages) {
            const index = global.reasoningMessages.findIndex((old) => old.id === message.id);
            if (index < 0) global.reasoningMessages.push(message);
            else global.reasoningMessages[index] = message;
          }
        }
        return response;
      },
      { preconnect: original.preconnect },
    );
  });
  const installProbe = () => {
    type Sample = {
      phase: string;
      assistants: number;
      thinking: boolean;
      final: number;
      timer: string;
      at: number;
    };
    type Closed = { at: number; height: number; text: string };
    type ProtectedDetails = {
      reasoning: HTMLElement;
      reasoningStep: HTMLElement;
      tool: HTMLElement;
      toolBody: HTMLElement;
      reasoningText: string;
      scrollTop: number;
      toolText: string;
      focus: Element | null;
      selection: string;
    };
    const global = globalThis as typeof globalThis & {
      reasoningRenderProbe: {
        violations: string[];
        mutations: number;
        frames: number;
        phase: string;
        expectedToolTitle?: string;
        samples: Sample[];
        closedFrames: Closed[];
        protectedFrames: number;
        protectedMutations: number;
        protect: (reasoning: HTMLElement, tool: HTMLElement, toolBody: HTMLElement) => void;
        unprotect: () => void;
        stop: () => void;
      };
    };
    global.reasoningRenderProbe = {
      violations: [],
      mutations: 0,
      frames: 0,
      phase: 'finished',
      samples: [],
      closedFrames: [],
      protectedFrames: 0,
      protectedMutations: 0,
      protect: () => {},
      unprotect: () => {},
      stop: () => {},
    };
    const probe = global.reasoningRenderProbe;
    let last = '';
    let firstThought: Element | null = null;
    let thoughtOffset: number | undefined;
    let originalTimer: HTMLElement | undefined;
    let runningTurn: Element | null | undefined;
    let summaryOffset: number | undefined;
    let staticSummaryPromoted = false;
    let lastElapsed = 0;
    let details: ProtectedDetails | undefined;
    probe.protect = (reasoning, tool, toolBody) => {
      const reasoningStep = reasoning.closest<HTMLElement>('.conversation-reasoning')!;
      const range = document.createRange();
      range.selectNodeContents(reasoning);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      details = {
        reasoning,
        reasoningStep,
        tool,
        toolBody,
        reasoningText: reasoning.textContent,
        scrollTop: reasoning.scrollTop,
        toolText: tool.textContent,
        focus: document.activeElement,
        selection: selection.toString(),
      };
    };
    probe.unprotect = () => {
      details = undefined;
      getSelection()?.removeAllRanges();
    };
    const sample = (kind: string) => {
      const conversation = document.querySelector('.conversation');
      if (!conversation) return;
      if (
        probe.phase === 'reasoning-open' &&
        conversation.querySelector('[data-reasoning-read-state="loading"]')
      )
        probe.violations.push(`${kind}:inline_read_flash`);
      if (kind === 'frame' && probe.phase === 'stage-prose') {
        const thought = conversation.querySelector('.conversation-reasoning > button');
        const offset =
          thought && thought.getBoundingClientRect().top - conversation.getBoundingClientRect().top;
        firstThought ??= thought;
        thoughtOffset ??= offset ?? undefined;
        if (!thought || thought !== firstThought || offset !== thoughtOffset)
          probe.violations.push(`${kind}:stage-prose:thought_moved:${offset}:${thoughtOffset}`);
      }
      const text = conversation.textContent ?? '';
      const visible = (conversation as HTMLElement).innerText;
      if (/ACTUAL_READ_ONLY_TOOL_RESULT|"baseline"|"executionId"/.test(text))
        probe.violations.push(`${kind}:${probe.phase}:raw_tool_json`);
      const reasoningOpen = [
        'reasoning-open',
        'tool-reasoning-open',
        'settled-reasoning-open',
      ].includes(probe.phase);
      if (text.includes('PRIVATE_REASONING_SENTINEL') && !reasoningOpen)
        probe.violations.push(`${kind}:${probe.phase}:reasoning_disclosed_without_user`);
      if (details) {
        if (kind === 'frame') probe.protectedFrames++;
        else probe.protectedMutations++;
        if (
          !details.reasoning.isConnected ||
          details.reasoning.scrollTop !== details.scrollTop ||
          details.reasoning.textContent !== details.reasoningText ||
          details.reasoningStep.querySelector(':scope > button')?.getAttribute('aria-expanded') !==
            'true' ||
          !details.reasoning.getClientRects().length ||
          details.reasoningStep.textContent.includes('暂时无法读取思考内容')
        )
          probe.violations.push(`${kind}:${probe.phase}:open_reasoning_changed`);
        if (
          !details.toolBody.isConnected ||
          details.tool.textContent !== details.toolText ||
          details.tool
            .querySelector('button.tool-activity-summary')
            ?.getAttribute('aria-expanded') !== 'true' ||
          !details.toolBody.getClientRects().length
        )
          probe.violations.push(`${kind}:${probe.phase}:completed_tool_changed`);
        if (
          document.activeElement !== details.focus ||
          getSelection()?.toString() !== details.selection
        )
          probe.violations.push(`${kind}:${probe.phase}:protected_reading_position_changed`);
      }
      if (
        !reasoningOpen &&
        !['manual-open', 'manual-close', 'tools-complete-open', 'history'].includes(probe.phase)
      ) {
        if (conversation.querySelector('.conversation-trace-trigger[aria-expanded="true"]'))
          probe.violations.push(`${kind}:${probe.phase}:tool_opened_without_user`);
        if (conversation.querySelector('.conversation-trace-steps'))
          probe.violations.push(`${kind}:${probe.phase}:tool_items_mounted_without_user`);
      }
      for (const body of conversation.querySelectorAll('.conversation-reasoning-body')) {
        const owner = body.closest('.conversation-reasoning');
        const disclosure = owner?.querySelector(':scope > button');
        if (
          !disclosure ||
          (disclosure.getAttribute('aria-expanded') === 'true' &&
            disclosure.getAttribute('aria-controls') !== body.id)
        )
          probe.violations.push(`${kind}:${probe.phase}:reasoning_outside_own_disclosure`);
      }
      const assistants = conversation.querySelectorAll('.message.assistant').length;
      const final = conversation.querySelectorAll('.agent-turn-final').length;
      const timers = conversation.querySelectorAll<HTMLElement>('.agent-turn-running');
      const timer = timers[0];
      const timerText = timer?.innerText.replace(/\s+/g, ' ').trim() ?? '';
      if (timers.length > 1) probe.violations.push(`${kind}:${probe.phase}:duplicate_timer`);
      if (timer) {
        const turn = timer.closest('.agent-turn');
        const summary = timer.closest('.agent-turn-summary');
        if (!originalTimer) {
          originalTimer = timer;
          runningTurn = turn;
          if (turn && summary)
            summaryOffset = summary.getBoundingClientRect().top - turn.getBoundingClientRect().top;
        }
        if (timer !== originalTimer) {
          // The first process content turns the static summary into its disclosure button.
          if (
            !staticSummaryPromoted &&
            !originalTimer.isConnected &&
            originalTimer.parentElement?.matches('.agent-turn-summary-static') &&
            summary instanceof HTMLButtonElement &&
            turn === runningTurn
          ) {
            staticSummaryPromoted = true;
            originalTimer = timer;
          } else probe.violations.push(`${kind}:${probe.phase}:replaced_timer`);
        }
        // Follow the first child through the trace segment and its optional summary row.
        let first = turn?.firstElementChild;
        if (first?.matches('.conversation-trace-turn, .agent-turn-process'))
          first = first.firstElementChild;
        if (first?.matches('.agent-turn-summary-row')) first = first.firstElementChild;
        if (!turn || turn !== runningTurn || !summary || summary !== first)
          probe.violations.push(`${kind}:${probe.phase}:timer_left_original_turn_start`);
        if (
          kind === 'frame' &&
          turn &&
          summary &&
          summaryOffset !== undefined &&
          Math.abs(
            summary.getBoundingClientRect().top - turn.getBoundingClientRect().top - summaryOffset,
          ) > 1
        )
          probe.violations.push(`${kind}:${probe.phase}:timer_position_shifted`);
        if (timer.parentElement?.firstElementChild !== timer)
          probe.violations.push(`${kind}:${probe.phase}:timer_moved_from_turn_start`);
        const duration = /^进行中 (?:(\d+) 天 )?(?:(\d+) 小时 )?(?:(\d+) 分 )?(\d+) 秒$/.exec(
          timerText,
        );
        if (!duration) probe.violations.push(`${kind}:${probe.phase}:invalid_timer_text`);
        else {
          const [, days, hours, minutes, seconds] = duration;
          const elapsed =
            Number(days ?? 0) * 86400 +
            Number(hours ?? 0) * 3600 +
            Number(minutes ?? 0) * 60 +
            Number(seconds);
          if (elapsed < 1) probe.violations.push(`${kind}:${probe.phase}:timer_below_one_second`);
          if (elapsed < lastElapsed)
            probe.violations.push(`${kind}:${probe.phase}:timer_moved_backwards`);
          lastElapsed = elapsed;
        }
      } else if (
        originalTimer &&
        [
          'before-output',
          'first-reasoning',
          'reasoning-open',
          'stage-prose',
          'tool',
          'tools-complete',
          'tools-complete-open',
          'tool-reasoning-open',
          'second-reasoning',
          'body',
        ].includes(probe.phase)
      ) {
        probe.violations.push(`${kind}:${probe.phase}:timer_disappeared`);
      }
      if (
        timer &&
        ['settled', 'manual-open', 'manual-close', 'settled-reasoning-open', 'history'].includes(
          probe.phase,
        )
      )
        probe.violations.push(`${kind}:${probe.phase}:timer_after_settlement`);
      if (probe.phase === 'first-reasoning' && assistants)
        probe.violations.push(`${kind}:first-reasoning:assistant_before_body`);
      if (
        [
          'first-reasoning',
          'stage-prose',
          'tool',
          'tools-complete',
          'tools-complete-open',
          'tool-reasoning-open',
          'second-reasoning',
          'body',
        ].includes(probe.phase) &&
        final
      )
        probe.violations.push(`${kind}:${probe.phase}:premature_final`);
      if (probe.phase === 'settled' && visible.includes('思考中'))
        probe.violations.push(`${kind}:settled:thinking_after_final`);
      if (kind === 'frame' && probe.phase === 'first-reasoning') {
        const reveal = conversation.querySelector(
          '.conversation-trace-turn > .agent-turn-content > .collapsible-motion-reveal',
        );
        const inner = reveal?.firstElementChild;
        if (
          reveal &&
          inner &&
          (reveal.getAnimations().length > 0 ||
            reveal.getBoundingClientRect().height < inner.scrollHeight - 1)
        )
          probe.violations.push(`${kind}:${probe.phase}:turn_process_opening_motion`);
      }
      const segments = [
        ...conversation.querySelectorAll(
          '.conversation-trace-trigger:not(.conversation-trace-steps *)',
        ),
      ].map((button) => {
        const label = button.textContent;
        if (
          /^(进行中|等待工具执行|正在等待|等待处理|正在停止|需要恢复|执行状态待确认)/.test(label) ||
          (button.querySelector('[data-reasoning]') &&
            label !== '已思考' &&
            !button.querySelector('[data-status="running"]'))
        )
          probe.violations.push(`${kind}:${probe.phase}:trace_borrowed_turn_activity`);
        return {
          text: label,
          running: !!button.querySelector('[data-status="running"]'),
        };
      });
      if (
        ['tools-complete', 'tools-complete-open'].includes(probe.phase) &&
        (segments.length !== 2 ||
          !segments[1] ||
          segments[1].text !== probe.expectedToolTitle ||
          segments[1].running)
      )
        probe.violations.push(`${kind}:${probe.phase}:unfinished_trace_lost_latest_tool`);
      if (
        probe.phase === 'body' &&
        visible.includes('PUBLIC_LIVE_PREFIX') &&
        (segments.length !== 2 ||
          !segments[1] ||
          segments[1].text !== probe.expectedToolTitle ||
          segments[1].running)
      )
        probe.violations.push(`${kind}:${probe.phase}:finished_trace_missing_tool_summary`);
      if (visible.includes('PUBLIC_STAGE_PROSE') && segments.length > 1) {
        if (segments[0]?.running || /正在|待确认/.test(segments[0]?.text ?? ''))
          probe.violations.push(`${kind}:${probe.phase}:settled_segment_borrowed_turn_activity`);
      }
      const value = {
        phase: probe.phase,
        assistants,
        thinking: !!conversation.querySelector('[data-reasoning][data-status="running"]'),
        final,
        segments,
        timer: timerText,
        at: performance.now(),
      };
      const signature = JSON.stringify([
        value.phase,
        assistants,
        value.thinking,
        final,
        segments,
        timerText,
      ]);
      if (signature !== last) {
        probe.samples.push(value);
        last = signature;
      }
      for (const collapsed of conversation.querySelectorAll(
        '.conversation-trace:has(> .conversation-trace-trigger[aria-expanded="false"])',
      )) {
        const viewport = conversation.getBoundingClientRect();
        const clipping = collapsed
          .querySelector('.collapsible-motion-content')
          ?.getBoundingClientRect();
        const step = collapsed.querySelector('.conversation-trace-steps > .tool-activity');
        const rect = step?.getBoundingClientRect();
        if (
          rect &&
          clipping &&
          Math.min(rect.bottom, clipping.bottom, viewport.bottom) >
            Math.max(rect.top, clipping.top, viewport.top) + 1
        )
          probe.closedFrames.push({
            at: performance.now(),
            height: clipping.height,
            text: step!.textContent!.slice(0, 100),
          });
      }
    };
    const observer = new MutationObserver(() => {
      probe.mutations++;
      sample('mutation');
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-expanded', 'data-state', 'hidden'],
    });
    let frame = 0;
    const tick = () => {
      probe.frames++;
      sample('frame');
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    probe.stop = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  };
  await page.addInitScript(installProbe);
  await page.evaluate(installProbe);
  const setPhase = async (value: string, expectedToolTitle?: string) => {
    phase = value;
    console.log('native_reasoning_phase', value);
    await page.evaluate(
      (next) => {
        Object.assign(
          (globalThis as unknown as { reasoningRenderProbe: object }).reasoningRenderProbe,
          next,
        );
      },
      { phase: value, expectedToolTitle },
    );
  };
  const openWithMotion = async (button: Locator) => {
    await button.evaluate((element) => {
      const id = element.getAttribute('aria-controls');
      const observe = (event: TransitionEvent) => {
        if (
          event.propertyName !== 'grid-template-rows' ||
          !(event.target instanceof HTMLElement) ||
          event.target.parentElement?.id !== id
        )
          return;
        element.setAttribute('data-observed-open', 'true');
        document.removeEventListener('transitionrun', observe);
      };
      document.addEventListener('transitionrun', observe);
    });
    await button.click();
    await until(
      () => button.getAttribute('data-observed-open'),
      (value) => value === 'true',
      'manual disclosure starts its own height transition',
    );
  };
  const content = () => page.locator('.conversation').innerText();
  const messages = () =>
    app.evaluate(
      () =>
        (globalThis as unknown as { reasoningMessages: import('@kite-ai/client').Message[] })
          .reasoningMessages,
    );
  const step = (stage: string) =>
    fetch(`${control}/step?stage=${stage}`).then((response) => {
      assert.equal(response.status, 200);
      return response.json();
    });
  const counts = () =>
    fetch(`${control}/count`).then((response) => response.json()) as Promise<{
      calls: number;
      active: boolean;
      toolObserved: boolean;
    }>;
  const probe = () =>
    page.evaluate(() => {
      const value = (
        globalThis as unknown as {
          reasoningRenderProbe: {
            violations: string[];
            mutations: number;
            frames: number;
            samples: unknown[];
            closedFrames: unknown[];
            protectedFrames: number;
            protectedMutations: number;
          };
        }
      ).reasoningRenderProbe;
      return {
        violations: value.violations.slice(0, 20),
        mutations: value.mutations,
        frames: value.frames,
        samples: value.samples,
        closedFrames: value.closedFrames.slice(0, 20),
        protectedFrames: value.protectedFrames,
        protectedMutations: value.protectedMutations,
      };
    });
  const checkBeforeReply = async (label: string, expectedAssistants: number) => {
    assert.equal(
      await page.locator('.conversation .message.assistant').count(),
      expectedAssistants,
      `${label}: only actual prose rendered`,
    );
    assert.equal(
      await page.locator('.conversation .response-status').count(),
      0,
      `${label}: running timer is the only reply status`,
    );
    assert.deepEqual((await probe()).violations, [], `${label}: no transient disclosure`);
  };
  const resetClosedFrames = () =>
    page.evaluate(() => {
      const probe = (globalThis as unknown as { reasoningRenderProbe: { closedFrames: unknown[] } })
        .reasoningRenderProbe;
      probe.closedFrames = [];
    });
  await setPhase('before-output');
  await page
    .getByRole('textbox', { name: '当前会话私有草稿', exact: true })
    .fill('REASONING_RENDER');
  const send = page.getByRole('button', { name: '发送明确的新轮次', exact: true });
  await selectNativeFixtureModel(page, 'fixture', modelId);
  await until(() => send.isEnabled(), Boolean, 'send enabled');
  await send.click();
  const timer = page.locator('.agent-turn-running');
  await timer.waitFor({ state: 'visible' });
  const readTimer = async () => (await timer.innerText()).replace(/\s+/g, ' ').trim();
  const initialTiming = await readTimer();
  assert.match(initialTiming, /^进行中 \d+ 秒$/);
  const advancedTiming = await until(readTimer, (value) => value !== initialTiming, 'elapsed tick');
  assert.match(advancedTiming, /^进行中 \d+ 秒$/);
  assert.ok(Number(advancedTiming.match(/\d+/)![0]) > Number(initialTiming.match(/\d+/)![0]));
  assert.equal(await page.locator('.conversation .message.assistant').count(), 0);
  assert.equal((await messages()).filter((message) => message.role === 'assistant').length, 0);
  await until(
    counts,
    (value) => value.calls === 1 && value.active,
    'first Model waiting for output',
  );
  await setPhase('first-reasoning');
  await step('initial-reasoning');
  await until(
    messages,
    (value) => value.some((message) => message.firstOutput === 'reasoning'),
    'real reasoning first output',
  );
  await until(content, (value) => value.includes('思考中'), 'first reasoning painted');
  assert.equal(
    await page
      .locator('.conversation-trace-turn .agent-turn-summary')
      .getAttribute('aria-expanded'),
    'true',
  );
  await page.waitForTimeout(300);
  assert.ok((await content()).includes('思考中'), 'inline reasoning keeps its own heading');
  await checkBeforeReply('inline-reasoning', 0);
  await setPhase('reasoning-open');
  const thought = page.locator('.conversation-reasoning > button');
  const arrow = thought.locator('.conversation-trace-chevron');
  assert.equal(await arrow.evaluate((element) => getComputedStyle(element).opacity), '0');
  await thought.hover();
  assert.equal(await arrow.evaluate((element) => getComputedStyle(element).opacity), '1');
  await thought.click();
  await until(
    content,
    (value) => value.includes('PRIVATE_REASONING_SENTINEL_INITIAL'),
    'manually opened public reasoning',
  );
  const reasoningBody = page.locator('.conversation-reasoning-body .typeset-chat');
  assert.equal(await page.locator('.conversation .conversation-trace-trigger').count(), 1);
  assert.equal(await thought.innerText(), '思考中');
  assert.equal(await thought.getAttribute('aria-expanded'), 'true');
  assert.equal(
    await thought.getAttribute('aria-controls'),
    await page.locator('.conversation-reasoning-body').getAttribute('id'),
    'reasoning text is owned by the independent accessible thinking step',
  );
  await thought.focus();
  await page.keyboard.press('Enter');
  await until(
    content,
    (value) => !value.includes('PRIVATE_REASONING_SENTINEL_INITIAL'),
    'keyboard closes only reasoning',
  );
  assert.equal(await thought.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('Space');
  await until(
    content,
    (value) => value.includes('PRIVATE_REASONING_SENTINEL_INITIAL'),
    'keyboard reopens only reasoning',
  );
  assert.equal(await reasoningBody.locator('strong').count(), 0);
  assert.ok(
    (await reasoningBody.textContent())?.includes('**PRIVATE_REASONING_SENTINEL_INITIAL**'),
  );
  const paragraph = reasoningBody;
  await waitForDisclosure(page.locator('.conversation-trace'));
  assert.ok(await paragraph.evaluate((node) => node.clientHeight === node.scrollHeight));
  await paragraph.scrollIntoViewIfNeeded();
  const textBounds = await paragraph.evaluate((element) => {
    const range = document.createRange();
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!;
    const start = text.textContent!.indexOf('核对原记录。');
    range.setStart(text, start);
    range.setEnd(text, start + '核对原记录。'.length);
    return range.getBoundingClientRect().toJSON();
  });
  const y = (textBounds.top + textBounds.bottom) / 2;
  await page.mouse.move(textBounds.left + 2, y);
  assert.equal(await arrow.evaluate((element) => getComputedStyle(element).opacity), '1');
  await page.mouse.down();
  // Reach beyond the glyph's advance, including the full-width punctuation.
  await page.mouse.move(textBounds.right + textBounds.height / 2, y, { steps: 8 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => getSelection()?.toString()), '核对原记录。');
  assert.equal(await thought.getAttribute('aria-expanded'), 'true');
  await thought.click();
  await until(
    content,
    (value) => !value.includes('PRIVATE_REASONING_SENTINEL_INITIAL'),
    'public reasoning closed',
  );
  await setPhase('first-reasoning');
  await step('long');
  await until(
    messages,
    (value) => value.some((message) => Number(message.outputBody?.reasoningBytes) > 100000),
    'reasoning Artifact recorded',
  );
  await page.waitForTimeout(300);
  assert.ok((await content()).includes('思考中'), 'artifact reasoning keeps its own heading');
  await checkBeforeReply('artifact-reasoning', 0);
  const reasoningArtifactBytes = Math.max(
    ...(await messages()).map((message) => Number(message.outputBody?.reasoningBytes ?? 0)),
  );
  await setPhase('stage-prose');
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await step('stage-prose');
  await until(
    content,
    (value) => value.includes('PUBLIC_STAGE_PROSE'),
    'legitimate phase prose visible',
  );
  assert.equal(await page.locator('.agent-turn-final').count(), 0);
  // Read each suffix without another provider event to flush the artifact writer.
  await step('stage-code');
  await until(content, (value) => value.includes('windows_setup'), 'partial inline code');
  await step('stage-end');
  await until(content, (value) => value.includes('and retrying.'), 'completed inline code');
  // Isolate one grapheme from the preceding reveal. Observe computed paint
  // on the live native row, including the final return to ordinary text.
  await page.waitForTimeout(150);
  const sampleOne = page.evaluate(async () => {
    const levels: number[] = [];
    const deadline = performance.now() + 3000;
    while (performance.now() < deadline) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const row = document.querySelector('.message.assistant');
      if (!row?.textContent?.endsWith('新')) continue;
      let level = 6;
      for (const [name, highlight] of CSS.highlights) {
        if (!name.startsWith('kite-reveal-')) continue;
        for (const range of highlight) {
          if (
            row.contains(range.startContainer) &&
            range.startContainer.textContent?.slice(range.startOffset, range.endOffset) === '新'
          )
            level = Number(name.at(-1));
        }
      }
      if (levels.at(-1) !== level) levels.push(level);
      if (level === 6) break;
    }
    return levels;
  });
  await step('stage-single');
  const levels = await sampleOne;
  console.log('native_single_glyph', levels);
  const sampleBurst = page.evaluate(async () => {
    const times: number[] = [];
    const opacitySteps = new Set<number>();
    const tailSizes: number[] = [];
    let animatedFrames = 0;
    let prefixReplayed = false;
    const lengths: number[] = [];
    const thought = document.querySelector('.conversation-reasoning > button');
    const until = performance.now() + 5000;
    while (performance.now() < until) {
      const time = await new Promise<number>((resolve) => requestAnimationFrame(resolve));
      const body = document.querySelector('.message.assistant')?.textContent ?? '';
      if (!thought?.isConnected) throw Error('thought_replaced_during_burst');
      let faded = 0;
      for (const [name, highlight] of CSS.highlights) {
        if (!name.startsWith('kite-reveal-')) continue;
        for (const range of highlight) {
          const node = range.startContainer;
          const origin = node.parentElement;
          if (!origin?.closest('.message.assistant')) continue;
          const color = getComputedStyle(origin, `::highlight(${name})`).color;
          const alpha =
            color.match(/\/\s*([\d.]+)\s*\)$/) ??
            color.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/);
          const opacity = alpha ? Number(alpha[1]) : 1;
          opacitySteps.add(opacity);
          if (opacity < 1) faded += range.endOffset - range.startOffset;
          if (
            node.textContent
              ?.slice(range.startOffset, range.endOffset)
              .includes('PUBLIC_STAGE_PROSE')
          )
            prefixReplayed = true;
        }
      }
      if (faded > 0) animatedFrames++;
      tailSizes.push(faded);
      times.push(time);
      lengths.push(body.length);
      if (body.includes('BURST_END')) break;
    }
    const gaps = times
      .slice(1)
      .map((time, i) => time - times[i]!)
      .sort((a, b) => a - b);
    return {
      opacitySteps: [...opacitySteps],
      animatedFrames,
      prefixReplayed,
      peakTail: Math.max(...tailSizes),
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
      frames: times.length,
      updates: new Set(lengths).size,
      milliseconds: times.at(-1)! - times[0]!,
      p95: gaps[Math.floor(gaps.length * 0.95)],
      max: gaps.at(-1),
      regressed: lengths.some((v, i) => i > 0 && v < lengths[i - 1]!),
    };
  });
  await step('stage-burst');
  const burst = await sampleBurst;
  console.log('native_reply_frames', JSON.stringify(burst));
  if (!burst.reduced) {
    assert.ok(levels.length >= 4 && levels[0]! <= 1 && levels.at(-1) === 6);
    assert.ok(levels.every((level, index) => !index || level > levels[index - 1]!));
    assert.ok(burst.animatedFrames > 0 && burst.opacitySteps.length >= 4 && !burst.prefixReplayed);
  }
  assert.ok(burst.updates > 12 && !burst.regressed);
  assert.ok((await content()).includes('BURST_END'));
  await waitForDisclosure(page.locator('.conversation-trace'));
  await setPhase('tool');
  await step('tool');
  await until(
    counts,
    (value) => value.calls === 2 && value.toolObserved,
    'actual files.read reaches next Model',
  );
  await until(
    messages,
    (value) =>
      value.some(
        (message) =>
          message.role === 'tool' && message.content.includes('ACTUAL_READ_ONLY_TOOL_RESULT'),
      ),
    'real Tool receipt published while facts held',
  );
  const heldToolFacts = await until(
    () =>
      app.evaluate(
        () => (globalThis as unknown as { toolFactGate: { blocked: number } }).toolFactGate.blocked,
      ),
    (value) => value > 0,
    'real terminal Execution fact held',
  );
  await page.waitForTimeout(300);
  console.log('tool_fact_hold_probe', JSON.stringify(await probe()));
  assert.deepEqual(
    (await probe()).violations,
    [],
    'fact loading must not publish original Tool JSON',
  );
  await app.evaluate(() => {
    const gate = (
      globalThis as unknown as { toolFactGate: { hold: boolean; releases: (() => void)[] } }
    ).toolFactGate;
    gate.hold = false;
    for (const release of gate.releases.splice(0)) release();
  });
  const traceHeadings = page.locator(
    '.conversation-trace-trigger:not(.conversation-trace-steps *)',
  );
  const toolHeading = traceHeadings.nth(1);
  // The two parallel reads can settle in either order. Check their actual
  // positions below before using that order for the completed summary.
  const [, latestReadTitle] = await until(
    () => traceHeadings.allTextContents(),
    (labels) =>
      labels.length === 2 &&
      (labels[1] === '已读取文件 read-only.txt' || labels[1] === '文件不存在 missing-read.txt'),
    'the unfinished Trace shows the latest settled read while the next Model is held',
  );
  const originalToolHeading = await toolHeading.elementHandle();
  assert.equal(await toolHeading.getAttribute('aria-expanded'), 'false');
  assert.equal(await toolHeading.locator('[data-status="running"]').count(), 0);
  assert.deepEqual(await traceHeadings.allTextContents(), ['已思考', latestReadTitle]);
  await setPhase('tools-complete', latestReadTitle);
  const toolTiming = await readTimer();
  await until(readTimer, (value) => value !== toolTiming, 'Run keeps ticking over the latest read');
  assert.deepEqual(await counts(), { calls: 2, active: true, toolObserved: true });
  await checkBeforeReply('completed-tools', 1);
  assert.deepEqual((await probe()).closedFrames, [], 'closed tools have not painted their details');
  await setPhase('tools-complete-open', latestReadTitle);
  await toolHeading.click();
  const activeToolSteps = page.locator('.conversation-trace-steps > .tool-activity');
  await until(
    () => activeToolSteps.count(),
    (count) => count === 2,
    'read results open in live Run',
  );
  assert.equal(await toolHeading.textContent(), latestReadTitle);
  const [firstRead, lastRead] = await activeToolSteps.allTextContents();
  const missingFirst = firstRead!.includes('missing-read.txt');
  assert.ok(firstRead!.includes(missingFirst ? 'missing-read.txt' : 'read-only.txt'));
  assert.ok(lastRead!.includes(missingFirst ? 'read-only.txt' : 'missing-read.txt'));
  assert.equal(
    latestReadTitle,
    missingFirst ? '已读取文件 read-only.txt' : '文件不存在 missing-read.txt',
  );
  const readSummary = missingFirst
    ? '检查了文件 · 已读取 1 个文件'
    : '已读取 1 个文件 · 检查了文件';
  const liveTrace = page.locator('.conversation-trace').nth(1);
  const missingTool = activeToolSteps.filter({ hasText: 'missing-read.txt' });
  const missingDisclosure = missingTool.locator('button.tool-activity-summary');
  await openWithMotion(missingDisclosure);
  const completedDetail = missingTool.locator('.tool-activity-content').getByText('文件不存在', {
    exact: true,
  });
  await completedDetail.waitFor({ state: 'visible' });
  await setPhase('tool-reasoning-open');
  await step('tool-reasoning');
  const liveReasoningDisclosure = liveTrace.locator('.conversation-reasoning > button').first();
  await liveReasoningDisclosure.click();
  const liveReasoning = liveTrace.locator('.conversation-reasoning-body .typeset-chat');
  await liveReasoning.getByText('PRIVATE_REASONING_SENTINEL_TOOL_MODEL').waitFor();
  await waitForDisclosure(liveTrace);
  await liveReasoningDisclosure.focus();
  const reading = await liveReasoning.evaluate((element) => {
    element.scrollTop = 98;
    return {
      limit: Math.min(320, innerHeight * 0.4),
      height: element.clientHeight,
      full: element.scrollHeight,
      overflow: getComputedStyle(element).overflowY,
      top: element.scrollTop,
    };
  });
  assert.equal(reading.overflow, 'auto');
  assert.ok(reading.height > 0 && reading.height <= Math.ceil(reading.limit));
  assert.ok(reading.full > reading.height && reading.top > 0);
  await page.evaluate(
    ([reasoning, tool, toolBody]) => {
      (
        globalThis as unknown as {
          reasoningRenderProbe: { protect: (...elements: HTMLElement[]) => void };
        }
      ).reasoningRenderProbe.protect(
        reasoning as HTMLElement,
        tool as HTMLElement,
        toolBody as HTMLElement,
      );
    },
    [
      await liveReasoning.elementHandle(),
      await missingTool.elementHandle(),
      await completedDetail.elementHandle(),
    ],
  );
  const priorToolFacts = await app.evaluate(() => {
    const gate = (globalThis as unknown as { toolFactGate: { hold: boolean; blocked: number } })
      .toolFactGate;
    gate.hold = true;
    return gate.blocked;
  });
  await step('pure-tool');
  await until(
    counts,
    (value) => value.calls === 3 && value.toolObserved,
    'pure-tool Model followed by actual second read and third Model',
  );
  await until(
    messages,
    (value) =>
      value.filter((message) => message.role === 'assistant' && message.firstOutput === 'reasoning')
        .length === 3,
    'third reasoning Model recorded',
  );
  await until(
    () =>
      app.evaluate(
        () => (globalThis as unknown as { toolFactGate: { blocked: number } }).toolFactGate.blocked,
      ),
    (value) => value > priorToolFacts,
    'later Tool settled while the original disclosures stay open',
  );
  await app.evaluate(() => {
    const gate = (
      globalThis as unknown as { toolFactGate: { hold: boolean; releases: (() => void)[] } }
    ).toolFactGate;
    gate.hold = false;
    for (const release of gate.releases.splice(0)) release();
  });
  await until(
    () => activeToolSteps.count(),
    (count) => count === 3,
    'later Tool joined the Trace',
  );
  await until(
    () => traceHeadings.allTextContents(),
    (labels) => labels.length === 2 && labels[1] === '核对结果。',
    'the original Trace heading reflects the third Model phase',
  );
  assert.equal(await activeToolSteps.filter({ hasText: 'read-only.txt' }).count(), 2);
  assert.equal(
    await activeToolSteps.last().getByText('read-only.txt', { exact: true }).isVisible(),
    true,
  );
  await page.waitForTimeout(200);
  const changes = await probe();
  assert.ok(changes.protectedFrames > 0 && changes.protectedMutations > 0);
  assert.deepEqual(
    changes.violations,
    [],
    'expanded reasoning, result and selection survive later Tools',
  );
  assert.equal(await liveTrace.locator('.conversation-reasoning-body .typeset-chat').count(), 1);
  await page.evaluate(() =>
    (
      globalThis as unknown as { reasoningRenderProbe: { unprotect: () => void } }
    ).reasoningRenderProbe.unprotect(),
  );
  await liveReasoningDisclosure.click();
  await missingDisclosure.click();
  await toolHeading.click();
  await until(
    () => activeToolSteps.count(),
    (count) => count === 0,
    'user closes the active Trace after the later Tool',
  );
  await resetClosedFrames();
  await setPhase('second-reasoning');
  await until(
    () => toolHeading.textContent(),
    (value) => value === '核对结果。',
    'new reasoning takes over the unfinished tool Trace',
  );
  await checkBeforeReply('second-reasoning', 1);
  assert.deepEqual(
    await traceHeadings.allTextContents(),
    ['已思考', '核对结果。'],
    'only the current trace shows the current Model phase',
  );
  assert.equal(
    await toolHeading.evaluate((element, original) => element === original, originalToolHeading),
    true,
    'the tool heading retains its node across the Model handoff',
  );
  assert.equal(
    await toolHeading.getAttribute('aria-expanded'),
    'false',
    'tool aggregation stays closed after explicit user action',
  );
  assert.equal(await page.locator('.conversation .conversation-trace-steps').count(), 0);
  assert.ok((await content()).includes('PUBLIC_STAGE_PROSE'), 'actual stage prose preserved');
  const secondMessage = (await messages())
    .filter((message) => message.role === 'assistant')
    .at(-1)!;
  await setPhase('body', readSummary);
  await step('body');
  await until(
    content,
    (value) => value.includes('PUBLIC_LIVE_PREFIX'),
    'actual prefix visible before Model finish',
  );
  assert.deepEqual(
    await traceHeadings.allTextContents(),
    ['已思考', readSummary],
    'actual prose ends the Trace and summary distinguishes missing files from reads',
  );
  assert.equal(
    await toolHeading.evaluate((element, original) => element === original, originalToolHeading),
    true,
    'the tool heading retains its node when the Trace ends',
  );
  assert.equal(await page.locator('.agent-turn-final').count(), 0);
  assert.equal(await page.locator('.message-copy[aria-label="复制本轮Agent回复"]').count(), 0);
  const liveParagraph = await page
    .locator('.message.assistant')
    .last()
    .locator('p')
    .first()
    .elementHandle();
  await step('inline-append');
  await until(
    content,
    (value) => value.includes('additional inline text'),
    'inline reply suffix visible',
  );
  assert.ok(
    await liveParagraph!.evaluate(
      (node) => node.isConnected && node.textContent?.includes('additional inline text'),
    ),
  );
  await step('later-reasoning');
  await page.waitForTimeout(400);
  assert.equal(await toolHeading.textContent(), readSummary);
  assert.equal(
    await toolHeading.getAttribute('aria-expanded'),
    'false',
    'later Model output does not open tool aggregation',
  );
  assert.ok(
    (await content()).includes('PUBLIC_LIVE_PREFIX'),
    'later reasoning preserves actual body',
  );
  assert.ok(
    (await messages()).some(
      (message) =>
        message.id === secondMessage.id &&
        message.firstOutput === 'reasoning' &&
        message.content.includes('PUBLIC_LIVE_PREFIX'),
    ),
    'historical first reasoning does not hide actual content',
  );
  assert.deepEqual((await probe()).violations, []);
  await setPhase('finished');
  await step('finish');
  const finished = await until(
    state,
    (value) => value.selection!.runs.some((run) => run.status === 'completed' && !run.isActive),
    'original Run completed',
  );
  await until(
    () => page.locator('.agent-turn-final').count(),
    (value) => value === 1,
    'one final reply',
  );
  await until(content, (value) => value.includes('PUBLIC_FINAL_REPLY'), 'final body visible');
  assert.ok(
    await liveParagraph!.evaluate(
      (node) => node.isConnected && node.textContent?.includes('additional inline text'),
    ),
    'final reply keeps the streaming paragraph',
  );
  assert.equal(await timer.count(), 0);
  await setPhase('settled');
  await page.waitForTimeout(800);
  const warm = await probe();
  console.log('warm_render_probe', JSON.stringify(warm));
  assert.deepEqual(warm.violations, []);
  assert.equal(finished.selection!.runs.length, 1);
  const actualReadTools = finished.selection!.executions.filter(
    (execution) => execution.definitionId === 'files.read' && execution.status === 'succeeded',
  ).length;
  assert.equal(actualReadTools, 3);
  assert.equal((await counts()).calls, 3);
  assert.ok((await counts()).toolObserved);
  assert.deepEqual(warm.closedFrames, [], 'completed collapsed trace must not paint tool details');
  const openElapsed = page.getByRole('button', { name: /^用时 .*收起本轮处理过程$/ });
  assert.equal(await openElapsed.count(), 1, 'the completed Turn retains its live disclosure');
  await openElapsed.click();
  await page.locator('.conversation .conversation-trace').first().waitFor({ state: 'detached' });
  await setPhase('manual-open');
  const elapsed = page.getByRole('button', { name: /^用时 .*展开本轮处理过程$/ });
  assert.equal(await elapsed.count(), 1);
  const finishedTiming = await elapsed.innerText();
  assert.equal(await page.locator('.conversation .conversation-trace').count(), 0);
  await elapsed.click();
  const readTrace = page.locator('.conversation-trace').filter({ hasText: readSummary });
  const trigger = readTrace.locator(':scope > .conversation-trace-trigger');
  await openWithMotion(trigger);
  await until(
    content,
    (value) => value.includes('PUBLIC_STAGE_PROSE') && value.includes('read-only.txt'),
    'user opens original phase prose and actual read record',
  );
  assert.equal(
    await readTrace.locator('.conversation-trace-steps > .tool-activity').count(),
    3,
    'the actual aggregate retains all three original read receipts',
  );
  assert.deepEqual((await probe()).violations, []);
  console.log(
    'native_reasoning_animation_state',
    JSON.stringify(
      await readTrace.locator('.conversation-trace-steps').evaluate((element) =>
        element.getAnimations({ subtree: true }).map((animation) => ({
          playState: animation.playState,
          currentTime: animation.currentTime,
          timing: animation.effect?.getTiming(),
          documentTimeline: animation.timeline === element.ownerDocument.timeline,
          timeline: animation.timeline?.constructor.name,
        })),
      ),
    ),
  );
  await waitForDisclosure(readTrace);
  const stepColumns = await readTrace
    .locator('.conversation-trace-steps [data-trace-line]')
    .evaluateAll((rows) =>
      rows.map((row) => ({
        icon: row.querySelector(':scope > [data-slot="trace-icon"]')!.getBoundingClientRect().left,
        label: row.querySelector(':scope > [data-slot="trace-title"]')!.getBoundingClientRect()
          .left,
      })),
    );
  assert.equal(
    stepColumns.length,
    5,
    'two reasoning steps and three expanded tool rows share the trace layout',
  );
  assert.ok(
    stepColumns.every(
      ({ icon, label }) =>
        Math.abs(icon - stepColumns[0]!.icon) < 0.5 &&
        Math.abs(label - stepColumns[0]!.label) < 0.5,
    ),
    'reasoning and tool columns line up',
  );
  await setPhase('settled-reasoning-open');
  const readThought = readTrace.locator('.conversation-reasoning > button').last();
  assert.equal(await readThought.innerText(), '已思考');
  assert.equal(await readThought.getAttribute('aria-expanded'), 'false');
  await openWithMotion(readThought);
  await until(
    () => readTrace.innerText(),
    (value) => value.includes('PRIVATE_REASONING_SENTINEL_SECOND_MODEL'),
    'the reasoning from the third Model is readable in its own step',
  );
  assert.equal(await trigger.textContent(), readSummary);
  await readThought.click();
  await until(
    () => readTrace.innerText(),
    (value) => !value.includes('PRIVATE_REASONING_SENTINEL_SECOND_MODEL'),
    'closing the reasoning step leaves the tool result in place',
  );
  await resetClosedFrames();
  await setPhase('manual-close');
  await trigger.click();
  await page.waitForTimeout(100);
  const manual = await probe();
  assert.ok(manual.closedFrames.length > 0, 'explicit user close retains the existing animation');
  await page.waitForTimeout(350);
  assert.ok(!(await content()).includes('read-only.txt'), 'explicit trace close finishes');
  assert.ok(
    (await content()).includes('PUBLIC_STAGE_PROSE'),
    'stage prose keeps its original place',
  );
  await page.getByRole('button', { name: /^用时 .*收起本轮处理过程$/ }).click();
  await page.locator('.conversation .conversation-trace').first().waitFor({ state: 'detached' });
  assert.ok((await content()).includes('PUBLIC_STAGE_PROSE'), 'stage prose survives process close');

  await setPhase('history');
  await select('Other Stream', 'other');
  await select('Reasoning Stream', 'parent');
  await until(
    content,
    (value) => value.includes('PUBLIC_FINAL_REPLY'),
    'reopened warm history visible',
  );
  assert.ok(!(await content()).includes('思考中'));
  assert.equal(await timer.count(), 0);
  assert.equal(await elapsed.innerText(), finishedTiming);
  assert.deepEqual((await probe()).violations, []);
  await page.reload();
  await page.getByRole('button', { name: 'Reasoning Stream', exact: true }).click();
  await until(content, (value) => value.includes('PUBLIC_FINAL_REPLY'), 'cold history visible');
  await page.waitForTimeout(400);
  const cold = await probe();
  assert.deepEqual(cold.violations, []);
  assert.equal(await elapsed.count(), 1);
  assert.equal(await timer.count(), 0);
  assert.equal(await elapsed.innerText(), finishedTiming);
  assert.ok(!(await content()).includes('思考中'));
  assert.equal((await counts()).calls, 3);
  const report = {
    warm,
    manual,
    cold,
    reasoningArtifactBytes,
    actualModels: 3,
    actualReadTool: true,
    actualReadTools,
    heldToolFacts,
    diagnosticsAbsent: true,
  };
  console.log(JSON.stringify(report));
  writeFileSync(join(root!, 'render-report.json'), JSON.stringify(report, null, 2));
  await page.evaluate(() =>
    (
      globalThis as unknown as { reasoningRenderProbe: { stop: () => void } }
    ).reasoningRenderProbe.stop(),
  );

  // Start with a short, non-scrolling conversation. Each subsequent reply
  // must stay painted while the selection refresh and final history race.
  phase = 'plain-turns';
  await page.getByRole('button', { name: 'Other Stream', exact: true }).click();
  await page.locator('.session-header').getByText('Other Stream', { exact: true }).waitFor();
  const draft = page.getByRole('textbox', { name: '当前会话私有草稿', exact: true });
  const viewport = page.locator('.conversation-viewport');
  const startPlain = async (call: number) => {
    await draft.fill(`Plain reply ${call}`);
    await selectNativeFixtureModel(page, 'fixture', modelId);
    await until(() => send.isEnabled(), Boolean, 'plain turn enabled');
    await send.click();
    await until(counts, (value) => value.calls === call && value.active, 'plain model ready');
    await step('body');
  };
  await startPlain(4);
  await step('finish');
  await viewport.locator('.message.assistant .message-meta[data-default-visible]').waitFor();
  assert.equal(await viewport.evaluate((node) => node.scrollHeight - node.clientHeight), 0);
  for (const turn of [2, 3, 4]) {
    phase = `plain-turn-${turn}`;
    const tail = `END_OF_TURN_${turn}`;
    await startPlain(turn + 3);
    for (let i = 0; i < 15; i++) {
      await step('plain-chunk');
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      );
    }
    await step('plain-tail');
    await until(content, (value) => value.includes(tail), phase);
    const handoff = await viewport.evaluateHandle(
      async (node, { turn, tail }) => {
        const rows = [...node.querySelectorAll('.message.assistant')];
        const reply = rows.at(-1)!;
        const frames: { visible: boolean; top: number; gap: number; final: boolean }[] = [];
        let frame = 0;
        const sample = () => {
          frames.push({
            visible:
              (turn !== 2 || rows.length === 2) &&
              rows.every((row) => row.isConnected) &&
              reply.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
              !!reply.textContent?.includes(tail) &&
              !document.querySelector('.conversation-loading'),
            top: node.scrollTop,
            gap: node.scrollHeight - node.clientHeight - node.scrollTop,
            final: !!reply.querySelector('.message-meta[data-default-visible]'),
          });
          frame = requestAnimationFrame(sample);
        };
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        sample();
        return {
          stop() {
            cancelAnimationFrame(frame);
            return frames;
          },
        };
      },
      { turn, tail },
    );
    await step('plain-stop');
    await viewport
      .locator('.message.assistant')
      .filter({ hasText: tail })
      .locator('.message-meta[data-default-visible]')
      .waitFor();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const frames = await handoff.evaluate((probe) => probe.stop());
    await handoff.dispose();
    const start = frames[0]!;
    assert.ok(start.top > 0 && !start.final && frames.at(-1)?.final);
    assert.ok(
      frames.every((f) => f.visible && Math.abs(f.top - start.top) <= 1 && Math.abs(f.gap) <= 1),
      JSON.stringify(frames),
    );
    console.log(phase, JSON.stringify(frames));
  }
  assert.deepEqual(diagnostics, []);
} catch (cause) {
  console.error('native_reasoning_render_failed', phase, cause, diagnostics);
  const page = await nativeRootPage(app, 15000).catch(() => undefined);
  if (page) {
    console.error('conversation', await page.locator('.conversation').innerText());
    await page.screenshot({ path: join(root!, 'failure.png') });
  }
  throw cause;
} finally {
  await app
    .evaluate(() => {
      const gate = (
        globalThis as unknown as { toolFactGate?: { hold: boolean; releases: (() => void)[] } }
      ).toolFactGate;
      if (gate) {
        gate.hold = false;
        for (const release of gate.releases.splice(0)) release();
      }
    })
    .catch(() => {});
  const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()));
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  });
  console.log('native_reasoning_phase', 'owned_quit');
  await app.evaluate(({ app }) => app.quit());
  await exited;
  console.log('native_reasoning_phase', 'owned_exited');
}
