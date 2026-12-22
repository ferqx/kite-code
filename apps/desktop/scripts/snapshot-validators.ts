import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import standalone from 'ajv/dist/standalone';
import { createValidatorCompiler, responseSchema } from '../../../scripts/response-validators';

// AJV's generated functions assign metadata at module scope. Tree shaking the
// full validator table cannot discard those writes in independent renderers.
export function buildSnapshotValidators(root: string) {
  const schemas = JSON.parse(
    readFileSync(join(root, '../../packages/client/src/generated/schema.json'), 'utf8'),
  );
  const compiler = createValidatorCompiler();
  const refs: Record<string, string> = {};
  const names = {
    ExecutionOutputPage: true,
    SkillCataloguePage: true,
    UserSkillCataloguePage: true,
    UserSkillDocument: true,
    ModelInputSnapshot: true,
    ModelOutputSnapshot: true,
  } satisfies Record<keyof typeof import('../../../packages/client/src/snapshot-validators'), true>;
  for (const name of Object.keys(names)) {
    const key = 'response_' + name;
    compiler.addSchema(responseSchema(name, schemas[name]), key);
    refs[name] = key;
  }
  return standalone(compiler, refs);
}
