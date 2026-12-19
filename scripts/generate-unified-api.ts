import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import standalone from 'ajv/dist/standalone';
import ts from 'typescript';
import { z } from 'zod';
import { apiRoutes, apiSchemas } from '../apps/service/src/http/schema';
import { traceExtensionRoutes } from '../apps/service/src/trace-extensions/schemas';

interface Schema {
  $ref?: string;
  $defs?: Record<string, Schema>;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  not?: Schema;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
}
function type(schema: Schema, root: string): string {
  if (schema.not && Object.keys(schema.not).length === 0) return 'never';
  if (schema.$ref) {
    if (schema.$ref === '#') return root;
    if (schema.$ref.startsWith('#/$defs/'))
      return `${root}_${schema.$ref.slice(8).replaceAll(/[^A-Za-z0-9_]/g, '_')}`;
    throw new Error(`Unsupported schema reference ${schema.$ref}`);
  }
  if ('const' in schema) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(' | ');
  const union = schema.anyOf ?? schema.oneOf;
  if (union) return union.map((value) => `(${type(value, root)})`).join(' | ');
  if (schema.allOf) return schema.allOf.map((value) => `(${type(value, root)})`).join(' & ');
  if (Array.isArray(schema.type))
    return schema.type.map((value) => type({ ...schema, type: value }, root)).join(' | ');
  if (schema.type === 'null') return 'null';
  if (schema.type === 'string') return 'string';
  if (schema.type === 'boolean') return 'boolean';
  if (schema.type === 'number' || schema.type === 'integer') return 'number';
  if (schema.type === 'array') return `Array<${type(schema.items ?? {}, root)}>`;
  if (schema.type === 'object') {
    const fields = Object.entries(schema.properties ?? {}).map(
      ([key, value]) =>
        `${JSON.stringify(key)}${schema.required?.includes(key) ? '' : '?'}: ${type(value, root)};`,
    );
    if (schema.additionalProperties !== false)
      fields.push(
        `[key: string]: ${typeof schema.additionalProperties === 'object' ? type(schema.additionalProperties, root) : 'unknown'};`,
      );
    return fields.length ? `{ ${fields.join(' ')} }` : 'Record<string, never>';
  }
  return 'unknown';
}

const schemas = Object.fromEntries(
  Object.entries(apiSchemas).map(([name, value]) => [
    name,
    z.toJSONSchema(
      value,
      name.startsWith('Trajectory') || name === 'ConversationWindow' ? { reused: 'ref' } : {},
    ),
  ]),
) as Record<string, Schema>;
// Schema selection only; all actual validation rules still come from the Service schema.
const responseNames = [
  ...new Set(traceExtensionRoutes.map((route) => route.response)),
  'ContextEstimate',
  'WorkspaceRemoval',
  'FileCheckpointPage',
  'FileCheckpointDetail',
  'FileRestoreStatus',
  'FileCheckpointRecoveryBoundary',
  'SessionLogPage',
  'TrajectorySnapshot',
  'TrajectoryPage',
  'TrajectoryEvidenceDescriptor',
  'TrajectoryEvidenceChunk',
  'TrajectoryEvidenceClosed',
  'PluginReadiness',
  'SkillCataloguePage',
  'UserSkillCataloguePage',
  'UserSkillDocument',
  'UserMcpSettingsView',
  'UserMcpOperationResult',
  'UserMcpToolsPage',
  'HostStatus',
  'ServiceLifecycle',
  'ShutdownServiceResponse',
  'ModelSettingsView',
  'ProviderSettingsView',
  'ProviderDiscoveryView',
  'ConfigurationView',
  'HostMutation',
  'SessionExportManifest',
  'SessionExportPage',
  'SessionExportTextPage',
  'SessionExportCompletion',
  'WorkspaceDirectoryPage',
  'SessionDirectoryPage',
  'BackgroundExecutionPage',
  'BrowserWorkspaceDirectoryPage',
  'PermissionModeState',
  'WorkspaceTrustState',
  'PermissionMutation',
  'PermissionGrantPage',
  'ModelInputPage',
  'ModelInputSnapshot',
  'ModelOutputSnapshot',
  'BrowserInfo',
  'BrowserWorkspaceList',
  'BrowserSessionList',
  'BrowserView',
  'BrowserRunFacts',
  'SelectedContextPage',
  'SelectContextResponse',
  'ForkSessionResponse',
  'SessionMutationResponse',
  'IncludeResultResponse',
  'PendingInputPage',
  'PendingInputQueue',
  'Interaction',
  'InteractionPage',
  'ServerInfo',
  'Problem',
  'Workspace',
  'Session',
  'SessionView',
  'Command',
  'ResumeJobReportResponse',
  'JobReconcileCommand',
  'ResumeRunResponse',
  'RecoverSessionResponse',
  'SessionReconciliation',
  'Run',
  'Execution',
  'ExecutionOutputPage',
  'Message',
  'InputImage',
  'InputFileReference',
  'InputFileImport',
  'OutputFilesPage',
  'OutputFileResolution',
  'WorkingInputsResponse',
  'OutputPdfPage',
  'Change',
  'WorkspaceList',
  'SessionList',
  'MessageList',
  'StreamReady',
  'StreamCheckpoint',
  'ExtensionList',
  'QueryResponse',
  'MessageChangesPage',
  'MessageTextChunk',
  'SessionHistoryEntries',
  'SessionExecutionRoot',
];
const requestNames = [
  'OutputPdfPageRequest',
  'OutputFilesQuery',
  'OutputFileResolveRequest',
  'OutputCollectionRetryRequest',
  'PrepareInputFromOutputRequest',
  'PrepareWorkingInputsRequest',
  ...new Set(
    traceExtensionRoutes.flatMap((route) =>
      'request' in route && route.request ? [route.request] : [],
    ),
  ),
  'TrajectoryScope',
  'TrajectoryReadRequest',
  'TrajectoryEvidenceOpen',
  'TrajectoryEvidenceReadRequest',
  'TrajectoryEvidenceCloseRequest',
  'RemoveWorkspaceRequest',
  'FileCheckpointListQuery',
  'SessionLogQuery',
  'BrowserSessionLogQuery',
  'PluginReadinessQuery',
  'SkillCatalogueQuery',
  'UserSkillCatalogueQuery',
  'UserSkillDocumentQuery',
  'UserMcpSettingsQuery',
  'UserMcpSettingsRequest',
  'UserMcpOperationQuery',
  'UserMcpToolsQuery',
  'HostStatusQuery',
  'ResumeRunRequest',
  'ResumeRunTarget',
  'RecoverSessionRequest',
  'RecoverSessionTarget',
  'ReconcileSessionRequest',
  'ReconcileSessionTarget',
  'ReconcileJobRequest',
  'ReconcileJobTarget',
  'ResumeJobReportRequest',
  'ResumeJobReportTarget',
  'ShutdownServiceRequest',
  'ModelSettingsOperation',
  'ModelSettingsRequest',
  'ModelSettingsReadQuery',
  'ProviderSettingsOperation',
  'ProviderSettingsRequest',
  'ProviderDiscoveryRequest',
  'ConfigurationReadQuery',
  'HostMutationQuery',
  'ConfigurationPatchRequest',
  'ConfigurationRepairRequest',
  'CredentialPutRequest',
  'CredentialRevokeRequest',
  'BeginSessionExportQuery',
  'SessionExportPageQuery',
  'SessionExportTextQuery',
  'VerifySessionExportQuery',
  'BrowserBeginSessionExportQuery',
  'BrowserSessionExportPageQuery',
  'BrowserSessionExportTextQuery',
  'BrowserVerifySessionExportQuery',
  'WorkspaceDirectoryQuery',
  'SessionDirectoryQuery',
  'BackgroundExecutionQuery',
  'BrowserWorkspaceDirectoryQuery',
  'BrowserSessionDirectoryQuery',
  'PermissionControlQuery',
  'SetPermissionModeRequest',
  'SetWorkspaceTrustRequest',
  'PermissionGrantQuery',
  'ClearPermissionGrantsRequest',
  'ModelInputQuery',
  'ModelOutputQuery',
  'BrowserModelInputQuery',
  'ContextQuery',
  'ContextEstimateQuery',
  'BrowserContextQuery',
  'SelectContextRequest',
  'ForkSessionRequest',
  'RenameSessionRequest',
  'DeleteSessionRequest',
  'CompressContextRequest',
  'ResetCompressionRequest',
  'IncludeResultRequest',
  'SteerCommandRequest',
  'FollowUpCommandRequest',
  'InputListQuery',
  'PendingInputQueueQuery',
  'WithdrawPendingInputRequest',
  'ReorderPendingInputsRequest',
  'AnswerInteractionRequest',
  'InteractionListQuery',
  'CreateWorkspaceRequest',
  'CreateSessionRequest',
  'StartCommandRequest',
  'InputImageUploadRequest',
  'InputFileUploadQuery',
  'InputFileReleaseRequest',
  'CancelCommandRequest',
  'CancelRunRequest',
  'CancelExecutionRequest',
  'CancelSessionRequest',
  'ExtensionCommandRequest',
  'MessageChangesQuery',
  'MessageTextQuery',
  'SessionHistoryEntriesQuery',
  'SessionExecutionRootQuery',
];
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
const validatorCompiler = new Ajv2020({
  strict: false,
  strictNumbers: true,
  allErrors: false,
  removeAdditional: false,
  code: { source: true, esm: true },
});
validatorCompiler.addFormat('uuid', z.regexes.uuid());
const validatorRefs: Record<string, string> = {};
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
function registerValidators(prefix: 'response' | 'request', names: readonly string[]) {
  for (const name of names) {
    const key = `${prefix}_${name}`;
    validatorCompiler.addSchema(
      (prefix === 'response' && !name.startsWith('Trace') && !strictResponses.has(name)
        ? allowFutureFields(schemas[name])
        : schemas[name]) as object,
      key,
    );
    validatorRefs[key] = key;
  }
}
registerValidators('response', responseNames);
registerValidators('request', requestNames);
const querySchema = schemas.ExtensionCommandRequest!;
validatorCompiler.addSchema(
  { ...querySchema.properties!.input, $defs: querySchema.$defs },
  'queryInput',
);
validatorRefs.queryInput = 'queryInput';
// AJV assigns numeric identifiers in registration order. Append contracts after the published set
// so adding a response does not renumber the existing request validators.
for (const [prefix, additions] of [
  ['response', ['WebSearchEvidence', 'WebSearchSettingsView']],
  ['request', ['WebSearchSettingsRequest', 'WebSearchTestRequest']],
  ['response', ['OutputLibraryPage']],
  ['request', ['OutputLibraryQuery']],
  ['response', ['OutputLibraryRemoval', 'ConversationWindow']],
  ['request', ['ConversationWindowQuery']],
] as const) {
  registerValidators(prefix, additions);
  const names = prefix === 'response' ? responseNames : requestNames;
  names.push(...additions);
}
// Bundle only AJV's static runtime helpers; no AJV compiler or Function/eval enters the Client.
const validatorTemp = mkdtempSync(resolve('packages/client/.validator-build-'));
// Keep one top-level declaration per line. A parser preserves strings and regular
// expressions, including arbitrary schema literals containing semicolons.
function validatorDeclarationsSource(source: string) {
  const file = ts.createSourceFile(
    'validators.js',
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  return file.statements.map((statement) => statement.getText(file)).join('\n') + '\n';
}

let validatorSource: string;
try {
  const entry = join(validatorTemp, 'index.js');
  const tables = [
    `export const responseValidators = {${responseNames.map((name) => `${name}:response_${name}`).join(',')}};`,
    `export const requestValidators = {${requestNames.map((name) => `${name}:request_${name}`).join(',')}};`,
  ].join('\n');
  writeFileSync(entry, `${standalone(validatorCompiler, validatorRefs)}\n${tables}\n`);
  const bundle = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    format: 'esm',
    minify: { whitespace: true },
  });
  if (!bundle.success || bundle.outputs.length !== 1) throw new Error('Validator bundle failed');
  validatorSource = validatorDeclarationsSource(
    (await bundle.outputs[0]!.text()).replaceAll(basename(validatorTemp), 'http-schema-validators'),
  );
} finally {
  rmSync(validatorTemp, { recursive: true, force: true });
}
const validatorDeclarations = [
  ...Object.keys(validatorRefs).map(
    (name) => `export declare function ${name}(value: unknown): boolean;`,
  ),
  `export declare const responseValidators: {${responseNames.map((name) => `${name}:(value:unknown)=>boolean;`).join('')}};`,
  `export declare const requestValidators: {${requestNames.map((name) => `${name}:(value:unknown)=>boolean;`).join('')}};`,
].join('\n');
let declarations =
  '// Generated from apps/service/src/http/schema. Run bun run generate:unified-api.\n';
for (const [name, schema] of Object.entries(schemas)) {
  for (const [definition, value] of Object.entries(schema.$defs ?? {}))
    declarations += `type ${name}_${definition.replaceAll(/[^A-Za-z0-9_]/g, '_')} = ${type(value, name)};\n`;
  declarations += `export type ${name} = ${type(schema, name)};\n`;
}
// Generated API files are indexed by contract. Keep a diff local to one
// definition even when its nested schema or route changes.
function jsonEntries(entries: Record<string, unknown>) {
  return (
    '{\n' +
    Object.entries(entries)
      .map(([name, schema]) => '  ' + JSON.stringify(name) + ': ' + JSON.stringify(schema))
      .join(',\n') +
    '\n}'
  );
}
function openApiReferences(value: unknown, name: string): unknown {
  if (Array.isArray(value)) return value.map((item) => openApiReferences(item, name));
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === '$ref' && typeof item === 'string' && item.startsWith('#')
          ? `#/components/schemas/${name}${item.slice(1)}`
          : openApiReferences(item, name),
      ]),
    );
  return value;
}
const paths: Record<string, object> = {};
for (const route of apiRoutes)
  paths[route.path] = {
    ...(paths[route.path] ?? {}),
    [route.method]: {
      parameters: [
        ...[...route.path.matchAll(/\{([^}]+)\}/g)].map((match) => ({
          name: match[1],
          in: 'path',
          required: true,
          schema: { type: 'string' },
        })),
        ...('query' in route
          ? Object.entries(schemas[route.query]!.properties!).map(([name, schema]) => ({
              name,
              in: 'query',
              required: schemas[route.query]!.required?.includes(name) ?? false,
              schema,
            }))
          : []),
      ],
      ...('request' in route
        ? {
            requestBody: {
              required: true,
              content: {
                'application/json': { schema: { $ref: `#/components/schemas/${route.request}` } },
              },
            },
          }
        : 'binaryRequest' in route && route.binaryRequest
          ? {
              requestBody: {
                required: true,
                content: {
                  'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
                },
              },
            }
          : {}),
      responses: Object.fromEntries(
        ('statuses' in route ? route.statuses : [200]).map((status) => [
          String(status),
          {
            description:
              status === 202
                ? 'Accepted intent; query its receipt and execution for the final result'
                : 'Committed public facts',
            content:
              'binary' in route && route.binary
                ? { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } }
                : 'eventStream' in route && route.eventStream
                  ? {
                      'text/event-stream': {
                        schema: {
                          type: 'string',
                          description:
                            'Authenticated SSE frames; data uses the public Event schema.',
                        },
                      },
                    }
                  : {
                      'application/json': {
                        schema: { $ref: `#/components/schemas/${route.response}` },
                      },
                    },
          },
        ]),
      ),
    },
  };
const components = Object.fromEntries(
  Object.entries(schemas).map(([name, schema]) => [name, openApiReferences(schema, name)]),
);
const outputs = {
  'packages/client/src/generated/api.ts': declarations,
  'packages/client/src/generated/schema.json': `${jsonEntries(schemas)}\n`,
  'packages/client/src/generated/validators.js': `// Generated from apps/service/src/http/schema. No runtime code generation.\n${validatorSource}`,
  'packages/client/src/generated/validators.d.ts': `// Generated from apps/service/src/http/schema.\n${validatorDeclarations}\n`,
  'apps/service/generated/openapi.json': `{
  "openapi": "3.1.0",
  "info": { "title": "Kite Agent API", "version": "1.0.0" },
  "paths": ${jsonEntries(paths)},
  "components": { "schemas": ${jsonEntries(components)} }
}\n`,
};
for (const [path, raw] of Object.entries(outputs)) {
  // Only the hand-sized declaration table uses the repository formatter.
  let content = raw;
  if (path.endsWith('.d.ts')) {
    const formatted = Bun.spawnSync(
      ['./node_modules/.bin/biome', 'format', '--stdin-file-path=validators.d.ts'],
      { stdin: new TextEncoder().encode(raw), stdout: 'pipe', stderr: 'pipe' },
    );
    if (formatted.exitCode !== 0) throw new Error(formatted.stderr.toString());
    content = formatted.stdout.toString();
  }
  if (!content.trim()) throw new Error(`Generated API output is empty: ${path}`);
  const destination = resolve(path);
  if (process.argv.includes('--check')) {
    if (readFileSync(destination, 'utf8') !== content)
      throw new Error(`Generated API drift: ${path}`);
  } else {
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  }
}
