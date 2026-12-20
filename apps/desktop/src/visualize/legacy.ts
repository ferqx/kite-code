import {
  validVisualData,
  validVisualParams,
  visualDefaults,
  visualObject,
  visualText,
} from '@kite-ai/client/visualize';
import { displayText } from '@kite-ai/ui/desktop/messages';

/** Old clients saved a metadata line ahead of the user's text. Never replay it
 * from an editable draft. A header-only historical message still needs a label. */
export function visualPlainText(content: string, surface: 'draft' | 'history') {
  if (!content.startsWith('〔引用')) return content;
  const end = content.indexOf('\n');
  const line = (end < 0 ? content : content.slice(0, end)).replace(/\r$/, '');
  if (line.length > 1200) return content;
  const parts =
    /^〔引用(输入框|侧边栏|图表) · ("(?:[^"\\]|\\.)*") · 第([1-9]\d*)稿 · [a-f0-9]{16}〕(?: 调整 (\{.*?\}))?(?: 选中 (\{.*\}))?$/.exec(
      line,
    );
  if (!parts) return content;
  try {
    const title: unknown = JSON.parse(parts[2]!);
    if (!visualText(title, 24) || JSON.stringify(title) !== parts[2]) return content;
    const template =
      parts[1] === '输入框' ? 'composer' : parts[1] === '侧边栏' ? 'sidebar' : 'chart';
    if (parts[4]) {
      const edits: unknown = JSON.parse(parts[4]);
      if (
        !visualObject(edits) ||
        !Object.keys(edits).length ||
        JSON.stringify(edits) !== parts[4] ||
        !validVisualParams(template, { ...visualDefaults[template], ...edits })
      )
        return content;
    }
    if (parts[5]) {
      const point: unknown = JSON.parse(parts[5]);
      if (template !== 'chart' || !validVisualData([point]) || JSON.stringify(point) !== parts[5])
        return content;
    }
    const text = end < 0 ? '' : content.slice(end + 1);
    return surface === 'history' && !text.trim()
      ? displayText('activity', 'draft', [title, parts[3]])
      : text;
  } catch {
    return content;
  }
}
