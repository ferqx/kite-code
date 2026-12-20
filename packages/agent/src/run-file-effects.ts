import { AsyncLocalStorage } from 'node:async_hooks';
import type { ModelBodyPart } from './model-body/parts';
import type { DecodedModelOutput, ModelOutputReference } from './model-output';
import type { ArtifactReference } from './storage/types';

/** Only the admitted ArtifactStore constructs these physical storage operations. */
export type RunFileEffect =
  | {
      kind: 'read-artifact';
      profilePath: string;
      hash: string;
      size: string;
      parts?: readonly ModelBodyPart[];
    }
  | { kind: 'publish-artifact'; profilePath: string; content: Uint8Array }
  | {
      kind: 'read-model-output';
      profilePath: string;
      output: ModelOutputReference;
      candidates: readonly ArtifactReference[];
    }
  | {
      kind: 'publish-model-body';
      compress?: boolean;
      profilePath: string;
      content: Uint8Array;
      images: readonly string[];
    };

type PublishedBytes = { hash: string; size: string; parts?: readonly ModelBodyPart[] };
export type RunFileEffectResult<T extends RunFileEffect> = T extends { kind: 'read-artifact' }
  ? Uint8Array
  : T extends { kind: 'read-model-output' }
    ? DecodedModelOutput
    : PublishedBytes;

export type RunFileExecutor = <T extends RunFileEffect>(
  work: T,
  signal?: AbortSignal,
) => Promise<RunFileEffectResult<T>>;

/** Nested Runs establish their own owner. Background continuations cannot reopen a closed Run. */
export const runFileEffects = new AsyncLocalStorage<() => RunFileExecutor | undefined>();
