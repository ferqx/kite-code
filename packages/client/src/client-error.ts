import type * as API from './generated/api';

export class ClientError extends Error {
  readonly code: string;
  readonly status: number | undefined;
  readonly problem: API.Problem | undefined;
  constructor(code: string, message = code, status?: number, problem?: API.Problem) {
    super(message);
    this.code = code;
    this.status = status;
    this.problem = problem;
  }
}
