import { ClientError } from './client-error';
import type { Responses } from './decode';
import * as validators from './snapshot-validators';

export function decodeSnapshot<K extends keyof typeof validators>(
  name: K,
  value: unknown,
): Responses[K] {
  if (!validators[name](value))
    throw new ClientError('invalid_response', `Invalid ${name} response.`);
  return value as Responses[K];
}
