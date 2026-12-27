import { ToolGlyphIcon, useConversationReadActive } from '@kite-ai/ui/desktop';
import { useTranslation } from '@kite-ai/ui/desktop/messages';
import { createContext, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

type Generation = {
  phase: 'waiting' | 'running' | 'stopping' | 'unconfirmed' | 'finishing';
  observedAt?: number;
};
type Result = {
  phase: 'complete';
  observedAt?: undefined;
  dimensions: { width: number; height: number };
  children: ReactNode;
};

// Image generation is a single request. Ease towards completion without
// predicting a deadline or ever reporting success from a timer.
export function estimatedImageProgress(elapsedMs: number) {
  const remaining = 100 / (1 + Math.max(0, elapsedMs) / 90_000) ** 2;
  return Math.min(99, Math.max(1, Math.round(100 - remaining)));
}

function ImageGenerationProgress({
  phase,
  observedAt,
  revealing,
}: Pick<Generation | Result, 'phase' | 'observedAt'> & { revealing: boolean }) {
  const uiText = useTranslation('activity');

  const active = useConversationReadActive();
  const element = useRef<HTMLDivElement>(null);
  const [estimate, setEstimate] = useState(() =>
    observedAt === undefined ? 1 : estimatedImageProgress(performance.now() - observedAt),
  );
  const running = phase === 'running' && active;
  useEffect(() => {
    if (!running || observedAt === undefined) return;
    const owner = element.current!.ownerDocument;
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      if (owner.hidden) return;
      const progress = estimatedImageProgress(performance.now() - observedAt);
      setEstimate(progress);
      if (progress < 99) timer = setTimeout(update, 500);
    };
    update();
    owner.addEventListener('visibilitychange', update);
    return () => {
      clearTimeout(timer);
      owner.removeEventListener('visibilitychange', update);
    };
  }, [running, observedAt]);

  const status =
    phase === 'stopping'
      ? uiText('stopping')
      : phase === 'unconfirmed'
        ? uiText('waitingForConfirmation')
        : undefined;
  const waiting = phase === 'waiting';
  const percent = phase === 'complete' ? 100 : waiting ? 0 : estimate;
  const estimated = percent > 0 && percent < 100;
  const label =
    status ??
    (phase === 'complete'
      ? uiText('imageGeneratedLoadingPreview')
      : waiting
        ? uiText('awaitingImageGeneration')
        : uiText('generatingImage'));
  const description =
    status ?? (estimated ? uiText('aboutBasedOnWaitTime', [percent]) : `${percent}%`);
  return (
    <div
      className="image-generation-progress"
      ref={element}
      data-paused={!!status || !active || undefined}
      aria-hidden={revealing || undefined}
      role="progressbar"
      aria-label={label}
      aria-valuenow={status ? undefined : percent}
      aria-valuetext={description}
      title={status ?? `${label} · ${description}`}
    >
      <span className="image-generation-badge">
        <ToolGlyphIcon kind="generate" moving={running} />
        {status ?? (
          <>
            {estimated && <small>{uiText('generatedImageAbout')}</small>}
            {percent}%
          </>
        )}
      </span>
    </div>
  );
}

// A cold receipt opens at its known size. A live card keeps its own footprint
// until the thumbnail has pixels to show, or the reader offers a retry.
export const GeneratedImagePreviewSettled = createContext<((loaded: boolean) => void) | undefined>(
  undefined,
);

export function NativeGeneratedImage(props: Generation | Result) {
  const [stage, setStage] = useState<'waiting' | 'revealing' | 'ready'>(
    props.phase === 'complete' ? 'ready' : 'waiting',
  );
  const reveal = useCallback((loaded: boolean) => {
    const animate =
      loaded && window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches;
    setStage((previous) => (previous === 'waiting' && animate ? 'revealing' : 'ready'));
  }, []);
  const pending = props.phase !== 'complete' || stage === 'waiting';
  const revealing = stage === 'revealing';
  const dimensions = !pending && props.phase === 'complete' ? props.dimensions : undefined;
  return (
    <div
      className="generated-image"
      data-pending={pending || undefined}
      data-revealing={revealing || undefined}
      onAnimationEnd={(event) => {
        if (event.animationName === 'generated-image-in') setStage('ready');
      }}
      style={{
        width: dimensions ? Math.min(268, (268 * dimensions.width) / dimensions.height) : 268,
        aspectRatio: dimensions ? `${dimensions.width} / ${dimensions.height}` : '1 / 1',
      }}
    >
      {props.phase === 'complete' && (
        <GeneratedImagePreviewSettled.Provider value={reveal}>
          {props.children}
        </GeneratedImagePreviewSettled.Provider>
      )}
      {(pending || revealing) && (
        <ImageGenerationProgress
          phase={props.phase}
          observedAt={props.observedAt}
          revealing={revealing}
        />
      )}
    </div>
  );
}
