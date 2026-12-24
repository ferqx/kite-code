import { control, element, zh } from './pptx-controls';
import { type ChartOptions, colors, type DataKind, kinds, validData } from './pptx-data';
import { dataName } from './pptx-data-input';
import type { Shape, TextStyle } from './pptx-edit';
import { type Format, mergeFormat, type Preset } from './pptx-format';

type Options = {
  panel: HTMLElement;
  panelBody: HTMLElement;
  tools: HTMLElement;
  context: HTMLElement;
  before: HTMLElement;
  selected: () => Shape[];
  refresh: () => void;
  apply: (items: Shape[]) => void;
  button: (
    key: string,
    label: string,
    action: () => unknown,
    parent: HTMLElement,
  ) => HTMLButtonElement;
  insert: (kind: Preset) => void;
  createData: (kind: DataKind) => void;
  commit: () => void;
  textStyle: () => TextStyle | undefined;
  formatText: (patch: TextStyle) => boolean;
  pageColor: () => string | undefined;
  paintPage: (value: string) => void;
};
const styleOf = (item: Shape): Format => mergeFormat(item.sourceFormat, item.format);
const isRectangle = (item: Shape) =>
  ['text', 'rect', 'roundRect'].includes(item.insert ?? item.geometry ?? '');
const canFill = (item: Shape) => !item.picture && !item.image && item.data?.kind !== 'table';
const hasText = (item: Shape) => !!item.text.length;
export function createFormatPanel(o: Options) {
  const { panel, tools, context, button } = o,
    cn = zh();
  const bindings: Array<(style: Format) => void> = [];
  const group = (parent: HTMLElement, cls = '') => {
    const row = control<HTMLDivElement>(parent, 'group');
    row.className += ' deck-format-row ' + cls;
    return row;
  };
  const title = (parent: HTMLElement, label: string) => {
    const h = element(parent, 'strong');
    h.textContent = label;
    return h;
  };
  const block = (label: string, section?: string) => {
    const box = element(o.panelBody, 'section', 'deck-format-block');
    if (!section) {
      title(box, label);
      return box;
    }
    const head = button(
      'expand-' + section,
      label,
      () => {
        body.hidden = !body.hidden;
        head.setAttribute('aria-expanded', String(!body.hidden));
      },
      box,
    );
    head.classList.add('deck-disclosure');
    head.setAttribute('aria-expanded', 'false');
    const body = element(box, 'div', 'deck-format-body');
    body.hidden = true;
    return body;
  };
  const first = () => o.selected()[0];
  const shapeTools = group(tools, 'deck-insert');
  const choices = group(shapeTools, 'deck-choices'),
    charts = group(shapeTools, 'deck-choices'),
    presets = group(shapeTools, 'deck-choices');
  function submenu(active?: HTMLElement) {
    charts.hidden = active !== charts;
    presets.hidden = active !== presets;
    for (const b of choices.querySelectorAll<HTMLButtonElement>('button[aria-haspopup]'))
      b.setAttribute(
        'aria-expanded',
        String(
          b.dataset.action ===
            (active === charts ? 'chart-options' : active === presets ? 'shape-options' : ''),
        ),
      );
  }
  function option(
    parent: HTMLElement,
    key: string,
    label: string,
    run: () => void,
    sub?: HTMLElement,
  ) {
    const b = button(
      key,
      label,
      () => {
        if (!sub) shapeTools.hidden = true;
        run();
      },
      parent,
    );
    element(b, 'span').textContent = label;
    if (sub) {
      control(b, 'submenu');
      b.setAttribute('aria-haspopup', 'true');
    }
    if (parent === choices)
      b.onpointerenter = (e) => {
        if (e.pointerType === 'mouse') submenu(sub);
      };
  }
  option(choices, 'chart-options', cn ? '图表' : 'Charts', () => submenu(charts), charts);
  option(choices, 'insert-table', dataName('table'), () => o.createData('table'));
  option(choices, 'shape-options', cn ? '形状' : 'Shapes', () => submenu(presets), presets);
  for (const kind of kinds)
    if (kind !== 'table') option(charts, 'chart-' + kind, dataName(kind), () => o.createData(kind));
  submenu();
  shapeTools.hidden = true;
  const addText = button(
    'insert-text',
    cn ? '插入文本框' : 'Insert text box',
    () => {
      shapeTools.hidden = true;
      o.insert('text');
    },
    tools,
  );
  const shapes = button(
    'shapes',
    cn ? '插入图表、表格或形状' : 'Insert chart, table or shape',
    () => {
      shapeTools.hidden = !shapeTools.hidden;
      submenu();
      shapeTools.style.left =
        Math.max(4, Math.min(shapes.offsetLeft, tools.clientWidth - 300)) + 'px';
    },
    tools,
  );
  const settings = button(
    'format-panel',
    cn ? '格式' : 'Format',
    () => {
      panel.hidden = !panel.hidden;
      shapeTools.hidden = true;
      o.refresh();
    },
    tools,
  );
  o.before.before(addText, shapes, settings);
  for (const [kind, label, en] of [
    ['rect', '矩形', 'Rectangle'],
    ['roundRect', '圆角矩形', 'Rounded rectangle'],
    ['ellipse', '椭圆', 'Ellipse'],
    ['triangle', '三角形', 'Triangle'],
    ['diamond', '菱形', 'Diamond'],
    ['rightArrow', '箭头', 'Arrow'],
    ['star5', '星形', 'Star'],
  ] as const) {
    option(presets, 'shape-' + kind, cn ? label : en, () => o.insert(kind));
  }
  const dialog = tools.closest('dialog')!;
  const outside = (event: Event) => {
    if (!shapeTools.contains(event.target as Node) && !shapes.contains(event.target as Node))
      shapeTools.hidden = true;
  };
  dialog.addEventListener('pointerdown', outside);
  function change(
    patch: Format | ((style: Format) => Format),
    accept: (item: Shape) => boolean = hasText,
  ) {
    const selectedStyle = o.textStyle();
    if (selectedStyle && accept === hasText) {
      const local = typeof patch === 'function' ? patch(selectedStyle) : patch;
      if (
        Object.keys(local).every((key) =>
          ['font', 'size', 'color', 'opacity', 'bold', 'italic', 'underline', 'strike'].includes(
            key,
          ),
        ) &&
        o.formatText(local)
      )
        return;
    }
    o.commit();
    const items = o.selected().filter(accept);
    o.apply(
      items.map((item) => ({
        ...item,
        ...wholeFormat(item, typeof patch === 'function' ? patch(styleOf(item)) : patch),
      })),
    );
  }
  function wholeFormat(item: Shape, patch: Format) {
    const format = mergeFormat(item.format, patch);
    if (!item.rich) return { format };
    const rich = item.rich.map((run) => {
      const style = { ...run.style };
      for (const key of Object.keys(style) as (keyof TextStyle)[])
        if (Object.hasOwn(patch, key)) delete style[key];
      return { ...run, style };
    });
    return { format, rich };
  }
  function input(parent: HTMLElement, key: string, label: string) {
    const f = control<HTMLInputElement>(parent, 'field');
    f.dataset.format = key;
    f.title = label;
    f.setAttribute('aria-label', label);
    f.onfocus = () => {
      if (!o.textStyle() || !['font', 'size', 'color', 'color-picker', 'opacity'].includes(key))
        o.commit();
    };
    return f;
  }
  function number(
    parent: HTMLElement,
    key: keyof Format,
    label: string,
    min: number,
    max: number,
    action: (n: number) => void,
    defaultValue?: number,
  ) {
    const row = element(parent, 'label');
    row.append(label);
    const f = input(row, key, label);
    f.type = 'number';
    f.min = String(min);
    f.max = String(max);
    f.step = 'any';
    f.onchange = () => {
      const n = f.valueAsNumber;
      if (Number.isFinite(n) && n >= min && n <= max) action(n);
      else {
        f.value = '';
        update();
      }
    };
    bindings.push((style) => {
      if (document.activeElement !== f) f.value = String(style[key] ?? defaultValue ?? '');
    });
    return f;
  }
  function choice(
    parent: HTMLElement,
    action: string,
    label: string,
    key: keyof Format,
    value: Format[keyof Format],
    off?: Format[keyof Format],
  ) {
    const b = button(
      action,
      label,
      () => {
        const active = b.getAttribute('aria-pressed') === 'true';
        const next = active && off !== undefined ? off : value;
        if (key === 'dash') setBorder({ dash: next as Format['dash'] });
        else change({ [key]: next });
      },
      parent,
    );
    bindings.push((style) => b.setAttribute('aria-pressed', String(style[key] === value)));
  }
  const typography = block(cn ? '文字排版' : 'Typography');
  const fontRow = group(typography, 'deck-font');
  const font = input(fontRow, 'font', cn ? '字体' : 'Font');
  font.placeholder = cn ? '字体' : 'Font';
  font.maxLength = 100;
  font.onchange = () => {
    if (font.value.trim()) change({ font: font.value.trim() });
    else update();
  };
  const fonts = group(typography, 'deck-font-list');
  fonts.hidden = true;
  button(
    'font-list',
    cn ? '选择字体' : 'Choose font',
    () => {
      fonts.hidden = !fonts.hidden;
    },
    fontRow,
  );
  for (const name of [
    'Microsoft YaHei',
    'SimSun',
    'Noto Sans SC',
    'PingFang SC',
    'Arial',
    'Aptos',
    'Calibri',
    'Georgia',
    'Times New Roman',
  ]) {
    button(
      'font-' + name.replaceAll(' ', '-'),
      name,
      () => {
        fonts.hidden = true;
        change({ font: name });
      },
      fonts,
    );
  }
  const size = number(fontRow, 'size', cn ? '磅' : 'pt', 1, 4000, (size) => change({ size }));
  size.parentElement!.replaceChildren(size, cn ? '磅' : 'pt');
  bindings.push((s) => {
    if (document.activeElement !== font) font.value = s.font ?? '';
  });
  const emphasis = group(typography);
  for (const [key, label, en] of [
    ['bold', '加粗', 'Bold'],
    ['italic', '斜体', 'Italic'],
    ['strike', '删除线', 'Strike'],
    ['underline', '下划线', 'Underline'],
  ] as const)
    choice(emphasis, key, cn ? label : en, key, true, false);
  emphasis.classList.add('deck-emphasis');
  const pair = element(typography, 'div', 'deck-pair');
  const align = group(pair);
  for (const [v, label, en] of [
    ['l', '左对齐', 'Left'],
    ['ctr', '居中', 'Center'],
    ['r', '右对齐', 'Right'],
  ] as const)
    choice(align, 'paragraph-' + v, cn ? label : en, 'align', v);
  const lists = group(pair);
  choice(lists, 'list-none', cn ? '无列表' : 'No list', 'list', 'none');
  choice(lists, 'list-bullet', cn ? '项目符号' : 'Bullets', 'list', 'bullet', 'none');
  choice(lists, 'list-number', cn ? '编号' : 'Numbering', 'list', 'number', 'none');
  const spacing = number(
    typography,
    'spacing',
    cn ? '行距（磅）' : 'Line spacing (pt)',
    0,
    1000,
    (spacing) => change({ spacing }),
  );
  spacing.placeholder = cn ? '自动' : 'Auto';
  const style = () => (first() ? styleOf(first()!) : {});
  function setBorder(patch: Format) {
    change(
      (s) => ({
        border: s.border && s.border !== 'none' ? s.border : '243746',
        weight: s.weight || 1,
        ...patch,
      }),
      (item) => item.data?.kind !== 'table',
    );
  }
  function colorRow(
    parent: HTMLElement,
    key: 'color' | 'fill' | 'border' | 'page',
    label: string,
    fallback: string,
    action: (value: string) => void,
    opacity?: 'fillOpacity' | 'opacity',
  ) {
    const row = group(parent, 'deck-paint');
    const swatch = input(row, key + '-picker', label);
    swatch.type = 'color';
    const hex = input(row, key, label);
    hex.maxLength = 7;
    hex.placeholder = '—';
    const getValue = (s: Format) => (key === 'page' ? o.pageColor() : s[key]);
    const sync = (s: Format) => {
      const color = getValue(s);
      const current = color && /^[a-f\d]{6}$/i.test(color) ? color.toUpperCase() : '';
      if (document.activeElement !== hex) hex.value = current;
      swatch.value = '#' + (current || fallback);
      swatch.classList.toggle('deck-no-fill', color === 'none');
    };
    bindings.push(sync);
    swatch.onchange = () => action(swatch.value.slice(1).toUpperCase());
    hex.onchange = () => {
      const value = hex.value.trim().replace(/^#/, '');
      if (/^[a-f\d]{6}$/i.test(value)) action(value.toUpperCase());
      else {
        hex.value = '';
        sync(style());
      }
    };
    if (opacity)
      number(
        row,
        opacity,
        '%',
        0,
        100,
        (n) => {
          change(
            (s) => {
              const value = getValue(s);
              return { [key]: value && value !== 'none' ? value : fallback, [opacity]: n };
            },
            key === 'color' ? hasText : canFill,
          );
        },
        100,
      );
    if (key !== 'page' && key !== 'color')
      button('clear-' + key, cn ? '无' : 'None', () => action('none'), row);
    return hex;
  }
  const chartType = block(cn ? '图表类型' : 'Chart type');
  const chartChoices = group(chartType, 'deck-font-list');
  chartChoices.hidden = true;
  const chooseType = button(
    'chart-type',
    cn ? '图表类型' : 'Chart type',
    () => {
      chartChoices.hidden = !chartChoices.hidden;
      chooseType.setAttribute('aria-expanded', String(!chartChoices.hidden));
    },
    chartType,
  );
  chartType.insertBefore(chooseType, chartChoices);
  control(chooseType, 'submenu').classList.add('deck-type-arrow');
  let displayedKind: DataKind | undefined;
  const selectedChart = () => {
    const items = o.selected(),
      item = items[0];
    return items.length === 1 && item?.data && item.data.kind !== 'table' ? item : undefined;
  };
  function editChart(patch: ChartOptions) {
    const item = selectedChart(),
      data = item?.data;
    if (item && data)
      o.apply([{ ...item, data: { ...data, options: { ...data.options, ...patch } } }]);
  }
  const available = kinds
    .filter((kind) => kind !== 'table')
    .map((kind) => {
      const b = button(
        'type-' + kind,
        dataName(kind),
        () => {
          const item = selectedChart(),
            data = item?.data;
          if (!item || !data || !validData({ ...data, kind })) return;
          chartChoices.hidden = true;
          o.apply([{ ...item, name: dataName(kind), data: { ...data, kind } }]);
        },
        chartChoices,
      );
      return { kind, b };
    });
  const palette = block(cn ? '图表配色' : 'Chart colors');
  const paletteRow = element(palette, 'div', 'deck-palette');
  const paints = colors.map((fallback, i) => {
    const row = group(paletteRow, 'deck-paint');
    const name = (cn ? '颜色 ' : 'Color ') + (i + 1);
    const picker = input(row, 'series-picker-' + i, name);
    picker.type = 'color';
    const hex = input(row, 'series-' + i, name);
    hex.maxLength = 7;
    const set = (value: string) => {
      const next = colors.map((c, n) => selectedChart()?.data?.options?.palette?.[n] ?? c);
      const v = value.trim().replace(/^#/, '').toUpperCase();
      if (!/^[A-F0-9]{6}$/.test(v)) {
        hex.value = next[i]!;
        return;
      }
      next[i] = v;
      editChart({ palette: next });
    };
    picker.onchange = () => set(picker.value);
    hex.onchange = () => set(hex.value);
    return { row, picker, hex, fallback };
  });
  const chartOptions = block(cn ? '图表选项' : 'Chart options');
  const switches = (
    [
      ['legend', cn ? '图例' : 'Legend'],
      ['labels', cn ? '坐标轴标签' : 'Axis labels'],
      ['grid', cn ? '网格线' : 'Gridlines'],
    ] as const
  ).map(([key, label]) => {
    const row = element(chartOptions, 'label');
    row.append(label);
    const toggle = control<HTMLButtonElement>(row, 'chartSwitch');
    toggle.dataset.action = 'chart-' + key;
    toggle.setAttribute('aria-label', label);
    toggle.onclick = (e) => {
      if (e.isTrusted) editChart({ [key]: toggle.getAttribute('aria-checked') !== 'true' });
    };
    return { row, toggle, key };
  });
  function updateChart() {
    const data = selectedChart()?.data;
    chartType.hidden = palette.hidden = chartOptions.hidden = !data;
    if (!data) {
      chartChoices.hidden = true;
      return;
    }
    const { kind, rows, options } = data;
    if (displayedKind !== kind) {
      displayedKind = kind;
      chooseType.querySelector('.button-label')!.textContent = dataName(kind);
      chooseType.querySelector('.deck-type-icon')?.remove();
      const icon = charts
        .querySelector('[data-action="chart-' + kind + '"] svg')
        ?.cloneNode(true) as SVGElement | undefined;
      if (icon) {
        icon.classList.add('deck-type-icon');
        chooseType.prepend(icon);
      }
    }
    chooseType.setAttribute('aria-expanded', String(!chartChoices.hidden));
    let alternatives = 0;
    for (const { kind: target, b } of available) {
      b.hidden = target === kind || !validData({ ...data, kind: target });
      if (!b.hidden) alternatives++;
    }
    chooseType.disabled = !alternatives;
    const varied = ['pie', 'treemap', 'funnel'].includes(kind);
    const count = varied ? Math.min(rows.length, colors.length) : kind === 'waterfall' ? 2 : 1;
    paints.forEach(({ row, picker, hex, fallback }, i) => {
      row.hidden = i >= count;
      const value = options?.palette?.[i] ?? fallback;
      picker.value = '#' + value;
      if (document.activeElement !== hex) hex.value = value;
    });
    chartOptions.hidden = kind === 'treemap' || kind === 'funnel';
    for (const { row, toggle, key } of switches) {
      row.hidden = varied && key !== 'legend';
      const active =
        options?.[key] ?? (key === 'legend' ? kind === 'pie' : key === 'labels' || kind !== 'bar');
      toggle.setAttribute('aria-checked', String(active));
      toggle.dataset.state = active ? 'checked' : 'unchecked';
    }
  }
  const background = block(cn ? '背景' : 'Fill');
  const fill = colorRow(
    background,
    'fill',
    cn ? '背景颜色' : 'Fill color',
    'FFFFFF',
    (fill) => change((s) => ({ fill, fillOpacity: s.fillOpacity ?? 100 }), canFill),
    'fillOpacity',
  );
  const ink = block(cn ? '文本颜色' : 'Text color');
  const color = colorRow(
    ink,
    'color',
    cn ? '文本颜色' : 'Text color',
    '243746',
    (color) => change((s) => ({ color, opacity: s.opacity ?? 100 })),
    'opacity',
  );
  const radius = block(cn ? '圆角' : 'Corners', 'radius');
  number(radius, 'radius', cn ? '半径（%）' : 'Radius (%)', 0, 50, (radius) =>
    change({ radius }, isRectangle),
  );
  const border = block(cn ? '边框' : 'Border', 'border');
  colorRow(border, 'border', cn ? '边框颜色' : 'Border color', '243746', (border) =>
    setBorder({ border }),
  );
  number(border, 'weight', cn ? '线宽（磅）' : 'Width (pt)', 0, 1584, (weight) =>
    setBorder({ weight }),
  );
  const dash = group(border);
  for (const [value, label, en] of [
    ['solid', '实线', 'Solid'],
    ['dash', '虚线', 'Dash'],
    ['dot', '点线', 'Dot'],
  ] as const)
    choice(dash, 'dash-' + value, cn ? label : en, 'dash', value);
  const shadow = block(cn ? '阴影' : 'Shadow', 'shadow');
  const levels = group(shadow);
  for (const [i, label] of (cn
    ? ['无', '轻微', '中等', '明显']
    : ['None', 'Soft', 'Medium', 'Strong']
  ).entries()) {
    const preset = button(
      'shadow-' + i,
      label,
      () =>
        change(
          i
            ? {
                shadow: '16283F',
                blur: i * 4,
                shadowOpacity: 15 + 10 * i,
                distance: i * 2,
                direction: 45,
              }
            : { shadow: 'none' },
          (item) => item.data?.kind !== 'table' && !item.complexEffects,
        ),
      levels,
    );
    bindings.push((style) =>
      preset.setAttribute(
        'aria-pressed',
        String(
          i ===
            (!style.shadow || style.shadow === 'none'
              ? 0
              : Math.min(3, Math.max(1, Math.round((style.blur ?? 8) / 4)))),
        ),
      ),
    );
  }
  const page = block(cn ? '背景' : 'Background');
  colorRow(page, 'page', cn ? '幻灯片背景' : 'Slide background', 'FFFFFF', o.paintPage);
  function reveal(field: HTMLInputElement) {
    panel.hidden = false;
    o.refresh();
    field.scrollIntoView({ block: 'center' });
    field.select();
  }
  const quickFont = button(
    'quick-font',
    cn ? '文字排版' : 'Typography',
    () => reveal(font),
    context,
  );
  const quickBold = button(
    'bold',
    cn ? '加粗' : 'Bold',
    () => change({ bold: !o.textStyle()?.bold }),
    context,
  );
  quickBold.dataset.action = 'quick-bold';
  const quickColor = button(
    'quick-color',
    cn ? '文本颜色' : 'Text color',
    () => reveal(color),
    context,
  );
  const quickFill = button('quick-fill', cn ? '背景颜色' : 'Fill', () => reveal(fill), context);
  let selectionKey = '';
  function update() {
    const items = o.selected();
    const key = items.map((item) => item.id).join(',');
    if (selectionKey !== key) {
      selectionKey = key;
      fonts.hidden = chartChoices.hidden = true;
      for (const section of panel.querySelectorAll<HTMLElement>('.deck-format-body')) {
        section.hidden = true;
        section.previousElementSibling?.setAttribute('aria-expanded', 'false');
      }
      o.panelBody.scrollTop = 0;
    }
    updateChart();
    page.hidden = items.length > 0;
    const selectedStyle = o.textStyle();
    const s = { ...(items[0] ? styleOf(items[0]) : {}), ...selectedStyle };
    quickBold.hidden = !selectedStyle;
    quickBold.setAttribute('aria-pressed', String(!!selectedStyle?.bold));
    const txt = items.length > 0 && items.every(hasText),
      paint = items.length > 0 && items.every(canFill);
    settings.setAttribute('aria-pressed', String(!panel.hidden));
    quickFont.hidden = quickColor.hidden = typography.hidden = ink.hidden = !txt;
    quickFill.hidden = background.hidden = !paint;
    radius.parentElement!.hidden = !items.some(isRectangle);
    border.parentElement!.hidden = !items.some((item) => item.data?.kind !== 'table');
    shadow.parentElement!.hidden = !items.some(
      (item) => item.data?.kind !== 'table' && !item.complexEffects,
    );
    if (!txt) fonts.hidden = true;
    for (const bind of bindings) bind(s);
  }
  return {
    update,
    toggleTextStyle(key: 'bold' | 'italic' | 'underline') {
      const items = o.selected().filter(hasText);
      if (items.length) change({ [key]: !items.every((item) => styleOf(item)[key]) });
    },
    closeMenu() {
      if (shapeTools.hidden) return false;
      shapeTools.hidden = true;
      shapes.focus();
      return true;
    },
    dispose: () => dialog.removeEventListener('pointerdown', outside),
  };
}
