import type { JobDefinition, Json, ToolResult } from '../../extensions';

export interface BrowserAnnotation {
  ref: string;
  number: number;
  role: string;
  name?: string;
  box: { x: number; y: number; width: number; height: number };
}
/** Semantic references have no geometry until a separate visual observation. */
export interface BrowserElement {
  ref: string;
  role: string;
  name?: string;
}
export interface BrowserFrame {
  mimeType: 'image/jpeg';
  data: string;
  width: number;
  height: number;
  seq: string;
}
export type BrowserState =
  | 'starting'
  | 'agent'
  | 'pausing'
  | 'human'
  | 'closing'
  | 'closed'
  | 'outcome_unknown'
  | 'unavailable';
export interface BrowserView {
  browserId: string;
  generation: string;
  seq: string;
  state: BrowserState;
  url: string;
  title: string;
  frame: BrowserFrame | null;
  annotations: BrowserAnnotation[];
  selectedAnnotation: BrowserAnnotation | null;
  error?: string;
  /** Present only after a model-requested handoff is confirmed; plain explanatory text. */
  humanRequest?: string;
}
export type BrowserCommand =
  | { action: 'navigate'; url: string; allSites?: true; expectedPage?: BrowserObservationIdentity }
  | { action: 'snapshot' }
  | { action: 'click'; ref: string; seq: string }
  | { action: 'fill'; ref: string; seq: string; value: string }
  | { action: 'scroll'; direction: 'up' | 'down' | 'left' | 'right'; amount: number };
export interface BrowserTarget {
  browserId: string;
  generation: string;
}
export interface BrowserObservationPage {
  url: string;
  title: string;
  navigation?: number;
}
export type BrowserObservationIdentity = Required<
  Pick<BrowserObservationPage, 'url' | 'navigation'>
>;
/** Paired Main provenance only. Never a model page handle or renderer input. */
export interface BrowserSharedPageIdentity {
  readonly pageId: string;
  readonly incarnation: string;
}
export const browserOpenPageProperties: Record<string, Json> = {
  existingPage: {
    type: 'object',
    required: ['pageId', 'incarnation'],
    properties: {
      pageId: { type: 'string', minLength: 1, maxLength: 128 },
      incarnation: { type: 'string', minLength: 1, maxLength: 128 },
    },
    additionalProperties: false,
  },
  newPage: { enum: [true, 'webMCP'] },
};
export type BrowserOpenIntent = {
  key: string;
  url: string;
  existingPage?: BrowserSharedPageIdentity;
  newPage?: true | 'webMCP';
};
export type BrowserWaitCondition =
  | { kind: 'url'; url: string }
  | { kind: 'load'; state: 'domcontentloaded' | 'load' | 'networkidle' }
  | { kind: 'delay'; ms: number }
  | {
      kind: 'element';
      state: 'visible' | 'hidden' | 'attached' | 'detached';
      locator: {
        role?: string;
        name?: string;
        kind?: 'label' | 'text' | 'title' | 'alt' | 'placeholder' | 'data-testid';
        exact?: boolean;
        value?: string;
        index?: number;
      };
    };

export type BrowserControlOperation =
  | {
      action: 'pageImage';
      kind: 'element';
      format: 'png';
      navigation: number;
      ref: string;
      seq: string;
    }
  | {
      action: 'pageImage';
      navigation: number;
      kind: 'viewport' | 'annotated' | 'full';
      format: 'png' | 'jpeg';
      quality?: number;
    }
  | { action: 'upload'; ref: string; seq: string }
  | { action: 'download'; ref: string; seq: string; timeoutMs: number }
  | { action: 'waitForDownload'; downloadId: string; timeoutMs: number }
  | import('./frame-action').FrameOperation
  | {
      action: 'frame';
      target:
        | { name: string; parentToken?: string }
        | { url: string; parentToken?: string }
        | { token: string };
    }
  | { action: 'snapshot' | 'capture' | 'back' | 'forward' | 'reload' | 'dialogs' | 'webMcpList' }
  | {
      action: 'a11y';
      options?: {
        scope?: { role: string; name?: string };
        rules?: string[];
        tags?: string[];
        frameToken?: string;
      };
    }
  | { action: 'windowNew'; navigation: number }
  | {
      action: 'tabKeep';
      navigation: number;
      mode: 'live' | 'throttled' | 'frozen';
      timeoutMs: number;
    }
  | { action: 'webMcpInvoke'; navigation: number; name: string; input: Record<string, string> }
  | {
      action: 'webMcpResult' | 'webMcpCancel';
      navigation: number;
      handle: string;
      timeoutMs: number;
    }
  | { action: 'press'; key: string }
  | { action: 'closeTab'; navigation: number }
  | { action: 'hover' | 'focus' | 'scrollintoview' | 'tap'; ref: string; seq: string }
  | {
      action: 'click' | 'dblclick';
      ref: string;
      seq: string;
      button?: 'left' | 'middle' | 'right';
      modifiers?: string[];
    }
  | {
      action: 'keyboard';
      ref: string;
      seq: string;
      mode: 'type' | 'insert';
      value: string;
      delayMs?: number;
    }
  | { action: 'highlight'; ref: string; seq: string; durationMs: number }
  | { action: 'wheel'; dx: number; dy: number }
  | {
      action: 'scroll';
      ref: string;
      seq: string;
      direction: 'up' | 'down' | 'left' | 'right';
      amount: number;
    }
  | { action: 'type'; ref: string; seq: string; value: string; clear?: boolean; delayMs?: number }
  | {
      action: 'drag';
      ref: string;
      seq: string;
      targetRef: string;
      steps?: number;
      durationMs?: number;
    }
  | { action: 'inspect'; ref: string; seq: string; property: string; attribute?: string }
  | { action: 'locate'; seq: string; attribute: string; value: string }
  | { action: 'waitFor'; condition: BrowserWaitCondition; timeoutMs: number }
  | { action: 'check' | 'uncheck'; ref: string; seq: string }
  | { action: 'setvalue'; ref: string; seq: string; value: string }
  | { action: 'select'; ref: string; seq: string; values: string[]; by?: 'label' | 'value' }
  | { action: 'wait'; text: string; timeoutMs: number }
  | { action: 'dialog'; dialogRef: string; response: 'accept' | 'dismiss'; value?: string }
  | {
      action: 'pointer';
      imageRef: string;
      kind: 'click' | 'drag' | 'move' | 'tap' | 'swipe';
      steps?: number;
      durationMs?: number;
      from: { x: number; y: number };
      to?: { x: number; y: number };
    };
export interface BrowserReleasedPage {
  readonly url: string;
  readonly title: string;
  readonly identity?: BrowserSharedPageIdentity;
  /** Initial navigation is still unknown; no new page or input before a fresh original-page snapshot. */
  readonly observationRequired?: true;
  /** Internal only. A handoff survives an interpreter or Run change on this page. */
  readonly handoffAfter?: string;
  readonly lastUserAction?: string;
}
export interface BrowserReviewSurface {
  dialog?: { dialogRef: string; type: string };
  image?: { imageRef: string; width: number; height: number };
}
/** A trusted Service-scoped controller. It owns no resource before its ordinary Job starts. */
export interface BrowserController {
  /** Passive metadata from the last observation on this exact owned page. */
  reviewSurface?(
    sessionId: string,
    target: BrowserTarget,
    seq: string,
  ): BrowserReviewSurface | undefined;
  /** Synchronous lookup of a reference in the current controlled page only. */
  reviewElement?(
    sessionId: string,
    target: BrowserTarget,
    seq: string,
    ref: string,
  ): BrowserElement | undefined;
  readonly job: JobDefinition;
  /** Trusted host admission barrier. Never exposed as a model Tool or page operation. */
  prepareRun?(sessionId: string, runId: string): Promise<void>;
  /** Confirmed released shared-page metadata only; no current existence or control proof. */
  releasedPages?(sessionId: string): readonly BrowserReleasedPage[];
  holdForUser?(
    sessionId: string,
    pages: readonly { identity: BrowserSharedPageIdentity; reason?: string }[],
  ): Promise<void>;
  /** Clear only the matching original hold after a successful fresh snapshot. */
  completeResumedObservation?(sessionId: string, target: BrowserTarget, afterSeq: string): void;
  continuationSequence?(
    sessionId: string,
    executionId: string,
    afterSeq: string,
    signal?: AbortSignal,
  ): Promise<bigint>;
  /** For an explicit retained-tab selection, refresh only the known released identity. */
  refreshReleasedPage?(
    scope: { storeId: string; sessionId: string },
    identity: BrowserSharedPageIdentity,
    signal: AbortSignal,
    passive?: true,
  ): Promise<BrowserReleasedPage | null>;
  /** Host-only identity of the current, exactly bound page. */
  activePageIdentity?(
    sessionId: string,
    target: BrowserTarget,
  ): BrowserSharedPageIdentity | undefined;
  /** Exact canonical URL, or the last closed page when omitted. Ambiguous identities are refused. */
  releasedPage?(
    sessionId: string,
    url?: string,
    identity?: BrowserSharedPageIdentity,
  ): BrowserReleasedPage | null;
  /** Trusted Main-confirmed missing original only. Removes metadata, never retries or grants control. */
  invalidateMissingReleasedPage?(sessionId: string, identity: BrowserSharedPageIdentity): boolean;
  /** Internal semantic API. Public v1 Tool inputs and compatibility behavior are unchanged. */
  control?(
    sessionId: string,
    target: BrowserTarget,
    operation: BrowserControlOperation,
    signal: AbortSignal,
  ): Promise<ToolResult>;
  observe?(sessionId: string, target: BrowserTarget, signal: AbortSignal): Promise<ToolResult>;
  /** Live page metadata for correlating observations under the same owned target. */
  observationPage?(
    sessionId: string,
    target: BrowserTarget,
    signal: AbortSignal,
  ): Promise<BrowserObservationPage>;
  /** Host-only note capture; human mode remains unavailable to model DOM reads. */
  captureNote?(sessionId: string, target: BrowserTarget, signal: AbortSignal): Promise<ToolResult>;
  pdf?(
    sessionId: string,
    target: BrowserTarget,
    navigation: number,
    signal: AbortSignal,
  ): Promise<Uint8Array>;
  image?(
    sessionId: string,
    target: BrowserTarget,
    signal: AbortSignal,
  ): Promise<{
    data: string;
    width: number;
    height: number;
    seq: string;
    imageRef?: string;
    viewport?: { width: number; height: number };
    navigation?: number;
  }>;
  view(sessionId: string): BrowserView | null;
  command(
    sessionId: string,
    target: BrowserTarget,
    command: BrowserCommand,
    signal: AbortSignal,
    human?: boolean,
  ): Promise<ToolResult>;
  handoff(
    sessionId: string,
    target: BrowserTarget,
    signal: AbortSignal,
    reason?: string,
  ): Promise<ToolResult>;
  /** In-memory lifecycle observation only; grants no control or Runtime authority. */
  watchControl(
    sessionId: string,
    target: BrowserTarget,
    listener: (state: BrowserState) => void,
  ): () => void;
  resume(sessionId: string, target: BrowserTarget, signal: AbortSignal): Promise<ToolResult>;
  select(
    sessionId: string,
    target: BrowserTarget,
    seq: string,
    ref: string | null,
  ): Promise<ToolResult>;
  close(
    sessionId: string,
    target: BrowserTarget,
    options?: { switchPage?: true },
  ): Promise<ToolResult>;
  /** Explicit user stop on the exact browser lease, including its owning Run. */
  stopTask?(
    sessionId: string,
    target: BrowserTarget,
    actionExecutionId: string,
  ): Promise<ToolResult>;
}
export const browserExtensionId = 'builtin.browser';
export const browserViewContentType = 'application/vnd.kite.browser-view+json';
export const browserJobId = 'browser.session';
export const asJson = (value: unknown): Json => value as Json;
