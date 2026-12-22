import Ajv2020 from 'ajv/dist/2020';
import { z } from 'zod';

function allowFutureFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(allowFutureFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === 'additionalProperties' && item === false ? true : allowFutureFields(item),
    ]),
  );
}
export function createValidatorCompiler() {
  const validatorCompiler = new Ajv2020({
    strict: false,
    strictNumbers: true,
    allErrors: false,
    removeAdditional: false,
    code: { source: true, esm: true },
  });
  validatorCompiler.addFormat('uuid', z.regexes.uuid());
  return validatorCompiler;
}
const strictResponses = new Set([
  'WorkspaceRemoval',
  'HostStatus',
  'PluginReadiness',
  'SkillCataloguePage',
  'UserSkillCataloguePage',
  'UserSkillDocument',
  'WebSearchEvidence',
  'WebSearchSettingsView',
  'UserMcpSettingsView',
  'UserMcpOperationResult',
  'UserMcpToolsPage',
  'SessionLogPage',
  'BackgroundExecutionPage',
  'FileCheckpointPage',
  'FileCheckpointDetail',
  'FileRestoreStatus',
  'FileCheckpointRecoveryBoundary',
]);

export function responseSchema(name: string, schema: object) {
  return !name.startsWith('Trace') && !strictResponses.has(name)
    ? (allowFutureFields(schema) as object)
    : schema;
}
