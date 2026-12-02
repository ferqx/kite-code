import { agentPluginPresets } from './native-agent-plugin-presets';
import type { MarketCatalogEntry } from './native-cline-catalog';
import { nativeMarketRepositoryUrl } from './native-market-repository-url';
import type { NativeInstalledPlugin } from './plugin-bridge';

type Work = MarketCatalogEntry['work'];

const categories: readonly [Work, RegExp][] = [
  [
    'law',
    /\b(?:legal|litigation|case law|intellectual property|jurisprudence)\b|法律|法务|判例|诉讼|知识产权/u,
  ],
  [
    'games',
    /\b(?:game|gamedev|godot|unreal engine|roblox|minecraft|unity editor)\b|游戏|关卡编辑/u,
  ],
  [
    'education',
    /\b(?:education|tutor|tutoring|teaching|lesson plans?|curriculum|flashcards?)\b|教育|教学|辅导|备课/u,
  ],
  [
    'collaboration',
    /\b(?:project management|issue tracking|jira|linear issues?|task management|kanban|sprint planning)\b|项目管理|任务管理|看板|迭代计划/u,
  ],
  [
    'design',
    /\b(?:creative|design|figma|penpot|blender|illustration|animation|image generation|video editing)\b|创意|设计|插画|图像生成|视频剪辑/u,
  ],
  [
    'data',
    /\b(?:data analysis|analytics|database|sql|bigquery|data science|data visualization)\b|数据分析|数据可视化|数据库|统计分析/u,
  ],
  [
    'research',
    /\b(?:research|scientific|literature review|arxiv|scholarly|citation search)\b|研究|科研|文献检索|综述/u,
  ],
  [
    'content',
    /\b(?:office|documents?|docx|spreadsheets?|excel|presentations?|slides|powerpoint|email|calendar)\b|办公|文档|表格|演示文稿|日历/u,
  ],
  [
    'development',
    /\b(?:development|developer|coding|debugging|testing|playwright|browser automation|web guidance|chrome extensions|code review)\b|开发|调试|代码审查|浏览器自动化/u,
  ],
];

function matchWork(text: string) {
  const words = text.toLowerCase().replace(/[._-]/gu, ' ');
  return categories.find(([, pattern]) => pattern.test(words))?.[0];
}

export function registeredPluginWork({
  manifest,
  mcp,
  skills,
  source,
}: NativeInstalledPlugin): Work | undefined {
  // Prefer the declared purpose of the package over the capabilities of any one component.
  return (
    agentPluginPresets.find(
      ({ repository }) =>
        nativeMarketRepositoryUrl(source)?.toLowerCase() ===
        `https://github.com/${repository.toLowerCase()}`,
    )?.category ??
    matchWork(manifest.name) ??
    matchWork(manifest.description ?? '') ??
    matchWork([...mcp, ...skills].map(({ name }) => name).join(' '))
  );
}
