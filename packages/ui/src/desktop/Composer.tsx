import {
  Add01Icon,
  AiIdeaIcon,
  ArrowUp02Icon,
  Attachment01Icon,
  Cancel01Icon,
  StopIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { translate } from '@kite-ai/i18n';
import { type DialogLanguage, dialogLanguage } from '@kite-ai/i18n/locale';
import {
  type ReactNode,
  type Ref,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AttachmentCard } from './AttachmentFileCard';
import { NativeButton, Button as ShadcnButton } from './components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Spinner } from './components/ui/spinner';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './components/ui/tooltip';
import { type ContextUsage, describeContextUsage } from './context-usage';
import { useErrorFeedback } from './error-feedback';
import { FullPermissionConfirmationDialog } from './FullPermissionConfirmationDialog';
import { ImageGallery, type ImagePreviewSource } from './ImageGallery';
import { displayText, useLanguage, useTranslation } from './i18n';
import { ModelEffortSelector, type ModelOption, type ThinkingEffort } from './ModelEffortSelector';
import { exceedsMessageTokens, MessageLimitDialog, type MessageLimitReason } from './message-limit';
import { PermissionSelector } from './PermissionSelector';
import { PromptEditor, type PromptEditorHandle, PromptReferenceIcon } from './PromptEditor';
import { inlineCapabilityText } from './prompt-capability-mentions';
import {
  inlineFileId,
  inlineFileText,
  inlineReferenceLabels,
  isInlineFileId,
} from './prompt-file-mentions';
import {
  addPromptReference,
  joinPromptReferences,
  type PromptReference,
  type PromptReferenceCache,
  type PromptReferenceSearchEntry,
  type PromptReferenceSearchResult,
  splitPromptReferences,
} from './prompt-references';
import type { PromptShortcut } from './prompt-shortcuts';
import { QueuedMessages, type QueuedMessagesProps } from './QueuedMessages';
import { ReadGate, useReadGate } from './ReadGate';
import { formatTokenQuantity } from './token-quantity';
import { Button } from './ui';

const skillSourceLabels = {
  get builtin() {
    return displayText('activity', 'builtIn');
  },
  get workspace() {
    return displayText('activity', 'composerWorkspace');
  },
  get user() {
    return displayText('activity', 'user');
  },
};
const referenceCacheLimit = 64;

// Match the client input contract. Only encode large drafts on the typing path.
const promptTextBytes = 1024 * 1024;
function exceedsPromptBudget(text: string, comments: readonly string[] = []) {
  const units = comments.reduce((total, comment) => total + comment.length, text.length);
  if (units * 3 <= promptTextBytes) return false;
  if (units > promptTextBytes) return true;
  const encoder = new TextEncoder();
  let bytes = encoder.encode(text).byteLength;
  for (const comment of comments) bytes += encoder.encode(comment).byteLength;
  return bytes > promptTextBytes;
}

export interface ComposerProps {
  onError?: (message: string) => void;
  queue?: QueuedMessagesProps;
  /** Changed by the host after a queue withdrawal has filled the controlled draft. */
  queueFocusKey?: string | number;
  inputRef?: Ref<PromptEditorHandle>;
  scopeKey?: string;
  formId?: string;
  alternateSend?: { value: string; disabled?: boolean; onSend: () => void };
  onNewConversation?: () => void;
  onCompact?: () => void;
  promptReferences?: (query: string) => Promise<PromptReferenceSearchResult>;
  promptReferenceRootLabel?: string;
  /** May outlive this Composer. Scope keys must include the host connection and workspace. */
  promptReferenceCache?: PromptReferenceCache;
  promptReferenceScope?: string;
  promptReferenceRevision?: string;
  /** Keep labels in the retained read-only desktop projection while it revalidates. */
  showPromptReferences?: boolean;
  unavailablePromptReferenceKeys?: readonly string[];
  /** A host can reject with code file_picker_restart_required when its picker is not loaded. */
  onFileReferences?: (
    files: readonly File[],
    signal?: AbortSignal,
  ) => Promise<readonly { name: string; uri: string }[]> | readonly { name: string; uri: string }[];
  /** Synchronous host budget check, repeated immediately before adopting a mixed batch. */
  onValidateAttachments?: (
    images: readonly File[],
    files: readonly { name: string; uri?: string }[],
  ) => void;
  onFilesSelected?: (files: readonly { name: string; uri: string; id?: string }[]) => void;
  files?: readonly { id: string; name: string; uri: string; error?: string }[];
  onRemoveFile?: (id: string) => void;
  /** Async hosts may return one scoped system error; ordinary callbacks remain supported. */
  onImageFiles?:
    | ((files: readonly File[]) => void)
    | ((files: readonly File[]) => Promise<{ error?: string } | undefined>);
  imageLimit?: number;
  images?: readonly {
    id: string;
    name: string;
    url: string;
    loading?: boolean;
    error?: string;
    errorKind?: 'system';
    previewError?: string;
    previewFrame?: 'first' | 'static';
    /** Original admitted by the host; url remains the inexpensive draft thumbnail. */
    previewSource?: ImagePreviewSource;
  }[];
  onRemoveImage?: (id: string) => void;
  imageError?: string;
  context?: ReactNode;
  referenceChips?: ReactNode;
  /** One entry per reference, including empty comments. Excerpts belong to the source. */
  referenceComments?: readonly string[];
  messageForEstimate?: (text: string) => string;
  attachmentOrder?: (id: string) => number;
  referenceFileIds?: ReadonlySet<string>;
  /** Explicit prepared context is input even when the text editor is empty. */
  contextHasInput?: boolean;
  /** An exact stopped task may be continued by clicking Send on an empty composer. */
  canContinue?: boolean;
  planActive?: boolean;
  onPlanChange?: (active: boolean) => void;
  options?: ReactNode;
  inputLabel?: string;
  inputPlaceholder?: string;
  sendLabel?: string;
  sendDisabled?: boolean;
  /** Scope handoff and read freshness are independent of business availability. */
  readOnly?: boolean;
  readGate?: { send?: boolean; cancel?: boolean; permission?: boolean; queueScope?: string };
  draft: string;
  /** Optional scoped host subscription for ordinary keystrokes in the active editor. */
  draftSource?: { subscribe: (listener: () => void) => () => void; read: () => string };
  onChange: (value: string) => void;
  onSend?: () => void;
  onCancel?: () => void;
  onSettings?: () => void;
  active: boolean;
  stopping: boolean;
  /** Keep the active Run's stop action in the slot while main input cannot send. */
  preferStop?: boolean;
  cancelDisabled?: boolean;
  /** A previously observed task is still visible, but its exact cancellation is not yet available. */
  cancelUnconfirmed?: boolean;
  cancelInReadOnly?: boolean;
  disabled: boolean;
  model?: { readonly provider: string; readonly name: string };
  models?: readonly ModelOption[];
  reasoningEffort?: string;
  onReasoningEffortChange?: (effort: ThinkingEffort) => void;
  onModelChange?: (provider: string, name: string) => void;
  modelDisabled?: boolean;
  sandboxGuard?: { busy: boolean; enable(selectAuto: () => void): void };
  permission?: 'accept_edits' | 'auto' | 'full';
  fullPermissionScope?: string;
  onPermissionChange?: (permission: 'accept_edits' | 'auto' | 'full') => void;
  confirmFullPermission?: (options: {
    language: DialogLanguage;
    signal: AbortSignal;
  }) => Promise<boolean>;
  fullPermissionRequest?: {
    pending: boolean;
    open(language: DialogLanguage): Promise<void>;
  };
  permissionDisabled?: boolean;
  permissionPending?: boolean;
  sessionLoading?: boolean;
  contextUsage?: ContextUsage;
  cacheMetrics?: {
    readonly cacheHitTokens: number;
    readonly cacheMissTokens: number;
    readonly coverage?: { readonly executionCount: number; readonly missingCount: number };
  };
  metricsLoading?: boolean;
  contextUsageLoading?: boolean;
  cacheMetricsLoading?: boolean;
  /** New-conversation preparation has no request usage to display yet. */
  hideContextWhenUnavailable?: boolean;
  submitStatus?: string;
  sending?: boolean;
  /** The send icon can return before the submission releases the compose guard. */
  sendLoading?: boolean;
  promptHidden?: boolean;
  /** Tool approvals retain an existing confirmation without offering another mode change. */
  permissionWhenPromptHidden?: boolean | 'confirmation-only';
}
function canChoosePermission(props: ComposerProps) {
  return (
    !!props.permission &&
    !!props.onPermissionChange &&
    !props.disabled &&
    !props.readOnly &&
    !props.readGate?.permission &&
    !props.permissionDisabled &&
    !props.permissionPending &&
    !props.fullPermissionRequest?.pending &&
    (!props.promptHidden || !!props.permissionWhenPromptHidden)
  );
}
function canConfirmFull(props: ComposerProps) {
  return props.permission !== 'full' && canChoosePermission(props);
}
function samePermissionContext(original: ComposerProps, latest: ComposerProps) {
  return (
    latest.permission === original.permission &&
    latest.scopeKey === original.scopeKey &&
    latest.fullPermissionScope === original.fullPermissionScope &&
    latest.onPermissionChange === original.onPermissionChange &&
    latest.confirmFullPermission === original.confirmFullPermission
  );
}
function currentFullPermission(original: ComposerProps, latest: ComposerProps) {
  return canConfirmFull(latest) && samePermissionContext(original, latest);
}
const subscribeStaticDraft = () => () => {};
export function Composer(incoming: ComposerProps) {
  const uiText = useTranslation('activity');

  const copy = useTranslation('common');

  const source = incoming.draftSource;
  const draft = useSyncExternalStore(
    source?.subscribe ?? subscribeStaticDraft,
    source?.read ?? (() => incoming.draft),
    () => incoming.draft,
  );
  const props = draft === incoming.draft ? incoming : { ...incoming, draft };
  const parentReadGate = useReadGate();
  const onError = useErrorFeedback(props.onError);
  const errorCallback = useRef(onError);
  errorCallback.current = onError;
  const presentation = useRef<object | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Feedback belongs to this exact visible, usable host presentation.
  useLayoutEffect(() => {
    presentation.current = {};
    return () => {
      presentation.current = null;
    };
  }, [props.scopeKey, props.disabled, props.readOnly, props.promptHidden, onError]);
  const editor = useRef<PromptEditorHandle>(null);
  const [queueDisclosure, setQueueDisclosure] = useState<{ scopeKey?: string; open: boolean }>();
  const queueFocus = useRef({ scope: props.scopeKey, key: props.queueFocusKey });
  useLayoutEffect(() => {
    const prior = queueFocus.current;
    if (prior.scope !== props.scopeKey || props.queueFocusKey === undefined) {
      queueFocus.current = { scope: props.scopeKey, key: props.queueFocusKey };
      return;
    }
    if (prior.key === props.queueFocusKey || props.promptHidden || props.disabled) return;
    queueFocus.current = { scope: props.scopeKey, key: props.queueFocusKey };
    editor.current?.focus();
    editor.current?.moveCaretToEnd();
  }, [props.scopeKey, props.queueFocusKey, props.promptHidden, props.disabled]);
  const form = useRef<HTMLFormElement>(null);
  const attachmentTrigger = useRef<HTMLButtonElement>(null);
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const [confirmingFullScope, setConfirmingFullScope] = useState<string | null>(null);
  const fullConfirmation = useRef<AbortController | null>(null);
  const [confirmingFull, setConfirmingFull] = useState(false);
  const [fullPermissionError, setFullPermissionError] = useState(false);
  const [attachmentMenuLayout, setAttachmentMenuLayout] = useState({
    width: 0,
    alignOffset: 0,
    sideOffset: 6,
  });
  const current = useRef(props);
  const autoChoice = useRef<symbol | undefined>(undefined);
  const filePick = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileDialog = useRef<ComposerProps | null>(null);
  const [pickingFiles, setPickingFiles] = useState(false);
  const [preparingFiles, setPreparingFiles] = useState(false);
  const [fileError, setFileError] = useState<string>();
  const [previewImageId, setPreviewImageId] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (autoChoice.current && !samePermissionContext(current.current, props))
      autoChoice.current = undefined;
    if (current.current.scopeKey !== props.scopeKey) {
      fileDialog.current = null;
      filePick.current?.abort();
      filePick.current = null;
      setPickingFiles(false);
      setPreparingFiles(false);
    }
    if (current.current.scopeKey !== props.scopeKey || props.promptHidden) {
      setAttachmentMenuOpen(false);
      setFileError(undefined);
    }
    if (!canConfirmFull(props) || !samePermissionContext(current.current, props)) {
      const wasConfirming = !!fullConfirmation.current || confirmingFullScope !== null;
      fullConfirmation.current?.abort();
      fullConfirmation.current = null;
      setConfirmingFull(false);
      setFullPermissionError(false);
      if (wasConfirming) setPermissionMenuOpen(false);
      setConfirmingFullScope(null);
    }
    if (
      current.current.scopeKey !== props.scopeKey ||
      (props.promptHidden && props.permissionWhenPromptHidden !== true)
    )
      setPermissionMenuOpen(false);
    current.current = props;
  });
  useLayoutEffect(() => {
    if (!attachmentMenuOpen || !form.current || !attachmentTrigger.current) return;
    const measure = () => {
      const bounds = form.current?.getBoundingClientRect();
      const trigger = attachmentTrigger.current?.getBoundingClientRect();
      if (!bounds || !trigger) return;
      const next = {
        width: bounds.width,
        alignOffset: bounds.left - trigger.left,
        sideOffset: trigger.top - bounds.top + 6,
      };
      setAttachmentMenuLayout((prior) =>
        prior.width === next.width &&
        prior.alignOffset === next.alignOffset &&
        prior.sideOffset === next.sideOffset
          ? prior
          : next,
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(form.current);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [attachmentMenuOpen]);
  useLayoutEffect(
    () => () => {
      autoChoice.current = undefined;
      filePick.current?.abort();
      filePick.current = null;
      fileDialog.current = null;
      fullConfirmation.current?.abort();
      fullConfirmation.current = null;
    },
    [],
  );
  const filePickingEnabled = !!(props.onFileReferences || props.onImageFiles);
  useLayoutEffect(() => {
    if (!filePickingEnabled) return;
    const input = fileInput.current;
    const cancel = () => {
      fileDialog.current = null;
    };
    input?.addEventListener('cancel', cancel);
    return () => input?.removeEventListener('cancel', cancel);
  }, [filePickingEnabled]);
  function pickFiles() {
    const original = current.current;
    if (!filePickingEnabled || original.disabled || original.readOnly || !fileInput.current) return;
    fileDialog.current = original;
    fileInput.current.value = '';
    fileInput.current.click();
  }
  const canLoadReferences =
    !!props.promptReferences && !props.disabled && !props.readOnly && !props.promptHidden;
  const referenceScope = canLoadReferences
    ? (props.promptReferenceScope ?? props.scopeKey ?? 'composer')
    : undefined;
  const localReferenceCache = useRef<PromptReferenceCache>(new Map());
  const referenceCache = props.promptReferenceCache ?? localReferenceCache.current;
  const referenceRevision = props.promptReferenceRevision ?? '';
  const referenceReadScope = useMemo(
    () => ({
      scope: referenceScope,
      revision: referenceRevision,
      cache: referenceCache,
      pending: undefined as
        | { query: string; result: Promise<PromptReferenceSearchResult> }
        | undefined,
    }),
    [referenceScope, referenceRevision, referenceCache],
  );
  const currentReferenceReadScope = useRef<typeof referenceReadScope>(undefined);
  useLayoutEffect(() => {
    currentReferenceReadScope.current = referenceReadScope;
    return () => {
      currentReferenceReadScope.current = undefined;
    };
  }, [referenceReadScope]);
  const [referenceQuery, setReferenceQuery] = useState<{ scope: string; query: string }>();
  const [referenceResults, setReferenceResults] = useState<{
    request: NonNullable<typeof referenceQuery>;
    owner: typeof referenceReadScope;
    entries: readonly PromptReferenceSearchEntry[];
  }>();
  const referenceLoader = useRef(props.promptReferences);
  referenceLoader.current = props.promptReferences;
  const queryReference = useCallback(
    (query: string | undefined) => {
      if (query === undefined || referenceScope === undefined) {
        setReferenceQuery(undefined);
        setReferenceResults(undefined);
        return;
      }
      setReferenceQuery((prior) =>
        prior?.scope === referenceScope && prior?.query === query
          ? prior
          : { scope: referenceScope, query },
      );
    },
    [referenceScope],
  );
  useLayoutEffect(() => {
    const load = referenceLoader.current;
    if (!load || !referenceQuery || referenceQuery.scope !== referenceReadScope.scope) return;
    const { query } = referenceQuery;
    const { cache } = referenceReadScope;
    const key = JSON.stringify([referenceQuery.scope, query]);
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      if (cached.revision === referenceReadScope.revision) {
        cache.set(key, cached);
        setReferenceResults({
          request: referenceQuery,
          owner: referenceReadScope,
          entries: cached.entries,
        });
        return;
      }
    }
    let active = true;
    const publish = (entries: readonly PromptReferenceSearchEntry[]) => {
      if (active && currentReferenceReadScope.current === referenceReadScope)
        setReferenceResults({ request: referenceQuery, owner: referenceReadScope, entries });
    };
    const showResult = ({ entries }: PromptReferenceSearchResult) => publish(entries);
    const existing = referenceReadScope.pending;
    const failure = () => publish([]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (existing?.query === query) void existing.result.then(showResult, failure);
    else
      timer = setTimeout(() => {
        const read = { query, result: Promise.resolve().then(() => load(query)) };
        referenceReadScope.pending = read;
        void read.result.then(
          (result) => {
            if (
              currentReferenceReadScope.current !== referenceReadScope ||
              referenceReadScope.pending !== read
            )
              return;
            referenceReadScope.pending = undefined;
            if (result.cacheable !== false) {
              cache.delete(key);
              cache.set(key, { revision: referenceReadScope.revision, entries: result.entries });
              if (cache.size > referenceCacheLimit) cache.delete(cache.keys().next().value!);
            }
            showResult(result);
          },
          () => {
            if (referenceReadScope.pending === read) referenceReadScope.pending = undefined;
            failure();
          },
        );
      }, 90);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [referenceQuery, referenceReadScope]);
  const visibleReferenceEntries =
    referenceQuery?.scope === referenceScope &&
    referenceResults?.request === referenceQuery &&
    referenceResults?.owner === referenceReadScope
      ? referenceResults?.entries
      : undefined;
  const showPromptReferences = !!(props.promptReferences || props.showPromptReferences);
  const promptDocument = showPromptReferences
    ? splitPromptReferences(props.draft)
    : { text: props.draft, references: [] };
  const shownReferences = promptDocument.references.filter(
    (ref) => !props.unavailablePromptReferenceKeys?.includes(`${ref.kind}:${ref.id}`),
  );
  const isInlineDraftFile = ({ uri, id }: { uri: string; id: string }) =>
    uri.startsWith('file:') && isInlineFileId(id);
  const referenceFiles = showPromptReferences ? (props.files ?? []).filter(isInlineDraftFile) : [];
  const referenceLabels = [
    ...promptDocument.references.map(inlineCapabilityText),
    ...referenceFiles.map(({ name }) => inlineFileText(name)),
  ];
  const matchedLabels = inlineReferenceLabels(promptDocument.text, referenceLabels);
  const inlineCapabilities = shownReferences.filter((ref) =>
    matchedLabels.has(inlineCapabilityText(ref)),
  );
  const legacyReferences = shownReferences.filter((ref) => !inlineCapabilities.includes(ref));
  const inlineFiles = referenceFiles.filter(
    (file) => !file.error && matchedLabels.has(inlineFileText(file.name)),
  );
  const otherFiles = (props.files ?? []).filter(
    (file) => !inlineFiles.includes(file) && !props.referenceFileIds?.has(file.id),
  );
  const latestReferences = () => splitPromptReferences(current.current.draft).references;
  const updatePromptText = (text: string) => {
    const latest = current.current;
    if (!latest.promptReferences) {
      latest.onChange(text);
      return;
    }
    const previous = splitPromptReferences(latest.draft);
    const files = (latest.files ?? []).filter(isInlineDraftFile);
    const labels = [
      ...previous.references.map(inlineCapabilityText),
      ...files.map(({ name }) => inlineFileText(name)),
    ];
    const before = inlineReferenceLabels(previous.text, labels);
    const after = inlineReferenceLabels(text, labels);
    for (const file of files) {
      if (!after.has(inlineFileText(file.name))) latest.onRemoveFile?.(file.id);
    }
    latest.onChange(
      joinPromptReferences(
        text,
        previous.references.filter((ref) => {
          const label = inlineCapabilityText(ref);
          return !before.has(label) || after.has(label);
        }),
      ),
    );
  };
  const suggestedFileName = (entry: PromptReference) =>
    props.files?.find((file) => file.uri === entry.uri && isInlineFileId(file.id))?.name ??
    (entry.id.length <= 512 ? entry.id : entry.name);
  const canUseReference = (latest: ComposerProps) =>
    currentReferenceReadScope.current === referenceReadScope &&
    !!latest.promptReferences &&
    (latest.promptReferenceScope ?? latest.scopeKey ?? 'composer') === referenceScope &&
    !latest.disabled &&
    !latest.readOnly &&
    !latest.promptHidden;
  const compact =
    !props.contextHasInput &&
    !props.files?.length &&
    !props.images?.length &&
    !promptDocument.references.length
      ? props.onCompact
      : undefined;
  const canChangePlan =
    !!props.onPlanChange &&
    !parentReadGate &&
    !props.readOnly &&
    !props.promptHidden &&
    (!props.disabled || props.sending);
  const promptShortcuts: PromptShortcut[] = [
    ...(props.onNewConversation
      ? [
          {
            id: 'new',
            trigger: '/' as const,
            label: '/new',
            detail: copy('newChat'),
            action: props.onNewConversation,
          },
        ]
      : []),
    ...(compact
      ? [
          {
            id: 'compact',
            trigger: '/' as const,
            label: '/compact',
            detail: copy('compact'),
            standalone: true,
            insert: '/compact',
            action: compact,
          },
        ]
      : []),
    ...(canChangePlan
      ? [
          {
            id: 'plan',
            trigger: '/' as const,
            label: '/plan',
            detail: copy('enterPlan'),
            wholeDraft: true,
            commit: (text: string) => {
              updatePromptText(text);
              props.onPlanChange?.(true);
              return true;
            },
          },
        ]
      : []),
    ...(canLoadReferences && visibleReferenceEntries
      ? visibleReferenceEntries.map((entry): PromptShortcut => {
          return {
            id: `${entry.kind}:${entry.id}`,
            group: entry.kind,
            trigger: '@',
            label: entry.name,
            tag:
              entry.kind === 'skill' && entry.source ? skillSourceLabels[entry.source] : undefined,
            search: entry.detail,
            detail: entry.detail,
            insert:
              entry.kind === 'file'
                ? `${inlineFileText(suggestedFileName(entry))} `
                : `${inlineCapabilityText(
                    promptDocument.references.find(
                      (ref) => ref.kind === entry.kind && ref.id === entry.id,
                    ) ?? { kind: entry.kind, id: entry.id, name: entry.name },
                  )} `,
            commit: (draft) => {
              const latest = current.current;
              if (!canUseReference(latest)) return false;
              const refs = latestReferences();
              if (entry.kind === 'file') {
                if (!entry.uri || !latest.onFilesSelected) return false;
                const previous = latest.files?.find((item) => item.uri === entry.uri);
                const file = {
                  name: suggestedFileName(entry),
                  uri: entry.uri,
                  id: inlineFileId(),
                };
                try {
                  if (
                    (latest.files?.length ?? 0) >= 128 &&
                    !latest.files?.some((i) => i.uri === file.uri)
                  )
                    throw Error('input_file_count_limit');
                  latest.onValidateAttachments?.([], [file]);
                  if (!previous || !isInlineFileId(previous.id)) {
                    if (previous && !latest.onRemoveFile) return false;
                    if (previous) latest.onRemoveFile?.(previous.id);
                    latest.onFilesSelected([file]);
                  }
                } catch {
                  onError?.(uiText('cannotReferenceThisFileCheckAttachmentCount'));
                  return false;
                }
                latest.onChange(joinPromptReferences(draft, refs));
                return true;
              }
              const added = addPromptReference(refs, {
                kind: entry.kind,
                id: entry.id,
                name: entry.name,
              });
              if (!added) {
                onError?.(uiText('upTo12SkillAndPluginReferences'));
                return false;
              }
              latest.onChange(joinPromptReferences(draft, added));
              return true;
            },
          };
        })
      : []),
  ];
  useImperativeHandle(
    props.inputRef,
    () => ({
      focus: () => editor.current?.focus(),
      moveCaretToEnd: () => editor.current?.moveCaretToEnd(),
    }),
    [],
  );
  async function attachFiles(selected: readonly File[], original = current.current) {
    if (
      !selected.length ||
      original.disabled ||
      original.readOnly ||
      original.promptHidden ||
      current.current.scopeKey !== original.scopeKey
    )
      return;
    const owner = presentation.current;
    const active = () =>
      owner !== null &&
      presentation.current === owner &&
      current.current.scopeKey === original.scopeKey &&
      !current.current.disabled &&
      !current.current.readOnly &&
      !current.current.promptHidden &&
      errorCallback.current === onError;
    filePick.current?.abort();
    const token = new AbortController();
    filePick.current = token;
    setPickingFiles(true);
    setFileError(undefined);
    try {
      const isImage = (file: File) =>
        file.type.startsWith('image/') ||
        /\.(?:png|jpe?g|webp|gif|avif|bmp|heic|heif|svg|tiff?|ico)$/i.test(file.name);
      const images = selected.filter(isImage);
      const ordinary = selected.filter((file) => !isImage(file));
      const validate = (files: readonly { name: string; uri?: string }[]) => {
        const latest = current.current;
        if ((latest.images?.length ?? 0) + images.length > (latest.imageLimit ?? 10))
          throw Error('input_image_count_limit');
        const uris = new Set((latest.files ?? []).map((file) => file.uri));
        const additions = new Set(
          files
            .filter((file) => !file.uri || !uris.has(file.uri))
            .map((file, index) => file.uri ?? `selected:${index}`),
        );
        if (uris.size + additions.size > 128) throw Error('input_file_count_limit');
        if (ordinary.some((file) => file.size > 256 * 1024 * 1024))
          throw Error('input_file_too_large');
        if (images.some((file) => !file.size || file.size > 16 * 1024 * 1024))
          throw Error('input_image_too_large');
        latest.onValidateAttachments?.(images, files);
      };
      validate(ordinary);
      if (ordinary.length && !original.onFileReferences) throw Error('file_reference_unavailable');
      if (images.length && !original.onImageFiles) throw Error('image_input_unavailable');
      setPreparingFiles(ordinary.length > 0);
      const files = ordinary.length ? await original.onFileReferences!(ordinary, token.signal) : [];
      if (filePick.current !== token || !active()) return;
      setPreparingFiles(false);
      validate(files);
      if (images.length) {
        const preparing = original.onImageFiles!(images);
        if (files.length) original.onFilesSelected?.(files);
        const result = await preparing;
        // Images are already owned by the draft. A later picker cannot retire their
        // result; the host returns errors only for images still retained in this batch.
        if (result?.error && active()) {
          onError?.(result.error);
          // Without a host, per-image feedback remains visible beside the retained draft.
        }
      } else if (files.length) original.onFilesSelected?.(files);
    } catch (error) {
      if (filePick.current === token && active()) {
        const code = (error as { code?: string })?.code ?? (error as Error)?.message;
        const validation =
          (error as { validationMessage?: string })?.validationMessage ??
          (code === 'input_file_count_limit'
            ? uiText('upTo128FilesAllowedRemoveSome')
            : code === 'input_image_too_large'
              ? uiText('imageIsEmptyOrOver16Mib')
              : code === 'input_image_count_limit'
                ? uiText('limitImagesPerMessageRemoveSomeAnd', [original.imageLimit ?? 10])
                : code === 'input_image_window_count_limit'
                  ? uiText('tooManyPendingImagesRemoveImagesFrom')
                  : code === 'input_file_too_large'
                    ? uiText('fileExceeds256MibReduceItsSize')
                    : undefined);
        if (validation) {
          setAttachmentMenuOpen(false);
          const trigger = attachmentTrigger.current;
          if (trigger && trigger.ownerDocument.activeElement === trigger) editor.current?.focus();
        }
        const message =
          validation ??
          (code === 'file_picker_restart_required'
            ? uiText('filePickerNotLoadedQuitAndReopen')
            : uiText('couldNotAddFileTryAgain'));
        if (onError) onError(message);
        else setFileError(message);
      }
    } finally {
      // The host releases prepared files that were never handed to onFilesSelected.
      // Successfully adopted attachments have already left this preparation scope.
      token.abort();
      if (filePick.current === token) {
        filePick.current = null;
        setPickingFiles(false);
        setPreparingFiles(false);
      }
    }
  }
  const locale = useLanguage();
  const permissionLanguage = dialogLanguage(locale);
  async function confirmFullPermission() {
    const original = current.current;
    if (fullConfirmation.current || !currentFullPermission(original, original)) return;
    setFullPermissionError(false);
    if (original.fullPermissionRequest) {
      setPermissionMenuOpen(false);
      await original.fullPermissionRequest.open(permissionLanguage);
      return;
    }
    if (!original.confirmFullPermission) {
      setConfirmingFullScope(original.fullPermissionScope ?? '');
      return;
    }
    const confirmation = new AbortController();
    fullConfirmation.current = confirmation;
    setConfirmingFull(true);
    setPermissionMenuOpen(false);
    const owned = () =>
      fullConfirmation.current === confirmation &&
      !confirmation.signal.aborted &&
      currentFullPermission(original, current.current);
    try {
      const accepted = await original.confirmFullPermission({
        language: permissionLanguage,
        signal: confirmation.signal,
      });
      if (accepted === true && owned()) original.onPermissionChange?.('full');
    } catch {
      if (owned()) setFullPermissionError(true);
    } finally {
      if (fullConfirmation.current === confirmation) {
        fullConfirmation.current = null;
        setConfirmingFull(false);
      }
    }
  }
  const cacheTokenTotal =
    (props.cacheMetrics?.cacheHitTokens ?? 0) + (props.cacheMetrics?.cacheMissTokens ?? 0);
  const cacheHitPercentage =
    cacheTokenTotal > 0
      ? Math.round(((props.cacheMetrics?.cacheHitTokens ?? 0) / cacheTokenTotal) * 100)
      : undefined;
  const contextUsageLoading = props.contextUsageLoading ?? props.metricsLoading;
  const context = useMemo(
    () => describeContextUsage(props.contextUsage, locale),
    [props.contextUsage, locale],
  );
  const cacheMetricsLoading = props.cacheMetricsLoading ?? props.metricsLoading;
  const canInspectUsage =
    !contextUsageLoading || context.capacity !== undefined || cacheHitPercentage !== undefined;
  const [limit, setLimit] = useState<MessageLimitReason>();
  const estimating = useRef(false);
  const inputReady =
    !props.promptHidden &&
    !props.disabled &&
    !props.sending &&
    !pickingFiles &&
    !props.images?.some((image) => image.loading || image.error) &&
    !props.files?.some((file) => file.error) &&
    (!!props.draft.trim() ||
      !!props.images?.length ||
      !!props.files?.length ||
      !!props.contextHasInput ||
      !!props.canContinue);
  const canSend = !!props.onSend && !props.sendDisabled && inputReady;
  const queuedEnter = useRef<{ scope: string; text: string } | undefined>(undefined);
  const queueScope =
    canSend &&
    !props.readOnly &&
    !props.images?.length &&
    !props.files?.length &&
    !props.contextHasInput &&
    props.draft.trim() &&
    !props.referenceComments?.length &&
    !props.draft.trimStart().startsWith('/')
      ? props.readGate?.queueScope
      : undefined;
  const sendLabel =
    compact && props.draft.trim().toLowerCase() === '/compact' ? copy('compact') : props.sendLabel;
  const submitPrompt = async (text: string, send: (() => void) | undefined) => {
    if (estimating.current || limit) return;
    if (exceedsPromptBudget(text, props.referenceComments))
      return setLimit('promptAndCommentsTooLong');
    const message = props.messageForEstimate?.(props.draft) ?? props.draft;
    const check = exceedsMessageTokens(message);
    if (check) {
      const scope = form.current;
      estimating.current = true;
      try {
        const exceeded = await check;
        const latest = current.current;
        if (
          !scope ||
          form.current !== scope ||
          latest.disabled ||
          latest.readOnly ||
          latest.promptHidden ||
          latest.scopeKey !== props.scopeKey ||
          latest.draft !== props.draft ||
          latest.sendDisabled ||
          latest.sending ||
          latest.readGate?.send ||
          (latest.messageForEstimate?.(latest.draft) ?? latest.draft) !== message
        )
          return;
        if (exceeded) return setLimit('messageEnvelopeTooLong');
        if (send === props.onSend) send = latest.onSend;
      } catch {
        if (scope && form.current === scope && current.current.scopeKey === props.scopeKey)
          setLimit('messageEstimateFailed');
        return;
      } finally {
        estimating.current = false;
      }
    }
    const plan = props.onPlanChange && /^\s*\/plan(?:\s+|$)/i.exec(text);
    if (plan) {
      if (!canChangePlan) return;
      const task = text.slice(plan[0].length);
      updatePromptText(task);
      props.onPlanChange?.(true);
      if (!task.trim()) return;
    }
    if (inputReady && !props.readOnly && !props.readGate?.send) send?.();
  };
  // Keep only the keystroke while the same active queue refreshes. Re-enter
  // normal validation with fresh props, never replay an attempted submission.
  useLayoutEffect(() => {
    const pending = queuedEnter.current;
    if (!pending) return;
    if (queueScope !== pending.scope || props.draft !== pending.text) {
      queuedEnter.current = undefined;
    } else if (!props.readGate?.send) {
      queuedEnter.current = undefined;
      void submitPrompt(pending.text, props.onSend);
    }
  });
  const sendLoading = props.sendLoading ?? props.sending;
  const showStop =
    (!props.sending || !sendLoading) &&
    !!props.onCancel &&
    ((props.active &&
      ((!props.draft.trim() &&
        !props.images?.length &&
        !props.files?.length &&
        !props.contextHasInput) ||
        props.preferStop ||
        props.stopping)) ||
      (props.cancelUnconfirmed && (!canSend || props.readGate?.send || props.readOnly)));
  const cacheDescription =
    cacheHitPercentage === undefined
      ? cacheMetricsLoading
        ? '—'
        : uiText('noCacheUsageData')
      : uiText('cacheHitRateTokens', [
          cacheHitPercentage,
          props.cacheMetrics!.cacheHitTokens,
          cacheTokenTotal,
        ]);
  const fullPermissionPending = confirmingFull || props.fullPermissionRequest?.pending;
  const permissionControl = (props.permission ||
    props.sessionLoading ||
    props.readGate?.permission) &&
    props.onPermissionChange && (
      <PermissionSelector
        sandboxGuard={props.sandboxGuard}
        open={permissionMenuOpen}
        onOpenChange={(open) => {
          if (
            !open ||
            (!fullConfirmation.current &&
              !current.current.fullPermissionRequest?.pending &&
              !current.current.permissionDisabled &&
              !current.current.permissionPending &&
              !current.current.readOnly &&
              !current.current.readGate?.permission &&
              current.current.permission)
          )
            setPermissionMenuOpen(open);
        }}
        language={permissionLanguage}
        mode={props.permission}
        pending={props.permissionPending}
        confirming={fullPermissionPending}
        disabled={props.permissionDisabled}
        readOnly={props.readOnly}
        readGated={props.readGate?.permission}
        onChange={(value) => {
          autoChoice.current = undefined;
          if (
            fullConfirmation.current ||
            current.current.fullPermissionRequest?.pending ||
            current.current.permissionDisabled ||
            current.current.permissionPending ||
            current.current.readOnly ||
            current.current.readGate?.permission ||
            !current.current.permission ||
            value === current.current.permission
          )
            return;
          if (value === 'auto' && current.current.sandboxGuard) {
            const choice = Symbol();
            autoChoice.current = choice;
            current.current.sandboxGuard.enable(() => {
              if (autoChoice.current !== choice) return;
              autoChoice.current = undefined;
              const latest = current.current;
              if (!latest.sandboxGuard && canChoosePermission(latest))
                latest.onPermissionChange?.('auto');
            });
          } else if (value === 'full') {
            void confirmFullPermission();
          } else {
            setFullPermissionError(false);
            current.current.onPermissionChange?.(value);
          }
        }}
      />
    );
  const fullPermissionDialog = !props.confirmFullPermission && !props.fullPermissionRequest && (
    <FullPermissionConfirmationDialog
      language={permissionLanguage}
      open={confirmingFullScope !== null}
      onOpenChange={(open) => {
        if (!open) setConfirmingFullScope(null);
      }}
      confirmDisabled={!canConfirmFull(props)}
      onConfirm={() => {
        if (
          !canConfirmFull(current.current) ||
          confirmingFullScope !== (current.current.fullPermissionScope ?? '')
        )
          return;
        current.current.onPermissionChange?.('full');
      }}
    />
  );
  const permissionError = fullPermissionError && (
    <p className="composer-input-error" role="alert">
      {translate(locale, 'permissions', 'confirmationFailed')}
    </p>
  );
  if (props.promptHidden) {
    return props.permissionWhenPromptHidden ? (
      <ReadGate blocked={props.readOnly}>
        {props.permissionWhenPromptHidden === true && (
          <div className="composer-toolbar" data-business-permissions>
            {permissionControl}
          </div>
        )}
        {permissionError}
        {fullPermissionDialog}
      </ReadGate>
    ) : null;
  }
  return (
    <ReadGate blocked={props.readOnly}>
      {props.context}
      <ImageGallery
        images={(props.images ?? []).map((image) => ({
          id: image.id,
          name: image.name,
          source: image.previewSource ?? (image.url ? { src: image.url } : undefined),
        }))}
        selectedId={previewImageId}
        onSelectedIdChange={setPreviewImageId}
        scopeKey={props.scopeKey}
        disabled={props.disabled || props.readOnly || props.promptHidden}
      />
      <form
        ref={form}
        id={props.formId}
        className="composer"
        data-permission-pending={props.permissionPending || undefined}
        data-session-loading={props.sessionLoading || undefined}
        onPointerDownCapture={(event) => {
          if (event.target instanceof Element && event.target.closest('button:disabled')) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onMouseDown={(event) => {
          const target = event.target;
          if (
            target instanceof Element &&
            (!event.currentTarget.contains(target) ||
              target.closest(
                'button, textarea, input, a, [contenteditable="true"], [role="menu"], [role="menuitem"]',
              ))
          )
            return;
          event.preventDefault();
          editor.current?.focus();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const submitter = (event.nativeEvent as SubmitEvent).submitter;
          const alternate = props.alternateSend;
          const send =
            submitter?.getAttribute('name') === 'composer-action'
              ? alternate &&
                alternate.value === submitter.getAttribute('value') &&
                !alternate.disabled
                ? alternate.onSend
                : undefined
              : canSend
                ? props.onSend
                : undefined;
          submitPrompt(promptDocument.text, send);
        }}
      >
        {props.queue && (
          <QueuedMessages
            key={props.scopeKey}
            {...props.queue}
            disabled={props.disabled || props.queue.disabled}
            disclosure={{
              open:
                queueDisclosure?.scopeKey === props.scopeKey
                  ? (queueDisclosure?.open ?? true)
                  : true,
              onOpenChange: (open) => setQueueDisclosure({ scopeKey: props.scopeKey, open }),
            }}
          />
        )}
        {filePickingEnabled && (
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            aria-label={uiText('chooseFiles')}
            onChange={(event) => {
              const selected = fileDialog.current;
              fileDialog.current = null;
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              if (
                selected &&
                selected.scopeKey === current.current.scopeKey &&
                !current.current.disabled &&
                !current.current.readOnly &&
                files.length
              )
                void attachFiles(files, selected);
            }}
          />
        )}
        {(!!props.images?.length || !!otherFiles.length || !!props.referenceChips) && (
          <section
            {...(props.images?.length || otherFiles.length || props.referenceComments?.length
              ? { className: 'composer-attachments', 'aria-label': uiText('pendingAttachments') }
              : { hidden: true })}
          >
            {props.referenceChips}
            {otherFiles.map((file) => (
              <AttachmentCard
                compact
                name={file.name}
                order={props.attachmentOrder?.(file.id)}
                key={`file:${file.id}`}
                remove={
                  props.onRemoveFile
                    ? {
                        label: uiText('removeAttachment', [file.name]),
                        action: () => props.onRemoveFile?.(file.id),
                        disabled: props.disabled || props.readOnly,
                      }
                    : undefined
                }
              >
                {file.error && (
                  <span className="composer-input-error" role="alert">
                    {file.error}
                  </span>
                )}
              </AttachmentCard>
            ))}
            {props.images?.map((image) => (
              <AttachmentCard
                compact
                name={image.name}
                order={props.attachmentOrder?.(image.id)}
                key={`image:${image.id}`}
                preview={{
                  label: uiText('previewImage', [
                    image.name,
                    image.previewFrame === 'first' ? uiText('firstAnimationFrame') : '',
                  ]),
                  busy: !image.url && !image.previewError && !image.error,
                  disabled: props.disabled || props.readOnly || !!image.error,
                  open: () => setPreviewImageId(image.id),
                }}
                media={
                  image.url ? (
                    <>
                      <img src={image.url} alt={image.name} decoding="async" />
                      {image.previewFrame === 'first' && (
                        <span className="image-preview-frame-label">{uiText('firstFrame')}</span>
                      )}
                    </>
                  ) : image.previewError && !image.error && !onError ? (
                    <span>{image.previewError}</span>
                  ) : !image.previewError && !image.error ? (
                    <Spinner aria-hidden="true" />
                  ) : null
                }
                remove={
                  props.onRemoveImage
                    ? {
                        label: uiText('removeImage', [image.name]),
                        action: () => props.onRemoveImage?.(image.id),
                        disabled: props.disabled || props.readOnly,
                      }
                    : undefined
                }
              >
                {image.error && (image.errorKind !== 'system' || !onError) && (
                  <span className="composer-input-error" role="alert">
                    {image.error}
                  </span>
                )}
              </AttachmentCard>
            ))}
          </section>
        )}
        <PromptEditor
          referenceRootLabel={props.promptReferenceRootLabel}
          beforeInput={
            legacyReferences.length > 0 && (
              <fieldset className="prompt-context-labels" aria-label={uiText('messageReferences')}>
                {legacyReferences.map((ref) => (
                  <NativeButton
                    key={`${ref.kind}:${ref.id}`}
                    type="button"
                    disabled={props.disabled || props.readOnly}
                    aria-label={uiText('remove', [
                      ref.kind === 'skill' ? uiText('skills') : copy('plugins'),
                      ref.name,
                    ])}
                    title={ref.name}
                    onClick={() =>
                      props.onChange(
                        joinPromptReferences(
                          promptDocument.text,
                          promptDocument.references.filter(
                            (item) => item.kind !== ref.kind || item.id !== ref.id,
                          ),
                        ),
                      )
                    }
                  >
                    <PromptReferenceIcon kind={ref.kind} />
                    <span>{ref.name}</span>
                    <HugeiconsIcon icon={Cancel01Icon} size={12} />
                  </NativeButton>
                ))}
              </fieldset>
            )
          }
          inputRef={editor}
          value={promptDocument.text}
          scopeKey={props.scopeKey ?? 'composer'}
          label={props.inputLabel ?? copy('input')}
          placeholder={props.inputPlaceholder}
          disabled={props.disabled && !props.sending}
          onChange={updatePromptText}
          shortcuts={promptShortcuts}
          inlineFiles={inlineFiles.map((file) => inlineFileText(file.name))}
          inlineCapabilities={inlineCapabilities}
          referenceLabels={referenceLabels}
          onReferenceQuery={canLoadReferences ? queryReference : undefined}
          referenceResultsQuery={visibleReferenceEntries ? (referenceQuery?.query ?? null) : null}
          onSend={(text) => {
            if (
              !text.trim() &&
              !props.images?.length &&
              !props.files?.length &&
              !props.contextHasInput
            )
              return;
            if (queueScope && props.readGate?.send && props.draft === text) {
              queuedEnter.current = { scope: queueScope, text };
              return;
            }
            queuedEnter.current = undefined;
            return submitPrompt(text, canSend ? props.onSend : undefined);
          }}
          onFiles={
            filePickingEnabled
              ? (files) => {
                  void attachFiles(files);
                }
              : undefined
          }
        />
        {(props.imageError || fileError) && (
          <p className="composer-input-error" role="alert">
            {props.imageError || fileError}
          </p>
        )}
        {permissionError}
        {preparingFiles && (
          <div
            className="flex items-center gap-2 px-3 py-1 text-sm text-muted-foreground"
            role="status"
            aria-label={copy('adding')}
          >
            <Spinner aria-hidden="true" />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                filePick.current?.abort();
                filePick.current = null;
                setPreparingFiles(false);
                setPickingFiles(false);
              }}
            >
              {copy('cancelAdd')}
            </Button>
          </div>
        )}
        <div className="composer-bottom">
          <div className="composer-options">
            {filePickingEnabled && (
              <DropdownMenu
                open={attachmentMenuOpen}
                onOpenChange={(open) => {
                  if (!open || !current.current.disabled) setAttachmentMenuOpen(open);
                }}
              >
                <DropdownMenuTrigger asChild>
                  <ShadcnButton
                    ref={attachmentTrigger}
                    variant="ghost"
                    size="icon"
                    className="composer-attach"
                    aria-label={copy('attach')}
                    title={copy('addFile')}
                    disabled={props.disabled || pickingFiles}
                    aria-busy={pickingFiles || undefined}
                  >
                    <HugeiconsIcon icon={Add01Icon} />
                  </ShadcnButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  className="composer-popover composer-attach-menu"
                  portalled={false}
                  side="top"
                  align="start"
                  alignOffset={attachmentMenuLayout.alignOffset}
                  sideOffset={attachmentMenuLayout.sideOffset}
                  collisionPadding={12}
                  style={{ width: attachmentMenuLayout.width || undefined }}
                  aria-label={copy('attach')}
                >
                  <DropdownMenuLabel className="composer-popover-label">
                    {copy('add')}
                  </DropdownMenuLabel>
                  <DropdownMenuGroup>
                    <DropdownMenuItem aria-label={copy('addFile')} onSelect={pickFiles}>
                      <HugeiconsIcon icon={Attachment01Icon} aria-hidden="true" />
                      <span>{copy('addFile')}</span>
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {permissionControl}
            {props.planActive && (
              <span className="composer-plan hover:bg-accent dark:hover:bg-accent/50">
                <HugeiconsIcon icon={AiIdeaIcon} aria-hidden="true" />
                <span>{copy('plan')}</span>
                <ShadcnButton
                  type="button"
                  variant="plain"
                  size="icon-xs"
                  aria-label={copy('exitPlan')}
                  title={copy('exitPlan')}
                  disabled={!canChangePlan}
                  onClick={() => {
                    if (!canChangePlan) return;
                    props.onPlanChange?.(false);
                    editor.current?.focus();
                  }}
                >
                  <HugeiconsIcon icon={Cancel01Icon} aria-hidden="true" />
                </ShadcnButton>
              </span>
            )}
          </div>
          <div className="composer-trailing">
            {(!props.hideContextWhenUnavailable || props.contextUsage !== undefined) && (
              <div className="composer-metrics">
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <svg
                        className="composer-context-usage"
                        viewBox="0 0 16 16"
                        fill="none"
                        role="img"
                        tabIndex={canInspectUsage ? 0 : undefined}
                        aria-label={
                          context.forecastUnavailable
                            ? context.label
                            : context.percentage !== undefined
                              ? uiText('composerContextUsage', [context.percentage])
                              : uiText('contextUsageUnknown')
                        }
                        aria-description={
                          !canInspectUsage
                            ? undefined
                            : uiText(
                                context.forecastUnavailable
                                  ? 'lastActualContextUnavailable'
                                  : 'estimatedContext',
                                [context.exactTokens, cacheDescription],
                              )
                        }
                      >
                        <circle className="composer-context-track" cx="8" cy="8" r="6" />
                        {context.fillPercentage !== undefined && context.fillPercentage > 0 && (
                          <circle
                            cx="8"
                            cy="8"
                            r="6"
                            pathLength="100"
                            strokeDasharray={`${context.fillPercentage} 100`}
                            transform="rotate(-90 8 8)"
                          />
                        )}
                      </svg>
                    </TooltipTrigger>
                    {canInspectUsage && (
                      <TooltipContent
                        className="kite-client composer-context-tooltip"
                        side="top"
                        sideOffset={8}
                        collisionPadding={12}
                      >
                        <div className="composer-context-section">
                          <div className="composer-context-heading">
                            <span>{uiText('contextUsage')}</span>
                            <strong>{context.label}</strong>
                          </div>
                          {context.fillPercentage !== undefined && (
                            <div className="composer-context-meter" aria-hidden="true">
                              <span style={{ width: `${context.fillPercentage}%` }} />
                            </div>
                          )}
                          <div className="composer-context-detail">{context.details}</div>
                        </div>
                        <div className="composer-context-section">
                          <div className="composer-context-heading">
                            <span>{uiText('cacheHitRate')}</span>
                            <strong>
                              {cacheHitPercentage === undefined
                                ? cacheMetricsLoading
                                  ? '—'
                                  : uiText('noData')
                                : `${cacheHitPercentage}%`}
                            </strong>
                          </div>
                          <div className="composer-context-detail">
                            {cacheHitPercentage === undefined
                              ? cacheMetricsLoading
                                ? null
                                : cacheDescription
                              : uiText('totalHitsInputTokens', [
                                  formatTokenQuantity(props.cacheMetrics!.cacheHitTokens),
                                  formatTokenQuantity(cacheTokenTotal),
                                ])}
                          </div>
                        </div>
                      </TooltipContent>
                    )}
                  </Tooltip>
                </TooltipProvider>
              </div>
            )}
            {props.options}
            {props.onModelChange && props.models?.length ? (
              <ModelEffortSelector
                scopeKey={props.scopeKey}
                model={props.model}
                models={props.models}
                onModelChange={props.onModelChange}
                reasoningEffort={props.reasoningEffort}
                onReasoningEffortChange={props.onReasoningEffortChange}
                disabled={props.modelDisabled}
              />
            ) : props.onSettings ? (
              <Button className="ghost model-button" onClick={props.onSettings}>
                {props.model?.name || copy('model')}
              </Button>
            ) : props.model?.name ? (
              <span>{props.model.name}</span>
            ) : null}
            <div className="composer-actions">
              {showStop ? (
                <ReadGate
                  inherit={false}
                  blocked={parentReadGate || (props.readOnly && !props.cancelInReadOnly)}
                >
                  <Button
                    className="primary composer-action stop-action"
                    size="icon"
                    aria-label={props.stopping ? copy('stopping') : copy('stop')}
                    title={props.stopping ? copy('stopping') : copy('stop')}
                    onClick={props.onCancel}
                    disabled={props.stopping || props.cancelDisabled || props.cancelUnconfirmed}
                    readOnly={props.readGate?.cancel}
                  >
                    <HugeiconsIcon icon={StopIcon} fill="currentColor" strokeWidth={0} />
                  </Button>
                </ReadGate>
              ) : (
                <Button
                  className="primary composer-action"
                  size="icon"
                  type="submit"
                  onMouseDown={(event) => {
                    // Leave the caret in the editor when the send button becomes busy.
                    if (
                      event.button === 0 &&
                      form.current?.querySelector('textarea.prompt-editor:focus')
                    )
                      event.preventDefault();
                  }}
                  aria-label={
                    sendLabel ??
                    (sendLoading
                      ? copy('sending')
                      : props.submitStatus
                        ? uiText('sendMessage', [props.submitStatus])
                        : props.active
                          ? copy('queue')
                          : copy('send'))
                  }
                  title={
                    sendLabel ??
                    (sendLoading
                      ? copy('sending')
                      : props.submitStatus || (props.active ? copy('queue') : copy('send')))
                  }
                  aria-busy={sendLoading || undefined}
                  disabled={!canSend}
                  readOnly={props.readGate?.send}
                >
                  {sendLoading ? (
                    <Spinner aria-hidden="true" />
                  ) : (
                    <HugeiconsIcon icon={ArrowUp02Icon} strokeWidth={2} />
                  )}
                </Button>
              )}
            </div>
          </div>
        </div>
      </form>
      {fullPermissionDialog}
      {limit && (
        <MessageLimitDialog
          reason={limit}
          close={() => setLimit(undefined)}
          focus={() => editor.current?.focus()}
        />
      )}
      {props.submitStatus && (
        <span className="sr-only" aria-live="polite">
          {props.submitStatus}
        </span>
      )}
    </ReadGate>
  );
}
