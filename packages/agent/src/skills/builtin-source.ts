import type { SkillSummary } from './index';
import { createSkillLoader } from './loader';

interface BuiltinSkillDefinition {
  id: string;
  name: string;
  description: string;
  version: string;
  requiredCapabilities?: readonly string[];
  readDocument(): string | Promise<string>;
  resources: readonly {
    path: string;
    version: string;
    read(): string | Promise<string>;
  }[];
}

export function createBuiltinSkillSource(definition: BuiltinSkillDefinition) {
  const { id, name, description, version, readDocument } = definition;
  const sourceId = `builtin:${id}`;
  const summary: SkillSummary = {
    id: sourceId,
    version,
    name,
    description,
    location: `${sourceId}/SKILL.md`,
    requiredCapabilities: [...(definition.requiredCapabilities ?? [])],
  };
  const resources = new Map(definition.resources.map((resource) => [resource.path, resource]));
  const source = createSkillLoader({
    async discover() {
      return { entries: new Map([[sourceId, summary]]), errors: [] };
    },
    open() {
      return {
        summary,
        body: readDocument,
        resources: resources.size
          ? () => ({
              paths: [...resources.keys()],
              async read(path) {
                const resource = resources.get(path)!;
                return { version: resource.version, body: await resource.read() };
              },
            })
          : undefined,
      };
    },
  });
  return { id, source };
}
