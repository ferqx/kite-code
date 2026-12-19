import type { LoopContext, LoopDecision, ToolFailureStreak } from './loop';

export type LoopFault =
  | { reference: number }
  | { message: string; code?: string; errors?: LoopFault[]; cause?: LoopFault };

export type LoopEffect =
  | { kind: 'model'; streak?: ToolFailureStreak; continuation?: string; resume?: true }
  | { kind: 'prepare' }
  | { kind: 'begin'; batch: number }
  | { kind: 'restore'; callId: string }
  | { kind: 'tool'; callId: string; batch: number }
  | { kind: 'complete'; callId: string; batch: number }
  | { kind: 'settled'; callId: string; batch: number }
  | { kind: 'finish'; batch: number };

type ResponseCheckpoint = Extract<LoopContext['checkpoint'], { kind: 'response' }>;

export type LoopCommand =
  | {
      kind: 'run';
      sessionId: string;
      runId: string;
      streak?: ToolFailureStreak;
      checkpoint?:
        | { kind: 'model' }
        | (Omit<ResponseCheckpoint, 'response'> & { response: LoopDecision });
    }
  | { kind: 'result'; id: number; value?: unknown; failure?: LoopFault }
  | { kind: 'stop'; reason: LoopFault }
  | { kind: 'cancel-batch'; batch: number; reason: LoopFault };

export type LoopEvent =
  | { kind: 'effect'; id: number; effect: LoopEffect }
  | { kind: 'cancel-batch'; batch: number; reason: LoopFault }
  | { kind: 'done'; streak?: ToolFailureStreak; failure?: LoopFault };
