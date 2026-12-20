import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Detect script mismatches without guessing the language of short Latin text.
const nonLatinLetter = /(?!\p{Script=Latin})\p{Letter}/u;
const attribution = /^[\w-]+-by:\s+[^<>]+<[^<>\s]+>$/i;

export function commitMessageIssue(message: string): string | undefined {
  const [subject = '', ...body] = message.trim().split(/\r?\n/);
  const description = subject.replace(/^[\w-]+(?:\([^)]*\))?!?:\s*/, '');
  if (nonLatinLetter.test(subject) || !/[a-z]/i.test(description))
    return 'Write the commit subject in English.';
  const index = body.findIndex((line) => nonLatinLetter.test(line) && !attribution.test(line));
  return index < 0 ? undefined : `Write the commit body in English (line ${index + 2}).`;
}

function pendingMessage(path: string) {
  const text = readFileSync(path, 'utf8');
  // Git keeps literal comment lines with -m. In an editor it adds localized
  // instructions and, with --verbose, the staged diff below the scissors.
  if (process.env.GIT_EDITOR === ':') return text;
  const [input] = text.split(/^. ------------------------ >8 ------------------------\r?$/m, 1);
  return execFileSync('git', ['stripspace', '--strip-comments'], { input, encoding: 'utf8' });
}

function check(label: string, message: string) {
  const issue = commitMessageIssue(message);
  if (issue) {
    console.error(`${label}: ${issue}`);
    process.exitCode = 1;
  }
}

function checkRange() {
  const { COMMIT_BASE: base, COMMIT_HEAD: head } = process.env;
  const sha = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;
  if (!base || !head || !sha.test(base) || !sha.test(head))
    throw new Error('Expected full COMMIT_BASE and COMMIT_HEAD hashes.');
  // A newly created branch has no prior tip. Avoid checking its entire inherited history.
  const range = /^0+$/.test(base) ? ['-1', head] : [`${base}..${head}`];
  const fields = execFileSync('git', ['log', '-z', '--format=%H%x00%B', ...range, '--'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  }).split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) check(fields[i]!, fields[i + 1]!);
}

if (import.meta.main) {
  const [mode, path, extra] = process.argv.slice(2);
  if (mode === '--file' && path && !extra) check(path, pendingMessage(path));
  else if (mode === '--range' && !path) checkRange();
  else throw new Error('Expected --file <commit-message-path> or --range.');
}
