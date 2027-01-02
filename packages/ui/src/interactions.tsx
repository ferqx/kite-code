import { type Interaction, type Json, readApprovalOptions } from '@kite-ai/client';
import { translator } from '@kite-ai/i18n';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  type AttachmentReader,
  interactionAttachment,
  loadInteractionAttachment,
  requiresInteractionAttachment,
} from './attachments';
import { currentLanguage, useTranslation } from './desktop/i18n';

import { Button } from './desktop/ui';
import { ActionInputForm } from './index';
import { isMcpCredentialBinding, McpCredentialBinding } from './mcp-credential-binding';
import { type PlanReviewAttachment, type PlanReviewDraft, PlanReviewPanel } from './plan-review';
import { desktopAskUserForm, type QuestionForm, questionForm } from './question';
import { type QuestionAnswerDraft, Questionnaire, questionDraftKey } from './questionnaire';

export type InteractionAnswer = NonNullable<Interaction['answer']>;
type AnswerHandler = (interaction: Interaction, answer: InteractionAnswer) => void | Promise<void>;
export interface InteractionSubmission {
  readonly phase: 'saved' | 'submitting' | 'accepted' | 'unknown' | 'failed';
  readonly commandId: string;
  readonly error?: string;
}
type InteractionCardProps = {
  interaction: Interaction;
  submission?: InteractionSubmission;
  pendingQuestion?: 'submit' | 'alternative';
  immediateQuestionChoice?: boolean;
  onAnswer?: AnswerHandler;
  onReadAttachment?: AttachmentReader;
  initialQuestionDraft?: QuestionAnswerDraft;
  onQuestionDraftChange?: (draft: QuestionAnswerDraft) => void;
  initialPlanDraft?: PlanReviewDraft;
  onPlanDraftChange?: (draft: PlanReviewDraft) => void;
  completeContent?: string;
  /** Compact tool approvals still verify the complete attachment before enabling answers. */
  compactApproval?: boolean;
  /** The native plan card omits the diagnostic identity disclosure. */
  inlinePlanReview?: boolean;
  planAnswerPaused?: boolean;
  credentialBindingAnswerPaused?: boolean;
  planDocumentTarget?: HTMLElement | null;
  planDocument?: { content?: string; expanded?: boolean };
  onPlanDocumentChange?: (document: { content?: string; expanded?: boolean }) => void;
  renderApproval?: (props: {
    interaction: Interaction;
    disabled: boolean;
    onAnswer?: InteractionCardProps['onAnswer'];
    completeContent?: string;
    submission?: InteractionSubmission;
    attachment?: { phase: 'idle' | 'loading' | 'failed' | 'loaded'; retry?: () => void };
  }) => ReactNode;
};

/** Only public persisted facts cross this component boundary. */
function PlainInteractionCard({
  interaction,
  submission,
  pendingQuestion,
  immediateQuestionChoice,
  onAnswer,
  initialQuestionDraft,
  onQuestionDraftChange,
  initialPlanDraft,
  onPlanDraftChange,
  completeContent,
  inlinePlanReview,
  planAnswerPaused,
  credentialBindingAnswerPaused,
  planDocumentTarget,
  planDocument,
  onPlanDocumentChange,
  planAttachment,
  renderApproval,
  attachment,
}: InteractionCardProps & {
  attachment?: { phase: 'idle' | 'loading' | 'failed' | 'loaded'; retry?: () => void };
  planAttachment?: PlanReviewAttachment;
}) {
  const localize = translator(currentLanguage(), 'interaction');

  const disabled = !onAnswer || interaction.state !== 'pending' || submission !== undefined;
  const mcpCredentialBinding = isMcpCredentialBinding(interaction);
  if (interaction.kind === 'plan_review' && !mcpCredentialBinding)
    return (
      <PlanReviewPanel
        interaction={interaction}
        disabled={disabled || !!planAnswerPaused}
        onAnswer={onAnswer}
        initialDraft={initialPlanDraft}
        onDraftChange={onPlanDraftChange}
        completeContent={completeContent}
        attachment={planAttachment}
        documentTarget={planDocumentTarget}
        documentExpanded={planDocument?.expanded}
        onDocumentExpanded={(expanded) => onPlanDocumentChange?.({ expanded })}
        submission={submission}
        showPlanIdentity={!inlinePlanReview}
      >
        <InteractionMaterials interaction={interaction} />
      </PlanReviewPanel>
    );
  if (interaction.kind === 'approval' && !mcpCredentialBinding && renderApproval)
    return renderApproval({
      interaction,
      disabled,
      onAnswer,
      completeContent,
      submission,
      attachment,
    });
  const request = interaction.request;
  const answerable = interaction.kind === 'question' && !!onAnswer;
  const askUser = answerable && interaction.definitionId === 'ask_user';
  const form = answerable
    ? askUser
      ? desktopAskUserForm(request)
      : questionForm(request)
    : undefined;
  const structuredQuestion = askUser || !!form;
  const approvalOptions = readApprovalOptions(request, interaction);
  return (
    <article
      className={structuredQuestion ? 'answer-interaction question-interaction' : undefined}
      data-answer-interaction={
        interaction.kind === 'question' && !mcpCredentialBinding ? '' : undefined
      }
      aria-label={
        structuredQuestion ? localize('followUpQuestions') : `${interaction.kind} ${interaction.id}`
      }
    >
      {!structuredQuestion && (
        <h3>
          {interaction.kind} · {interaction.state}
        </h3>
      )}
      {!structuredQuestion && <InteractionMaterials interaction={interaction} />}
      {submission &&
        structuredQuestion &&
        (submission.phase === 'unknown' || submission.phase === 'failed') && (
          <p className="question-submission" data-phase={submission.phase} role="status">
            {submission.phase === 'unknown'
              ? localize('answerSubmissionUnconfirmed')
              : localize('answerSubmissionFailed')}
            {submission.error && ` ${submission.error}`}
          </p>
        )}
      {submission && !structuredQuestion && (
        <p role="status">
          {localize('answerCommandAcceptanceDoesNotProveExecution', {
            0: String(submission.phase),
            1: String(submission.commandId),
            2: String(submission.error ? ` · ${submission.error}` : ''),
          })}
        </p>
      )}
      {interaction.kind === 'approval' && !mcpCredentialBinding && (
        <div className="actions">
          {approvalOptions.map((option) => (
            <div key={option.optionId}>
              <Button
                type="button"
                disabled={disabled}
                onClick={() =>
                  onAnswer?.(interaction, {
                    kind: 'approval',
                    decision: 'approve',
                    optionId: option.optionId,
                  })
                }
              >
                {option.presentation.label}
              </Button>
              {option.presentation.details.map((detail, index) => (
                <p key={index}>{detail}</p>
              ))}
            </div>
          ))}
          <Button
            type="button"
            disabled={disabled}
            onClick={() => onAnswer?.(interaction, { kind: 'approval', decision: 'deny' })}
            onKeyDown={(event) => {
              if (!disabled && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                void onAnswer?.(interaction, { kind: 'approval', decision: 'deny' });
              }
            }}
          >
            {localize('deny')}
          </Button>
        </div>
      )}
      {mcpCredentialBinding ? (
        <McpCredentialBinding
          key={`${interaction.id}/${interaction.revision}`}
          interaction={interaction}
          disabled={disabled || !!credentialBindingAnswerPaused}
          onAnswer={onAnswer}
        />
      ) : (
        interaction.kind === 'question' &&
        onAnswer && (
          <QuestionAnswerForm
            key={questionDraftKey(interaction)}
            interaction={interaction}
            disabled={disabled}
            onAnswer={onAnswer}
            pending={
              pendingQuestion ??
              (submission?.phase === 'submitting' || submission?.phase === 'saved'
                ? 'submit'
                : undefined)
            }
            form={form}
            immediateChoice={immediateQuestionChoice}
            initialDraft={initialQuestionDraft}
            onDraftChange={onQuestionDraftChange}
          />
        )
      )}
      {!onAnswer && <p>{localize('readOnly')}</p>}
    </article>
  );
}

function InteractionMaterials({ interaction }: { interaction: Interaction }) {
  const localize = useTranslation('interaction');

  return (
    <>
      <p>
        {localize('sourceSession')} {interaction.sessionId} {localize('presentationSession')}{' '}
        {interaction.presentationSessionId}
      </p>
      <p>
        {localize('ancestry')} {interaction.ancestry.join(' → ')}
      </p>
      <p>
        {interaction.definitionId} · {interaction.definitionVersion} {localize('attempt')}{' '}
        {interaction.attempt}
      </p>
      <p>
        {localize('interaction')} {interaction.id} {localize('revision')} {interaction.revision}
      </p>
      <p>
        {localize('run')} {interaction.runId ?? 'none'} {localize('execution')}{' '}
        {interaction.executionId}
      </p>
      <p>
        {localize('inputDigest')} {interaction.inputDigest} {localize('policyRevision')}{' '}
        {interaction.policyRevision}
      </p>
      <pre>{JSON.stringify(interaction.requiredRefs, null, 2)}</pre>
      <pre>{JSON.stringify(interaction.request, null, 2)}</pre>
      {interaction.acceptedDecisionRevision !== null && (
        <p>
          {localize('acceptedRevision')} {interaction.acceptedDecisionRevision}
        </p>
      )}
      {interaction.answer && <pre>{JSON.stringify(interaction.answer, null, 2)}</pre>}
    </>
  );
}

function QuestionAnswerForm({
  pending,
  form,
  immediateChoice,
  interaction,
  disabled,
  onAnswer,
  initialDraft,
  onDraftChange,
}: {
  interaction: Interaction;
  disabled: boolean;
  onAnswer: (interaction: Interaction, answer: InteractionAnswer) => void | Promise<void>;
  pending?: InteractionCardProps['pendingQuestion'];
  form?: QuestionForm;
  immediateChoice?: boolean;
  initialDraft?: QuestionAnswerDraft;
  onDraftChange?: (draft: QuestionAnswerDraft) => void;
}) {
  const localize = useTranslation('interaction');

  const request = interaction.request;
  const schema =
    request && typeof request === 'object' && !Array.isArray(request) ? request.schema : undefined;
  // Lock synchronously: repeated Enter events in the same React render cannot send twice.
  const busy = useRef(false);
  async function submit(answers: unknown) {
    if (busy.current) return;
    busy.current = true;
    try {
      await onAnswer(interaction, { kind: 'question', answers: answers as Json });
    } finally {
      busy.current = false;
    }
  }
  if (form)
    return (
      <Questionnaire
        pending={pending}
        form={form}
        immediateChoice={immediateChoice}
        initialDraft={initialDraft}
        onDraftChange={onDraftChange}
        disabled={disabled}
        onSubmit={submit}
      />
    );
  if (interaction.definitionId === 'ask_user')
    return (
      <p className="questionnaire-error" role="alert">
        {localize('thisQuestionDoesNotAcceptTextAnswers')}
      </p>
    );
  return (
    <ActionInputForm
      schema={schema}
      disabled={disabled}
      submitLabel={localize('submitAnswer')}
      initialDraft={initialDraft?.kind === 'input' ? initialDraft.input : undefined}
      onDraftChange={(input) => onDraftChange?.({ kind: 'input', input })}
      onSubmit={submit}
    />
  );
}

export function InteractionCard(props: InteractionCardProps) {
  if (requiresInteractionAttachment(props.interaction))
    return <AttachmentInteractionCard {...props} />;
  return PlainInteractionCard(props);
}
function AttachmentInteractionCard(props: Parameters<typeof InteractionCard>[0]) {
  const localize = useTranslation('interaction');

  const [body, setBody] = useState<{ identity: string; text: string; reader: AttachmentReader }>();
  const [phase, setPhase] = useState<'idle' | 'loading' | 'failed' | 'loaded'>('idle');
  const [error, setError] = useState<string>();
  const active = useRef<AbortController | undefined>(undefined);
  const answered = useRef(false);
  let identity: string;
  try {
    identity = interactionAttachment(props.interaction)!.key;
  } catch {
    identity = 'invalid';
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: identity/reader changes revoke the view proof and abort its read
  useEffect(() => {
    setBody(undefined);
    setPhase('idle');
    setError(undefined);
    answered.current = false;
    return () => {
      active.current?.abort();
      active.current = undefined;
    };
  }, [identity, props.onReadAttachment]);
  const verified =
    body?.identity === identity && body.reader === props.onReadAttachment && phase === 'loaded';
  async function load() {
    const reader = props.onReadAttachment;
    if (active.current || !reader || identity === 'invalid') return;
    const controller = new AbortController();
    active.current = controller;
    setPhase('loading');
    setError(undefined);
    try {
      const loaded = await loadInteractionAttachment(props.interaction, reader, controller.signal);
      if (!controller.signal.aborted && active.current === controller) {
        setBody({ identity: loaded.identity, text: loaded.text, reader });
        setPhase('loaded');
        if (props.interaction.kind === 'plan_review')
          props.onPlanDocumentChange?.({ content: loaded.text });
      }
    } catch {
      if (!controller.signal.aborted && active.current === controller) {
        setPhase('failed');
        setError(localize('couldNotVerifyTheCompleteAttachment'));
      }
    } finally {
      if (active.current === controller) active.current = undefined;
    }
  }
  function cancel() {
    active.current?.abort();
    active.current = undefined;
    setPhase('idle');
    setBody(undefined);
  }
  const read = props.onReadAttachment && identity !== 'invalid' ? () => void load() : undefined;
  const compact =
    props.compactApproval &&
    props.interaction.kind === 'approval' &&
    !isMcpCredentialBinding(props.interaction);
  const plan =
    props.interaction.kind === 'plan_review' && !isMcpCredentialBinding(props.interaction);
  // The existing loader validates identity, length, digest and UTF-8 before proof is published.
  // Only the compact approval presentation reads automatically; other forms keep their reader.
  useEffect(() => {
    if (compact && phase === 'idle') read?.();
  });
  const card = PlainInteractionCard({
    ...props,
    completeContent: verified
      ? body.text
      : !props.onAnswer && props.interaction.kind === 'plan_review'
        ? props.planDocument?.content
        : undefined,
    attachment: compact ? { phase, retry: read } : undefined,
    planAttachment: plan ? { phase, read, cancel } : undefined,
    onAnswer:
      verified && props.onAnswer
        ? async (interaction, answer) => {
            if (answered.current) return;
            answered.current = true;
            try {
              await props.onAnswer!(interaction, answer);
            } catch (error) {
              answered.current = false;
              throw error;
            }
          }
        : undefined,
  });
  if (plan) return card;
  if (compact)
    return (
      <section
        className="compact-approval-attachment"
        data-complete-attachment={verified ? 'verified' : undefined}
      >
        {card}
      </section>
    );
  return (
    <section aria-label={localize('completeAttachment')}>
      {card}
      <p role="status">
        {localize('attachment')} {phase}
        {localize('verifyAllContentBeforeSubmittingApproval')}
      </p>
      {identity === 'invalid' && <p>{localize('attachmentIdentityUnavailable')}</p>}
      {!props.onReadAttachment && <p>{localize('fullAttachmentReaderUnavailable')}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <Button type="button" disabled={!read || phase === 'loading'} onClick={read}>
          {localize('loadCompleteAttachment')}
        </Button>
        {phase === 'loading' && (
          <Button type="button" onClick={cancel}>
            {localize('cancelLoading')}
          </Button>
        )}
      </div>
      {verified && <pre data-complete-attachment="verified">{body.text}</pre>}
    </section>
  );
}
