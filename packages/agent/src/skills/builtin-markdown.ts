import { createBuiltinSkillSource } from './builtin-source';
import { skillHash } from './loader';

/** Source for a packaged skill whose instructions fit in a single Markdown file. */
export function createBuiltinMarkdownSkill(
  name: string,
  description: string,
  body: string,
  requiredCapabilities: string[] = [],
  id = `kite.${name}`,
  files: Readonly<Record<string, string>> = {},
) {
  const paths = Object.keys(files).sort();
  const version = skillHash(
    paths.length ? JSON.stringify([body, paths.map((path) => [path, files[path]])]) : body,
  );
  return createBuiltinSkillSource({
    id,
    name,
    description,
    version,
    requiredCapabilities,
    readDocument: () => body,
    resources: paths.map((path) => {
      const content = files[path]!;
      return { path, version: skillHash(content), read: () => content };
    }),
  });
}
