import { type ShellOutputGap, shellOutputGapMessage } from '@kite-ai/trajectory';
import type { CSSProperties } from 'react';

type Rendition = Pick<
  CSSProperties,
  'color' | 'backgroundColor' | 'fontWeight' | 'fontStyle' | 'textDecorationLine'
>;
type StreamState = {
  mode?: 'escape' | 'escape-intermediate' | 'csi' | 'string' | 'string-escape';
  parameters?: string;
  style?: Rendition;
};
type Run = { start: number; text: string; style?: Rendition };

// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal controls are the tokens being read.
const controlByte = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const palette = (index: number) => `var(--shell-ansi-${index})`;
const rgb = (red: number, green: number, blue: number) => `rgb(${red} ${green} ${blue})`;

function indexedColor(index: number) {
  if (index < 16) return palette(index);
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10;
    return rgb(gray, gray, gray);
  }
  const levels = [0, 95, 135, 175, 215, 255];
  const cube = index - 16;
  return rgb(levels[Math.floor(cube / 36)]!, levels[Math.floor(cube / 6) % 6]!, levels[cube % 6]!);
}

function rendition(parameters: string, previous?: Rendition): Rendition | undefined {
  if (!/^[\d:;]*$/.test(parameters)) return previous;
  let style = { ...previous };
  const fields = parameters.split(';');
  for (let index = 0; index < fields.length; index++) {
    const [parameter, ...subparameters] = fields[index]!.split(':');
    const code = Number(parameter);
    if (code === 38 || code === 48) {
      const mode = Number(subparameters.length ? subparameters[0] : fields[++index]);
      const count = mode === 5 ? 1 : mode === 2 ? 3 : 0;
      if (!count) continue;
      const values = subparameters.length
        ? subparameters.slice(mode === 2 && subparameters.length === 5 ? 2 : 1)
        : fields.slice(index + 1, index + 1 + count);
      if (!subparameters.length) index += count;
      if (
        values.length !== count ||
        values.some((value) => !/^\d{1,3}$/.test(value) || Number(value) > 255)
      )
        continue;
      const [red, green, blue] = values.map(Number);
      style[code === 38 ? 'color' : 'backgroundColor'] =
        count === 1 ? indexedColor(red!) : rgb(red!, green!, blue!);
    } else if (code >= 30 && code <= 37) style.color = palette(code - 30);
    else if (code >= 90 && code <= 97) style.color = palette(code - 82);
    else if (code >= 40 && code <= 47) style.backgroundColor = palette(code - 40);
    else if (code >= 100 && code <= 107) style.backgroundColor = palette(code - 92);
    else if (code === 0) style = {};
    else if (code === 39) delete style.color;
    else if (code === 49) delete style.backgroundColor;
    else if (code === 1) style.fontWeight = 700;
    else if (code === 22) delete style.fontWeight;
    else if (code === 3) style.fontStyle = 'italic';
    else if (code === 23) delete style.fontStyle;
    else if (code === 4) style.textDecorationLine = 'underline';
    else if (code === 24) delete style.textDecorationLine;
  }
  return Object.keys(style).length ? style : undefined;
}

/** Decode display attributes only. Keep unfinished control sequences private to each stream. */
function readChunk(
  content: string,
  state: StreamState,
  emit: (text: string, style?: Rendition) => void,
) {
  let index = 0;
  while (index < content.length) {
    if (!state.mode) {
      controlByte.lastIndex = index;
      const control = controlByte.exec(content);
      const end = control?.index ?? content.length;
      if (end > index) emit(content.slice(index, end), state.style);
      index = end;
      if (!control) break;
      const byte = content.charCodeAt(index++);
      if (byte === 0x1b) state.mode = 'escape';
      else if (byte === 0x9b) {
        state.mode = 'csi';
        state.parameters = '';
      } else if ([0x90, 0x98, 0x9d, 0x9e, 0x9f].includes(byte)) state.mode = 'string';
      continue;
    }

    const byte = content.charCodeAt(index++);
    if (byte === 0x18 || byte === 0x1a) state.mode = undefined;
    else if (state.mode === 'string' || state.mode === 'string-escape') {
      if (byte === 7 || byte === 0x9c || (state.mode === 'string-escape' && byte === 0x5c))
        state.mode = undefined;
      else if (byte === 10 || byte === 13) {
        state.mode = undefined;
        index--;
      } else state.mode = byte === 0x1b ? 'string-escape' : 'string';
    } else if (byte === 0x1b) state.mode = 'escape';
    else if (state.mode === 'csi') {
      if (byte >= 0x40 && byte <= 0x7e) {
        if (byte === 0x6d && state.parameters !== undefined)
          state.style = rendition(state.parameters, state.style);
        state.mode = undefined;
      } else if (byte >= 0x20 && byte <= 0x3f) {
        if (state.parameters !== undefined)
          state.parameters =
            state.parameters.length < 128 ? state.parameters + content[index - 1] : undefined;
      } else {
        state.mode = undefined;
        index--;
      }
    } else if (state.mode === 'escape' && byte === 0x5b) {
      state.mode = 'csi';
      state.parameters = '';
    } else if (state.mode === 'escape' && [0x50, 0x58, 0x5d, 0x5e, 0x5f].includes(byte))
      state.mode = 'string';
    else if (byte >= 0x20 && byte <= 0x2f) state.mode = 'escape-intermediate';
    else {
      state.mode = undefined;
      if (byte < 0x30 || byte > 0x7e) index--;
    }
  }
}

export function nativeShellOutput(
  items: readonly (ShellOutputGap & { readonly content: string })[],
) {
  const streams: Record<ShellOutputGap['stream'], StreamState> = {
    stdout: {},
    stderr: {},
    progress: {},
  };
  const runs: Run[] = [];
  let offset = 0;
  const append = (text: string, style?: Rendition) => {
    // Bound styled DOM size for logs with a rendition change on every character.
    if (runs.length >= 4096) style = undefined;
    const previous = runs.at(-1);
    if (previous && previous.style === style) previous.text += text;
    else runs.push({ start: offset, text, style });
    offset += text.length;
  };
  let afterGap = false;
  for (const item of items) {
    readChunk(item.content, streams[item.stream], (text, style) => {
      if (afterGap) append('\n');
      afterGap = false;
      append(text, style);
    });
    if (item.droppedBytes === '0') continue;
    if (runs.length) append('\n');
    append(shellOutputGapMessage(item));
    afterGap = true;
    streams[item.stream] = {};
  }
  return runs;
}
