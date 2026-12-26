import type { Interaction, Message } from '@kite-ai/client';
import type { Message as DesktopMessage } from '@kite-ai/ui/desktop';
import { displayText } from '@kite-ai/ui/desktop/messages';

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function answerText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return strings(value).join(', ');
  const input = record(value);
  if (typeof input?.text === 'string')
    return [...strings(input.choices), input.text].filter(Boolean).join('\n');
  return '';
}

function questionText(title: string): string {
  return (
    title
      .trimEnd()
      .replace(/[:：]$/u, '')
      .trimEnd() || title
  );
}

function questionsFromToolCall(reply: Message, runId: string | null, history: readonly Message[]) {
  const execution = reply.sourceIds?.[1];
  if (!execution || !runId) return [];
  const source = history.filter(
    (message) =>
      message.sessionId === reply.sessionId &&
      message.runId === runId &&
      message.role === 'tool' &&
      !message.originMessage &&
      message.sourceIds?.length === 1 &&
      message.sourceIds[0] === execution,
  );
  const toolCallId = source.length === 1 ? source[0]?.toolCallId : undefined;
  if (!toolCallId) return [];
  const calls = history
    .filter(
      (message) =>
        message.sessionId === reply.sessionId &&
        message.runId === runId &&
        message.role === 'assistant' &&
        !message.originMessage,
    )
    .flatMap((message) => message.toolCalls ?? [])
    .filter((call) => call.id === toolCallId && call.name === 'ask_user');
  if (calls.length !== 1) return [];
  try {
    const questions = record(JSON.parse(calls[0]!.arguments))?.questions;
    if (!Array.isArray(questions)) return [];
    return questions.flatMap((row) => {
      const question = record(row)?.question;
      return typeof question === 'string' && question ? [question] : [];
    });
  } catch {
    return [];
  }
}

/** Render an ask_user reply without changing its persisted Model input. */
export function nativeAskReplyRows(
  message: Message,
  interactions: readonly Interaction[] = [],
  history: readonly Message[] = [],
): DesktopMessage['askReply'] {
  if (message.role !== 'user' || message.inputKind !== 'interaction.answer' || message.deferredText)
    return;
  let reply: Record<string, unknown> | undefined;
  try {
    reply = record(JSON.parse(message.content));
  } catch {
    return;
  }
  if (reply?.kind !== 'ask_user.reply' || typeof reply.interactionId !== 'string') return;
  const interactionId = reply.interactionId;
  // New replies can arrive in a different Run. The answer command and original
  // execution identify this reply; the receiving Run never identifies its card.
  const recordedOrigin = reply.originRunId;
  const late = recordedOrigin !== undefined;
  if (
    late &&
    (typeof recordedOrigin !== 'string' ||
      !recordedOrigin ||
      !message.runId ||
      message.originMessage ||
      !message.originCommandId ||
      message.sourceIds?.length !== 2 ||
      message.sourceIds[0] !== message.originCommandId ||
      !message.sourceIds[1])
  )
    return;
  const originRunId = typeof recordedOrigin === 'string' ? recordedOrigin : message.runId;
  const fallbackQuestion = displayText('activity', 'followUpQuestion');
  if (reply.status === 'declined_to_answer') {
    const card = interactions.find(
      (card) =>
        card.id === interactionId &&
        card.kind === 'question' &&
        card.definitionId === 'ask_user' &&
        card.executionId === message.sourceIds?.[1] &&
        card.sessionId === message.sessionId &&
        card.runId === originRunId &&
        (!late || card.presentationSessionId === message.sessionId) &&
        card.state === 'answered' &&
        card.answer?.kind === 'question' &&
        card.answer.answers === null,
    );
    const schema = record(record(card?.request)?.schema);
    const variants = Array.isArray(schema?.oneOf) ? schema.oneOf : [];
    const shape = variants.map(record).find((variant) => variant?.type === 'object');
    const questions = Object.values(record(shape?.properties) ?? {}).flatMap((row) => {
      const title = record(row)?.title;
      return typeof title === 'string' && title ? [title] : [];
    });
    const persistedTitles =
      late && Array.isArray(reply.questions)
        ? reply.questions.flatMap((row) => {
            const title = record(row)?.question;
            return typeof title === 'string' && title ? [title] : [];
          })
        : [];
    const titles = questions.length
      ? questions
      : persistedTitles.length
        ? persistedTitles
        : questionsFromToolCall(message, originRunId, history);
    return (titles.length ? titles : [fallbackQuestion]).map((question) => ({
      question: questionText(question),
      answer: displayText('interaction', 'skipped'),
    }));
  }
  if (reply.status !== 'answered') return;
  const questions = (Array.isArray(reply.questions) ? reply.questions : []).flatMap((value) => {
    const row = record(value);
    return typeof row?.question === 'string'
      ? [{ question: questionText(row.question), answer: answerText(row.answer) }]
      : [];
  });
  return questions.length
    ? questions
    : [{ question: fallbackQuestion, answer: answerText(reply.answers) }];
}

export function nativeAskReplyText(rows: NonNullable<DesktopMessage['askReply']>) {
  return rows.map(({ question, answer }) => `${question}\n${answer}`).join('\n\n');
}
