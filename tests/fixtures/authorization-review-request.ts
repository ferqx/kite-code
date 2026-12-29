/** Inspect genuine reviewer payloads in Provider fixtures. */
export function fixtureReviewRequest(content: unknown) {
  if (typeof content !== 'string') return undefined;
  if (!content.startsWith('# Tool Approval Request\n')) {
    try {
      const value = JSON.parse(content);
      return ['authorization_check', 'shell_risk', 'dangerous_shell', 'tool_action'].includes(
        value?.purpose,
      )
        ? value
        : undefined;
    } catch {
      return undefined;
    }
  }
  const constraints = content.split('\n## Current Approval Constraints\n')[1]!;
  const [policyText, targetText] = constraints.split('\n## Pending Tool Call\n');
  const field = (section: string, label: string) =>
    JSON.parse(section.match(new RegExp(`^- ${label} (.+)$`, 'm'))![1]!);
  const fencedJson = (label: string) => {
    const text = policyText?.split(`\n### ${label}\n\n`)[1];
    const match = text?.match(/^(~{3,})json\n([\s\S]*?)^\1$/m);
    return match ? JSON.parse(match[2]!) : null;
  };
  const tool = targetText!.match(/^- Tool (.+) \(version (.+)\)$/m)!;
  const input = Object.fromEntries(
    [
      ...targetText!.matchAll(
        /^### `([^`]+)`( \(includes trailing newline\))?\n\n(~{3,})(text|json)\n([\s\S]*?)^\3$/gm,
      ),
    ].map(([, name, newline, , kind, text]) => [
      decodeURIComponent(name!),
      kind === 'json' ? JSON.parse(text!) : newline ? text : text!.slice(0, -1),
    ]),
  );
  const executionId = field(targetText!, 'Execution ID');
  return {
    purpose: 'authorization_check',
    markdown: content,
    requireApproval: policyText!.includes('- Independent user approval required: yes'),
    target: {
      executionId,
      sessionId: field(targetText!, 'Session'),
      runId: field(targetText!, 'Run'),
      definitionId: JSON.parse(tool[1]!),
      definitionVersion: JSON.parse(tool[2]!),
      input,
    },
    policy: { appliesToExecutionId: executionId, constraints: fencedJson('Operation policy') },
    actor: {
      sessionId: field(targetText!, 'Session'),
      runId: field(policyText!, 'Business run'),
      rootSessionId: field(policyText!, 'Root session'),
      parentSessionId: field(policyText!, 'Parent session'),
      participant: policyText!.match(/^- Acting session .* \((root|child)\)$/m)![1],
    },
    executionBase: fencedJson('Execution scope'),
  };
}
