import Ajv from 'ajv';
import { workerChannel } from '../platform/process/worker-channel';

type SchemaPair = { input: object; output?: object };
type Request =
  | { id: number; kind: 'compile'; schemas: SchemaPair[] }
  | { id: number; kind: 'input' | 'output'; index: number; value: unknown };
let validators: { input: ReturnType<Ajv['compile']>; output?: ReturnType<Ajv['compile']> }[] = [];
workerChannel.receive<Request>(async ({ data }) => {
  try {
    if (data.kind === 'compile') {
      const ajv = new Ajv({ strict: false, allErrors: false, validateFormats: false });
      validators = data.schemas.map((schema) => {
        const output = schema.output ? ajv.compile(schema.output) : undefined;
        const input = ajv.compile(schema.input);
        return { input, output };
      });
      workerChannel.postMessage({ id: data.id, valid: true });
    } else {
      const pair = validators[data.index];
      if (!pair) throw new Error('schema_identity_invalid');
      const validate = data.kind === 'input' ? pair.input : pair.output;
      if (!validate) workerChannel.postMessage({ id: data.id, valid: true });
      else if ('$async' in validate && validate.$async) {
        await validate(data.value);
        workerChannel.postMessage({ id: data.id, valid: true });
      } else workerChannel.postMessage({ id: data.id, valid: !!validate(data.value) });
    }
  } catch {
    workerChannel.postMessage(
      data.kind === 'compile'
        ? { id: data.id, error: 'mcp_arguments_invalid' }
        : { id: data.id, valid: false },
    );
  }
});
