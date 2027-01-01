import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { workerChannel } from '../platform/process/worker-channel';

type SchemaPair = { input: object; output?: object };
type Request =
  | { id: number; kind: 'compile'; schemas: SchemaPair[] }
  | { id: number; kind: 'input' | 'output'; index: number; value: unknown };
let validators: { input: ReturnType<Ajv['compile']>; output?: ReturnType<Ajv['compile']> }[] = [];
workerChannel.receive<Request>(async ({ data }) => {
  try {
    if (data.kind === 'compile') {
      // Each descriptor is a complete standalone schema. An $id in another tool
      // must neither register an implicit dependency nor collide with this one.
      const options = {
        addUsedSchema: false,
        strict: false,
        allErrors: false,
        validateFormats: false,
      };
      const legacy = new Ajv(options);
      let modern: Ajv2020 | undefined;
      const compile = (schema: object) => {
        const dialect = '$schema' in schema ? schema.$schema : undefined;
        if (
          dialect === 'https://json-schema.org/draft/2020-12/schema' ||
          dialect === 'https://json-schema.org/draft/2020-12/schema#'
        ) {
          modern ??= new Ajv2020(options);
          return modern.compile(schema);
        }
        if (
          dialect !== undefined &&
          !(
            typeof dialect === 'string' &&
            /^http:\/\/json-schema\.org\/(?:draft-07\/)?schema#?$/u.test(dialect)
          )
        )
          throw Error('schema_dialect_unsupported');
        return legacy.compile(schema);
      };
      validators = data.schemas.map((schema) => {
        const output = schema.output ? compile(schema.output) : undefined;
        const input = compile(schema.input);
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
