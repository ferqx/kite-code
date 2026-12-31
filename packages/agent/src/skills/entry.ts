import { basename, dirname } from 'node:path';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { SkillError } from './skill-error';

function invalid(): never {
  throw new SkillError('invalid_skill_configuration');
}

/** Parse only the frontmatter. References and commands in the body belong to the agent. */
export function skillEntry(path: string, body: string) {
  const front = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(body)?.[1];
  if (front === undefined || basename(path) !== 'SKILL.md') invalid();
  const doc = parseDocument(front, { logLevel: 'silent', prettyErrors: false });
  if (doc.errors.length || !isMap(doc.contents)) invalid();
  const name = doc.get('name'),
    description = doc.get('description');
  if (
    typeof name !== 'string' ||
    name !== basename(dirname(path)) ||
    [...name].length > 64 ||
    !/^[\p{Ll}\p{Lo}\p{Nd}]+(?:-[\p{Ll}\p{Lo}\p{Nd}]+)*$/u.test(name)
  )
    invalid();
  if (typeof description !== 'string' || !description.trim() || [...description].length > 1024)
    invalid();
  for (const key of ['compatibility', 'license', 'allowed-tools']) {
    if (!doc.has(key)) continue;
    const value = doc.get(key);
    if (
      typeof value !== 'string' ||
      (key === 'compatibility' && (!value.trim() || [...value].length > 500))
    )
      invalid();
  }
  if (doc.has('metadata')) {
    const metadata = doc.get('metadata');
    if (
      !isMap(metadata) ||
      metadata.items.some(
        ({ key, value }) =>
          !isScalar(key) ||
          typeof key.value !== 'string' ||
          !isScalar(value) ||
          typeof value.value !== 'string',
      )
    )
      invalid();
  }
  const required = doc.get('required-capabilities');
  const requiredCapabilities =
    required === undefined
      ? []
      : typeof required === 'string'
        ? required
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
        : isSeq(required)
          ? required.items.map((item) =>
              isScalar(item) && typeof item.value === 'string' ? item.value : invalid(),
            )
          : invalid();
  if (requiredCapabilities.length > 64 || requiredCapabilities.some((id) => !id || id.length > 256))
    throw new SkillError('skill_metadata_limit');
  return { name, description: description.trim(), requiredCapabilities };
}
