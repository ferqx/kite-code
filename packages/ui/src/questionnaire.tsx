import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  InformationCircleIcon,
  MessageCircleQuestionMarkIcon,
  PencilEdit01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { Interaction, Json } from '@kite-ai/client';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { AnswerChoices, useAnswerSubmission } from './answer-form';
import { Button } from './desktop/components/ui/button';
import { ButtonSpinner } from './desktop/components/ui/spinner';
import { Textarea } from './desktop/components/ui/textarea';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from './desktop/components/ui/tooltip';
import { useTranslation } from './desktop/i18n';

import type { ActionInputDraft } from './index';
import {
  type QuestionFieldDraft,
  type QuestionForm,
  questionFieldValue,
  questionLengthError,
  questionValues,
  toggleQuestionChoice,
} from './question';

export type QuestionAnswerDraft =
  | { kind: 'questionnaire'; step: number; fields: QuestionFieldDraft[] }
  | { kind: 'input'; input: ActionInputDraft };

/** A reconnect does not create another question; a changed original request does. */
export function questionDraftKey(card: Interaction): string {
  return JSON.stringify([
    card.originStoreId,
    card.sessionId,
    card.presentationSessionId,
    card.id,
    card.revision,
    card.inputDigest,
  ]);
}

function ChoiceInformation({ title, description }: { title: string; description: string }) {
  const localize = useTranslation('interaction');

  const id = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <span className="questionnaire-information">
      <Button
        className="questionnaire-info-button"
        variant="ghost"
        size="icon-xs"
        type="button"
        aria-label={localize('about', { 0: String(title) })}
        aria-describedby={hovered || focused ? id : undefined}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5" />
          <path
            d="M12 11v6m0-10v.01"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </Button>
      {(hovered || focused) && (
        <span id={id} role="tooltip" className="questionnaire-tooltip">
          <strong>{title}</strong>
          <span>{description}</span>
        </span>
      )}
    </span>
  );
}

/** Shared question header. Browsing never submits the surrounding form. */
export function QuestionNavigation({
  index,
  count,
  onPrevious,
  onNext,
  pendingQuestions = false,
}: {
  index: number;
  count: number;
  onPrevious?: () => void;
  onNext?: () => void;
  pendingQuestions?: boolean | 'groups';
}) {
  const localize = useTranslation('interaction');
  const groups = pendingQuestions === 'groups';
  return (
    <nav
      className="questionnaire-progress"
      aria-label={localize(groups ? 'questionnaire' : 'questionNavigation')}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={localize(groups ? 'previousQuestionGroup' : 'previous')}
        disabled={!onPrevious}
        onClick={onPrevious}
      >
        <HugeiconsIcon icon={ArrowLeft01Icon} aria-hidden="true" />
      </Button>
      <span
        role="status"
        aria-atomic="true"
        aria-label={
          pendingQuestions === true ? localize('remainingQuestionCount', { count }) : undefined
        }
      >
        {index + 1}/{count}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={localize(groups ? 'nextQuestionGroup' : pendingQuestions ? 'next' : 'viewNext')}
        disabled={!onNext}
        onClick={onNext}
      >
        <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" />
      </Button>
    </nav>
  );
}

export function Questionnaire({
  form,
  immediateChoice,
  initialDraft,
  onDraftChange,
  disabled,
  onSubmit,
  pending,
}: {
  form: QuestionForm;
  immediateChoice?: boolean;
  initialDraft?: QuestionAnswerDraft;
  onDraftChange?: (draft: QuestionAnswerDraft) => void;
  disabled: boolean;
  pending?: 'submit' | 'alternative';
  onSubmit: (answers: Json) => void | Promise<void>;
}) {
  const localize = useTranslation('interaction');

  const [draft, setDraft] = useState<Extract<QuestionAnswerDraft, { kind: 'questionnaire' }>>(() =>
    initialDraft?.kind === 'questionnaire'
      ? initialDraft
      : {
          kind: 'questionnaire' as const,
          step: 0,
          fields: form.fields.map(() => ({ text: '' })),
        },
  );
  const current = useRef(draft);
  const { busy, submitting, error, send } = useAnswerSubmission(
    disabled || !!pending,
    onSubmit,
    (cause) =>
      cause instanceof Error ? cause.message : localize('questionnaireAnswerSubmissionFailed'),
  );
  const [alternative, setAlternative] = useState(false);
  const action = pending ?? (submitting ? (alternative ? 'alternative' : 'submit') : undefined);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!action) return;
    const timer = setTimeout(() => setLoading(true), 500);
    return () => {
      clearTimeout(timer);
      setLoading(false);
    };
  }, [action]);
  const formId = useId();
  const focusQuestion = useRef(false);
  const focusFreeAnswer = useRef(false);
  const freeAnswer = useRef<HTMLTextAreaElement>(null);

  function change(next: typeof draft) {
    current.current = next;
    setDraft(next);
    onDraftChange?.(next);
  }
  function goToStep(step: number) {
    if (
      disabled ||
      action ||
      busy.current ||
      step === current.current.step ||
      step < 0 ||
      step >= form.fields.length
    )
      return;
    focusQuestion.current = true;
    change({ ...current.current, step });
  }
  function edit(next: QuestionFieldDraft) {
    change({
      ...current.current,
      fields: current.current.fields.map((field, index) =>
        index === current.current.step ? next : field,
      ),
    });
  }
  function fieldsForAnswer(value: typeof draft) {
    return value.fields.map((field, index) => {
      const spec = form.fields[index]!;
      if (spec.required) return field;
      return {
        ...field,
        skipped:
          field.selected === undefined &&
          !field.selectedChoices?.length &&
          (spec.textWithChoices || !field.text.trim()),
      };
    });
  }
  const remaining = fieldsForAnswer(draft).filter(
    (value, index) => !questionFieldValue(form.fields[index]!, value),
  ).length;
  const count = form.fields.length;
  const multiStep = count > 1;
  const lastStep = draft.step === count - 1;
  const field = form.fields[draft.step]!;
  const saved = draft.fields[draft.step]!;
  const skipped = field.skipWithNull && saved.skipped;
  function visibleInput(input: QuestionFieldDraft): QuestionFieldDraft {
    return input.skipped ? { text: '' } : input;
  }
  const input = visibleInput(saved);
  const hasChoices = field.choices.length > 0;
  const choiceCommits = immediateChoice && !multiStep && hasChoices && !field.multiple;
  const textLabel = hasChoices ? localize('customInput') : localize('freeResponse');
  const customSelected = input.selected === field.choices.length;
  const lengthError = input.text ? questionLengthError(field, input.text) : undefined;
  const selectedCount = (input.selectedChoices?.length ?? 0) + Number(customSelected);
  const editor = field.text && (!hasChoices || customSelected) && (
    <Textarea
      id={`${formId}-text`}
      aria-label={textLabel}
      aria-invalid={lengthError ? true : undefined}
      placeholder={hasChoices ? textLabel : localize('enterAnswer')}
      rows={1}
      value={input.text}
      ref={(element) => {
        freeAnswer.current = element;
        if (!element || !focusFreeAnswer.current) return;
        focusFreeAnswer.current = false;
        element.focus();
      }}
      onInput={(event) => edit({ ...input, text: event.currentTarget.value })}
    />
  );
  function choose(selected: number) {
    if (disabled || action || busy.current) return;
    const answer = visibleInput(current.current.fields[current.current.step]!);
    edit(
      field.multiple
        ? {
            ...answer,
            selected: field.textWithChoices ? answer.selected : undefined,
            selectedChoices: toggleQuestionChoice(answer.selectedChoices, selected),
          }
        : { ...answer, selected },
    );
    if (choiceCommits) {
      const value = questionValues(form, fieldsForAnswer(current.current));
      if (value) {
        setAlternative(false);
        void send(value.value as Json);
      }
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled || pending || busy.current || current.current.step !== form.fields.length - 1)
      return;
    const answer = questionValues(form, fieldsForAnswer(current.current));
    if (answer) {
      setAlternative(false);
      await send(answer.value as Json);
    }
  }
  const grouped = multiStep && form.fields.every((item) => item.skipWithNull);
  function heading(step: number) {
    const field = form.fields[step]!;
    const title = field.title ?? form.title ?? localize('answerQuestions');
    const questionTitle = field.multiple
      ? title.replace(/\s*[（(]\s*可?多选\s*[）)]\s*[：:。.]?\s*$/u, '') || title
      : title;
    return (
      <h3
        id={`${formId}-question-${step}`}
        tabIndex={-1}
        ref={(element) => {
          if (!element || step !== draft.step || !focusQuestion.current) return;
          focusQuestion.current = false;
          element.focus();
        }}
      >
        {questionTitle}
      </h3>
    );
  }
  function choices(step: number) {
    const field = form.fields[step]!;
    const input = visibleInput(draft.fields[step]!);
    const hasChoices = field.choices.length > 0;
    const customSelected = input.selected === field.choices.length;
    const formTitle = field.title && form.title !== field.title ? form.title : undefined;
    return (
      (hasChoices || formTitle || form.description || field.description) && (
        <div className="questionnaire-content" key={step}>
          <fieldset
            aria-labelledby={`${formId}-question-${step}`}
            disabled={disabled || !!action || step !== draft.step}
          >
            {formTitle && <p className="questionnaire-description">{formTitle}</p>}
            {form.description && <p className="questionnaire-description">{form.description}</p>}
            {field.description && <p className="questionnaire-description">{field.description}</p>}
            {hasChoices && (
              <AnswerChoices
                name={`${formId}-${step}`}
                choices={field.choices}
                renderDescription={(title, description) => (
                  <TooltipProvider delayDuration={200}>
                    <Tooltip>
                      <TooltipTrigger
                        type="button"
                        className="questionnaire-choice-info"
                        aria-label={localize('about', { 0: String(title) })}
                      >
                        <HugeiconsIcon icon={InformationCircleIcon} size={15} aria-hidden="true" />
                      </TooltipTrigger>
                      <TooltipContent
                        className="kite-client questionnaire-choice-tooltip"
                        sideOffset={6}
                        collisionPadding={8}
                      >
                        {description}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}
                selected={input.selected}
                multiple={field.multiple}
                selectedChoices={
                  customSelected && !field.textWithChoices ? undefined : input.selectedChoices
                }
                onSelect={choose}
                onReselect={choiceCommits ? choose : undefined}
              />
            )}
          </fieldset>
        </div>
      )
    );
  }
  const cancel = form.alternative?.title === 'Cancel answering';
  return (
    <form className="questionnaire" aria-label={localize('questionnaire')} onSubmit={submit}>
      <header className="questionnaire-header">
        <span className="questionnaire-caption">
          <HugeiconsIcon icon={MessageCircleQuestionMarkIcon} size={15} aria-hidden="true" />
          {localize('question')}
        </span>
        {!grouped && heading(draft.step)}
        {hasChoices && (
          <span className="questionnaire-type">
            {field.multiple ? (
              selectedCount ? (
                <>
                  {localize('multipleChoices')}{' '}
                  <span className="questionnaire-count-label">{localize('selected')} </span>
                  {selectedCount}
                </>
              ) : (
                localize('questionnaireMultipleChoices')
              )
            ) : (
              localize('singleChoice')
            )}
          </span>
        )}
        {multiStep && (
          <QuestionNavigation
            index={draft.step}
            count={count}
            onPrevious={
              disabled || action || draft.step === 0
                ? undefined
                : () => goToStep(current.current.step - 1)
            }
            onNext={
              disabled || action || lastStep ? undefined : () => goToStep(current.current.step + 1)
            }
          />
        )}
      </header>
      {grouped ? (
        <div className="questionnaire-pages">
          {form.fields.map((item, step) => (
            <div
              key={item.key}
              inert={step !== draft.step}
              aria-hidden={step !== draft.step || undefined}
            >
              {heading(step)}
              {choices(step)}
            </div>
          ))}
        </div>
      ) : (
        choices(draft.step)
      )}
      <footer className="questionnaire-actions">
        {field.text && (
          <fieldset
            key={draft.step}
            className="questionnaire-reply"
            aria-labelledby={`${formId}-question-${draft.step}`}
            disabled={disabled || !!action}
          >
            <div
              className={
                hasChoices
                  ? 'questionnaire-choice questionnaire-custom-choice'
                  : 'questionnaire-text-answer'
              }
              data-selected={hasChoices ? customSelected : undefined}
            >
              <HugeiconsIcon icon={PencilEdit01Icon} size={16} aria-hidden="true" />
              {hasChoices && (
                <label className="questionnaire-custom-label">
                  <input
                    type={field.textWithChoices ? 'checkbox' : 'radio'}
                    name={`${formId}-${draft.step}`}
                    aria-label={textLabel}
                    checked={customSelected}
                    onClick={(event) => {
                      // Keep keyboard focus on the native choice control.
                      if (event.detail === 0 || !event.currentTarget.checked) return;
                      if (freeAnswer.current) freeAnswer.current.focus();
                      else focusFreeAnswer.current = true;
                    }}
                    onChange={(event) => {
                      const answer = visibleInput(current.current.fields[current.current.step]!);
                      edit({
                        ...answer,
                        selected: event.currentTarget.checked ? field.choices.length : undefined,
                        selectedChoices: field.textWithChoices ? answer.selectedChoices : undefined,
                      });
                    }}
                  />
                  {!customSelected && (
                    <span className="questionnaire-choice-title">{textLabel}</span>
                  )}
                </label>
              )}
              {editor}
            </div>
          </fieldset>
        )}
        {field.skipWithNull ? (
          <Button
            className="questionnaire-cancel"
            variant="ghost"
            size="sm"
            type="button"
            disabled={disabled || !!action}
            aria-pressed={!!skipped}
            onClick={() => {
              edit({ ...saved, skipped: !skipped });
              if (!skipped && !lastStep) goToStep(draft.step + 1);
            }}
          >
            {localize(skipped ? 'skipped' : 'skip')}
          </Button>
        ) : (
          form.alternative && (
            <div className="questionnaire-alternative">
              <Button
                className="questionnaire-cancel"
                variant="ghost"
                size="sm"
                type="button"
                disabled={disabled || !!action}
                title={
                  cancel ? localize('skipQuestionsAndContinueTask') : form.alternative.description
                }
                onClick={() => {
                  setAlternative(true);
                  void send(form.alternative!.value as Json);
                }}
              >
                <ButtonSpinner active={loading && action === 'alternative'} />
                <span className="button-label">
                  {cancel ? localize('skip') : form.alternative.title}
                </span>
              </Button>
              {!cancel && form.alternative.description && (
                <ChoiceInformation
                  title={form.alternative.title}
                  description={form.alternative.description}
                />
              )}
            </div>
          )
        )}
        <div className="questionnaire-navigation">
          {!lastStep ? (
            <Button
              key="next-question"
              title={localize('next')}
              size="sm"
              type="button"
              disabled={disabled || !!action}
              onClick={() => goToStep(current.current.step + 1)}
            >
              <HugeiconsIcon icon={ArrowRight01Icon} aria-hidden="true" />
              <span className="sr-only">{localize('next')}</span>
            </Button>
          ) : !choiceCommits || customSelected ? (
            <Button
              key="submit-questionnaire"
              title={localize('submitAnswer')}
              size="sm"
              type="submit"
              disabled={disabled || !!action || remaining > 0}
            >
              <ButtonSpinner active={loading && action === 'submit'} />
              <span className="button-label">{localize('submitAnswer')}</span>
            </Button>
          ) : null}
        </div>
      </footer>
      {error && (
        <p className="questionnaire-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
