import { HugeiconsIcon } from '@hugeicons/react';
import { useIconMotion } from './icon-motion';
import { PluginIdentity } from './PluginIdentity';
import { isShellMessage, isToolMoving, toolIcon } from './tool-activity-labels';
import { type ToolGlyph, toolGlyphs } from './tool-glyphs';
import { toolIconMotion } from './tool-icon-motion';
import type { Message } from './types';

// Use the identities projected by the host, never localized labels or remote tool names.
const glyphs: ReadonlyMap<string, ToolGlyph> = new Map<string, ToolGlyph>([
  ['read_file', 'read'],
  ['write_file', 'write'],
  ['edit_file', 'edit'],
  ['view_images', 'view'],
  ['git.worktree', 'branch'],
  ['web_search', 'webSearch'],
  ['web_fetch', 'fetch'],
  ['browser_execute', 'browser'],
  ['computer_execute', 'computer'],
  ['generate_image', 'generate'],
  ['visualize', 'visual'],
  ['spawn_agent', 'agent'],
  ['follow_up_agent', 'resume'],
  ['send_agent_message', 'send'],
  ['list_agents', 'members'],
  ['interrupt_agent', 'interrupt'],
  ['ask_user', 'ask'],
  ['planning.write', 'plan'],
  ['planning.review', 'review'],
  ['search_tools', 'find'],
  ['mcp.tools.search', 'find'],
  ['search_skills', 'findSkill'],
  ['load_skill', 'skill'],
  ['mcp.sources.list', 'sources'],
  ['mcp.connect', 'connect'],
  ['mcp.source.connection', 'connect'],
  ['mcp.result.read', 'result'],
  ['mcp.resources.list', 'resources'],
  ['mcp.resources.read', 'resource'],
  ['mcp.prompts.list', 'prompts'],
  ['mcp.prompts.get', 'prompt'],
]);

function toolGlyph(message: Message): ToolGlyph | undefined {
  if (message.toolSummaryCategory === 'mcp' || message.toolName === 'mcp_tool') return 'mcp';
  if (isShellMessage(message)) return 'shell';
  return glyphs.get(message.toolName ?? '');
}

export function ToolGlyphIcon({
  kind,
  size = 14,
  moving,
  className,
}: {
  kind: ToolGlyph;
  size?: number;
  moving: boolean;
  className?: string;
}) {
  const ref = useIconMotion(moving ? toolIconMotion(kind) : undefined);
  return (
    <svg
      ref={ref}
      className={className}
      data-tool-glyph={kind}
      data-moving={moving || undefined}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {toolGlyphs[kind]}
    </svg>
  );
}

export function ToolMessageIcon({
  message,
  moving = isToolMoving(message),
  className,
}: {
  message: Message;
  moving?: boolean;
  className?: string;
}) {
  if (message.mcpAppId)
    return <PluginIdentity id={message.mcpAppId} name={message.title ?? ''} moving={moving} />;
  const kind = toolGlyph(message);
  return kind ? (
    <ToolGlyphIcon key={kind} kind={kind} moving={moving} className={className} />
  ) : (
    <HugeiconsIcon className={className} icon={toolIcon(message)} aria-hidden="true" />
  );
}
