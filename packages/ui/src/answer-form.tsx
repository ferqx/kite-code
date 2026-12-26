import { type ReactNode, useRef, useState } from 'react';
import { useTranslation } from './desktop/i18n';

export function AnswerChoices({
  name,
  choices,
  selected,
  multiple = false,
  selectedChoices,
  renderDescription,
  onSelect,
  onReselect,
}: {
  name: string;
  choices: readonly { title: string; description?: string; recommended?: boolean }[];
  selected?: number;
  multiple?: boolean;
  renderDescription?: (title: string, description: string) => ReactNode;
  selectedChoices?: readonly number[];
  onSelect: (index: number) => void;
  onReselect?: (index: number) => void;
}) {
  const localize = useTranslation('interaction');

  return (
    <div className="questionnaire-choices">
      {choices.map(({ title, description, recommended }, index) => {
        const label = recommended ? localize('recommended', { 0: String(title) }) : title;
        const descriptionId = `${name}-choice-${index}`;
        const Row = renderDescription ? 'div' : 'label';
        const Title = renderDescription ? 'label' : 'span';
        const inputId = `${descriptionId}-input`;
        const checked = multiple ? selectedChoices?.includes(index) === true : selected === index;
        return (
          <Row className="questionnaire-choice" data-selected={checked} key={index}>
            <input
              type={multiple ? 'checkbox' : 'radio'}
              id={inputId}
              name={name}
              value={index}
              aria-label={label}
              aria-describedby={description ? descriptionId : undefined}
              checked={checked}
              onKeyDown={
                onReselect
                  ? (event) => {
                      // In immediate mode, navigating the options is not an answer.
                      if (event.key === 'Enter' || (event.key === ' ' && event.repeat)) {
                        event.preventDefault();
                        if (event.key === 'Enter' && !event.repeat) event.currentTarget.click();
                        return;
                      }
                      const backwards = ['ArrowUp', 'ArrowLeft'].includes(event.key);
                      if (!backwards && !['ArrowDown', 'ArrowRight'].includes(event.key)) return;
                      const options = event.currentTarget
                        .closest('.questionnaire-choices')
                        ?.querySelectorAll<HTMLInputElement>('input[type="radio"]');
                      if (!options?.length) return;
                      event.preventDefault();
                      options[
                        (index + options.length + (backwards ? -1 : 1)) % options.length
                      ]?.focus();
                    }
                  : undefined
              }
              onChange={() => onSelect(index)}
              onClick={checked && !multiple && onReselect ? () => onReselect(index) : undefined}
            />
            <span className="questionnaire-choice-copy">
              <Title
                className="questionnaire-choice-title"
                htmlFor={renderDescription ? inputId : undefined}
              >
                <span>{label}</span>
              </Title>
              {description && renderDescription?.(label, description)}
              {description && (
                <span
                  className="questionnaire-choice-description"
                  hidden={!!renderDescription}
                  id={descriptionId}
                >
                  {description}
                </span>
              )}
            </span>
          </Row>
        );
      })}
    </div>
  );
}

export function useAnswerSubmission<Answer>(
  disabled: boolean,
  onSubmit: (answer: Answer) => void | Promise<void>,
  errorText: (error: unknown) => string,
) {
  const busy = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  async function send(answer: Answer) {
    if (disabled || busy.current) return;
    busy.current = true;
    setSubmitting(true);
    setError(undefined);
    try {
      await onSubmit(answer);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }
  return { busy, submitting, error, send };
}
