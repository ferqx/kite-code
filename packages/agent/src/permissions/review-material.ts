// This is the same classifier used for Service routing. Projection adds
// disclosure checks and must never disclose anything the classifier marks.
export const privateClasses = [
  [
    'confidential marking',
    /公司机密|仅限内部|内部资料|保密资料|confidential\s*:|private[\s_-]+(?:data|document)/i,
  ],
  ['customer information', /客户(名单|信息|电话)/],
  [
    'source code',
    /private[\s_-]+code|```|(?:^|\n)\s*(?:import |export |def |class |function |const |private )[^\n]+\n/i,
  ],
] as const;
export const sensitive = (value: string) =>
  privateClasses.some(([, pattern]) => pattern.test(value));
export const credential =
  /(?:api[_-]?key|password|passwd|secret|token|signature|authorization|cookie)["']?\s*[:=]\s*\S|\bbearer\s+[\w.-]{12,}|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_)[\w-]{16,}|https?:\/\/[^/\s?#]+@/i;

export function restrictedReviewText(value: string) {
  if (sensitive(value) || credential.test(value)) return true;
  const plain = value
    .normalize('NFKC')
    .replace(/\\[nr]/g, '\n')
    .replace(/[\u200b-\u200f\ufeff]/g, '');
  return (
    sensitive(plain + '\n') ||
    credential.test(plain) ||
    /(?:\b(?:confidential|internal only|do not disclose|private[\s_-]+(?:data|code|document|report))\b|保密|机密|仅限内部|内部资料|客户(?:名单|信息|电话)|-----BEGIN |[\w.+-]+@[\w.-]+\.[a-z]{2,}|\bdata:[^,]{1,96};base64,|[\w+/=-]{96,}|https?:\/\/\S*?[?#]\S+|```)/iu.test(
      plain,
    )
  );
}
