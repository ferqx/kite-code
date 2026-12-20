// Build-time, display-only metadata. Never import vendor data as executable code.
const feishu = 'https://open.feishu.cn/document/mcp_open_tools/supported-tools.md';
const notion = 'https://developers.notion.com/guides/mcp/';
const github = 'https://raw.githubusercontent.com/github/github-mcp-server/main/README.md';

async function download(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (!response.ok) throw Error(`${url}: ${response.status}`);
  return response.text();
}

export async function directory(read = download) {
  const [docs, index, repo, linear] = await Promise.all([
    read(feishu),
    read(`${notion}mcp-supported-tools.md`),
    read(github),
    read('https://linear.app/integrations/slack'),
  ]);
  const pages = new Set(
    Array.from(
      index.matchAll(
        /\(https:\/\/developers\.notion\.com\/guides\/mcp\/(tools-[a-z-]+)(?:\.md)?\)/g,
      ),
      (m) => m[1]!,
    ),
  );
  pages.delete('tools-faqs');
  if (pages.size < 7 || pages.size > 32) throw Error('Unexpected Notion index');
  const sections = await Promise.all([...pages].map((page) => read(`${notion + page}.md`)));
  function parse(text: string, pattern: RegExp, minimum: number) {
    const rows = new Map<string, string>();
    for (const match of text.matchAll(pattern)) {
      const { name, description } = match.groups!;
      rows.set(name!, description!.trim());
    }
    return validate(rows, minimum);
  }
  function validate(rows: Map<string, string>, minimum: number) {
    for (const [name, summary] of rows) {
      if (!summary || summary.length > 300 || /[<>\p{Cc}\p{Cf}]/u.test(summary))
        throw Error(`Invalid tool summary: ${name}`);
    }
    if (rows.size < minimum || rows.size > 512) throw Error(`Unexpected tool count: ${rows.size}`);
    return [...rows].map(([name, description]) => ({ name, description }));
  }
  const tools = sections.flatMap((section) =>
    parse(section, /^\|[^|]+\|(?<description>[^|\n]+)\| \[`(?<name>notion-[a-z0-9-]+)`\]/gm, 1),
  );
  // Linear publishes only common tools. Split grouped names into separate entries.
  const group = linear.match(/<ul>(<li><code>list_issues<\/code>.*?)<\/ul>/s)?.[1];
  const issues = new Map<string, string>();
  for (const row of group?.matchAll(
    /<li>((?:<code>[a-z_]+<\/code>(?: and )?)+) — ([^<]+)<\/li>/g,
  ) ?? []) {
    for (const tool of row[1]!.matchAll(/<code>([a-z_]+)<\/code>/g)) {
      issues.set(tool[1]!, row[2]!);
    }
  }
  return {
    'kite-apps:linear': validate(issues, 7),
    'kite-apps:feishu': parse(
      docs,
      /^<code>(?<name>[a-z0-9-]+)<\/code> *\|(?<description>[^<|\n]+)/gm,
      10,
    ),
    'kite-apps:notion': [...new Map(tools.map((tool) => [tool.name, tool])).values()],
    'kite-apps:github': parse(repo, /^- \*\*(?<name>[a-z0-9_]+)\*\* - (?<description>.+)$/gm, 100),
  };
}

if (import.meta.main) {
  const result = await directory();
  await Bun.write(
    new URL('../src/catalogue/tool-previews/0.1.0/tools.json', import.meta.url),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  for (const [id, tools] of Object.entries(result)) console.log(id, tools.length);
}
