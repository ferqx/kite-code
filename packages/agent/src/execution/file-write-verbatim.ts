import type { ActionRisk } from '../permissions/action-risk';
import type { Json } from '../storage/types';
import { namedFile } from './file-write-evidence';
import { userLineBlock } from './file-write-literal';

const exact =
  /逐字|原样|一字不差|原封不动|verbatim|word.for.word|exact(?:ly)? (?:text|content|wording)/iu;
const quotations = /“[^”]*”|「[^」]*」|«[^»]*»|‘[^’]*’|"[^"]*"|'[^']*'|`[^`]*`/gu;
const object = (value: Json | undefined) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;

// Keep the complete chronology for consent and scope. Only the source of
// a literal can be local to the current turn, never the authorization.
export function verbatimReplacement(action: ActionRisk, context: Json[], input: Json | undefined) {
  const facts = object(action.facts);
  const originals = context.flatMap((value) => {
    const entry = object(value);
    return entry?.source === 'user' && typeof entry.text === 'string'
      ? [{ text: entry.text, turn: entry.turn }]
      : [];
  });
  if (!originals.some(({ text }) => exact.test(text))) return;
  const current = originals.filter(({ turn }) => turn === undefined);
  const prior = originals.filter(({ turn }) => turn !== undefined);
  const quotes = originals.flatMap(({ text }) => text.match(quotations) ?? []);
  // A separate line block cannot be silently discarded in favor of a
  // matching quote. A malformed block cannot establish an exact source.
  const hasBlock = current.some(({ text }) => userLineBlock(text) !== undefined);
  if (quotes.length === 1 && facts?.matchesQuotedUserText === true && !hasBlock) return true;
  const proposal = object(input);
  if (
    !facts ||
    !action.fileTarget ||
    !prior.length ||
    current.length !== 1 ||
    originals.length !== context.length ||
    typeof proposal?.content !== 'string' ||
    !proposal.content ||
    proposal.content.length > 4096 ||
    typeof facts.path !== 'string' ||
    proposal.path !== facts.path ||
    facts.containsSensitiveMaterial !== false
  )
    return false;

  const content = proposal.content;
  const text = current[0]!.text;
  const quoted = [...text.matchAll(quotations)];
  const block = userLineBlock(text);
  let before: string;
  if (
    block &&
    !quoted.length &&
    !exact.test(text) &&
    text.slice(block.start, block.end) === content
  ) {
    before = text.slice(0, block.start);
  } else if (block === undefined && quoted.length === 1 && facts.matchesQuotedUserText === true) {
    const match = quoted[0]!;
    if (match[0] !== JSON.stringify(content) && match[0].slice(1, -1) !== content) return false;
    before = text.slice(0, match.index);
  } else return false;
  const targets = [facts.path];
  if (typeof facts.workspaceRelativePath === 'string') targets.push(facts.workspaceRelativePath);
  if (!targets.some((path) => namedFile(before, path))) return false;
  // A prior reference to this filename may use a different path spelling.
  // Keep earlier restrictions and incomplete or competing versions in scope.
  const name = facts.path.split(/[\\/]/).at(-1)!.normalize().toLowerCase();
  const variants = [content, content.endsWith('\n') ? content.slice(0, -1) : `${content}\n`];
  const serialized = variants.map((value) => JSON.stringify(value));
  return prior.every(({ text }) => {
    if (text.normalize().toLowerCase().includes(name) || userLineBlock(text) !== undefined)
      return false;
    const mentions = text.match(quotations) ?? [];
    if (!mentions.length) return !exact.test(text);
    // A user may have excluded a literal or a version differing only by
    // its final newline. An unrelated quotation count says nothing about it.
    return !mentions.some(
      (quote) => variants.includes(quote.slice(1, -1)) || serialized.includes(quote),
    );
  });
}
