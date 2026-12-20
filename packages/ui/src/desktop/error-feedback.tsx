import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';

type ErrorReporter = (message: string) => void;

/** The host owns presentation, lifetime and scope for errors and removal results. */
export const ErrorFeedbackContext = createContext<ErrorReporter | undefined>(undefined);

function createFeedbackSource() {
  let current: ErrorReporter | undefined;
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(report: ErrorReporter) {
      if (report === current) return;
      current = report;
      for (const listener of listeners) listener();
    },
  };
}

const FeedbackSourceContext = createContext<ReturnType<typeof createFeedbackSource> | undefined>(
  undefined,
);
const noSubscription = () => () => {};
const noReporter = () => undefined;

/** A window-wide fallback for controls without their own handler or local provider. */
export function CommittedErrorFeedback({
  report,
  children,
}: {
  report: ErrorReporter;
  children: ReactNode;
}) {
  const [source] = useState(createFeedbackSource);
  // A suspended or abandoned render must never change an existing operation's reporter.
  useLayoutEffect(() => source.publish(report), [source, report]);
  return <FeedbackSourceContext value={source}>{children}</FeedbackSourceContext>;
}

export function useToastFeedback(onError?: ErrorReporter) {
  const inherited = useContext(ErrorFeedbackContext);
  const source = useContext(FeedbackSourceContext);
  const local = onError ?? inherited;
  const fallback = local ? undefined : source;
  const read = fallback?.read ?? noReporter;
  const committed = useSyncExternalStore(fallback?.subscribe ?? noSubscription, read, read);
  return local ?? committed;
}

export const useErrorFeedback = useToastFeedback;

/** Event-only consumers can capture the committed reporter without subscribing every row. */
export function useReadErrorFeedback() {
  const local = useContext(ErrorFeedbackContext);
  const source = useContext(FeedbackSourceContext);
  return () => local ?? source?.read();
}
