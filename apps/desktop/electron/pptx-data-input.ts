import { actionControl, control, element, zh } from './pptx-controls';
import { type DataBlock, type DataKind, sameTableDimensions, validData } from './pptx-data';

const names = {
  bar: ['条形图', 'Bar'],
  line: ['折线图', 'Line'],
  pie: ['饼图', 'Pie'],
  area: ['面积图', 'Area'],
  scatter: ['散点图', 'Scatter'],
  histogram: ['直方图', 'Histogram'],
  waterfall: ['瀑布图', 'Waterfall'],
  funnel: ['漏斗图', 'Funnel'],
  treemap: ['树形图', 'Treemap'],
  table: ['表格', 'Table'],
};
export const dataName = (kind: DataKind) => names[kind][zh() ? 0 : 1]!;
function initial(kind: DataKind) {
  if (kind === 'table')
    return zh()
      ? '项目\t数量\t占比\n甲\t60\t60%\n乙\t40\t40%'
      : 'Item\tQuantity\tShare\nA\t60\t60%\nB\t40\t40%';
  if (kind === 'histogram') return '5\n10\n11\n13\n14\n15\n15\n18\n20\n26';
  if (kind === 'scatter') return '1\t4\n2\t7\n3\t6\n4\t12\n5\t10';
  if (kind === 'funnel') return 'A\t100\nB\t70\nC\t46\nD\t20';
  if (kind === 'waterfall') return 'A\t40\nB\t25\nC\t-15\nD\t30';
  return 'A\t32\nB\t48\nC\t26\nD\t60';
}
export function dataInput(
  parent: HTMLDialogElement,
  kind: DataKind,
  apply: (data: DataBlock) => void,
  source?: DataBlock,
) {
  const cn = zh();
  const dialog = control<HTMLDialogElement>(parent, 'dialog');
  dialog.className = 'deck-data';
  const title = element(dialog, 'strong');
  title.textContent = dataName(kind);
  dialog.setAttribute('aria-label', title.textContent);
  const label = element(dialog, 'label');
  label.textContent =
    kind === 'table'
      ? cn
        ? '每行一条记录，列用制表符或逗号分隔'
        : 'Rows with tab or comma separated columns'
      : kind === 'histogram'
        ? cn
          ? '每行一个数值'
          : 'One number per line'
        : kind === 'scatter'
          ? 'X, Y'
          : cn
            ? '每行输入名称和数值，用制表符或逗号分隔'
            : 'Label and value per line, separated by tab or comma';
  const field = control<HTMLTextAreaElement>(label, 'dataField');
  field.value = source ? source.rows.map((row) => row.join('\t')).join('\n') : initial(kind);
  field.maxLength = 32000;
  const problem = element(dialog, 'div');
  problem.setAttribute('role', 'alert');
  problem.id = 'deck-data-error';
  field.setAttribute('aria-describedby', problem.id);
  field.oninput = () => {
    field.removeAttribute('aria-invalid');
    problem.textContent = '';
  };
  const actions = control<HTMLDivElement>(dialog, 'group');
  const cancel = actionControl(actions, 'data-cancel', cn ? '取消' : 'Cancel');
  const submit = actionControl(
    actions,
    'data-apply',
    source ? (cn ? '应用' : 'Apply') : cn ? '插入' : 'Insert',
  );
  cancel.onclick = (e) => {
    if (e.isTrusted) dialog.close();
  };
  submit.onclick = (e) => {
    if (!e.isTrusted) return;
    const content = field.value.replace(/\r/g, '');
    const lines = (source?.externalTable ? content : content.replace(/\n+$/, '')).split('\n');
    const rows = lines.map((line) =>
      line.includes('\t') || source?.externalTable
        ? line.split('\t')
        : line.split(/[,，]/).map((cell) => cell.trim()),
    );
    if (source?.externalTable && !sameTableDimensions(source, { kind, rows })) {
      field.setAttribute('aria-invalid', 'true');
      field.focus({ preventScroll: true });
      problem.textContent = cn
        ? '请保留原表格的行列数。'
        : 'Keep the original number of rows and columns.';
      return;
    }
    if (!validData({ kind, rows })) {
      field.setAttribute('aria-invalid', 'true');
      field.focus({ preventScroll: true });
      problem.textContent =
        kind === 'table'
          ? cn
            ? '各行列数需一致，最多 24 行、12 列。'
            : 'Use equal columns, up to 24 rows and 12 columns.'
          : cn
            ? '请检查数据列数、数值和行数。饼图、漏斗图和树形图需要正数。'
            : 'Check columns, numbers and row count. Pie, funnel and treemap need positive values.';
      return;
    }
    dialog.close();
    apply({ ...source, kind, rows, options: source?.options });
  };
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  field.select();
}
