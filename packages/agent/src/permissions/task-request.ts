import { createHash } from 'node:crypto';
import type { AuthorizationRequest, Json } from '../extensions';
import {
  defaultTaskRoleId,
  defaultTaskRoles,
  type TrustedTaskRole,
} from '../extensions/task/roles';
import { canonicalJson } from '../json';
import type { CapabilityDescription } from './index';

/** Refines requests routed by the host from its registered builtin Task extension. */
export function createDefaultTaskRequestClassifier(selectedRoles: readonly TrustedTaskRole[]) {
  const roles = structuredClone(selectedRoles).filter((selected) =>
    defaultTaskRoles.some(
      (trusted) =>
        canonicalJson(selected as unknown as Json) === canonicalJson(trusted as unknown as Json),
    ),
  );
  return (request: AuthorizationRequest): Partial<CapabilityDescription> | undefined => {
    if (request.definitionVersion !== '1') return;
    if (request.kind === 'tool' && request.definitionId === 'task.message')
      return { effects: ['record_write'], safeRead: false, internalRecordOnly: true };

    const input = request.input;
    const role =
      request.kind === 'tool' &&
      request.definitionId === 'task.spawn' &&
      input &&
      typeof input === 'object' &&
      !Array.isArray(input)
        ? typeof input.preset === 'string'
          ? input.preset
          : defaultTaskRoleId
        : request.kind === 'job' && request.definitionId.startsWith('agent/')
          ? request.definitionId.slice('agent/'.length)
          : undefined;
    if (!roles.some((selected) => selected.id === role)) return undefined;
    return {
      revision: `builtin.task.internal:${createHash('sha256')
        .update(
          canonicalJson({
            roles: roles as unknown as Json,
            kind: request.kind,
            definitionId: request.definitionId,
            definitionVersion: request.definitionVersion,
            input,
          }),
        )
        .digest('hex')}`,
      effects: ['record_write'],
      safeRead: false,
      internalRecordOnly: true,
    };
  };
}
