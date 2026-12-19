/** Pure JS packages in the main chunks or the separately built Workers.
 * Native modules, WASM and jsdom's runtime resources remain external.
 */
export const agentBundledDependencies: readonly string[] = Object.freeze([
  '@modelcontextprotocol/client',
  '@modelcontextprotocol/core',
  'ajv',
  'drizzle-orm',
  'gpt-tokenizer',
  'ignore',
  'minimatch',
  'yaml',
  '@mozilla/readability',
  'turndown',
  'pdf-lib',
  '@pdf-lib/fontkit',
]);
