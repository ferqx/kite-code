import {
  Add01Icon,
  AddCircleIcon,
  AddSquareIcon,
  AlignBottomIcon,
  AlignHorizontalCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  AlignTopIcon,
  AlignVerticalCenterIcon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowLeft02Icon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  ArrowUp02Icon,
  BarChartHorizontalIcon,
  BarChartIcon,
  Cancel01Icon,
  ChartAreaIcon,
  ChartHistogramIcon,
  ChartLineIcon,
  ChartScatterIcon,
  CircleIcon,
  CircleSlashIcon,
  Delete02Icon,
  DiamondIcon,
  Download04Icon,
  FloppyDiskIcon,
  FunnelIcon,
  GridViewIcon,
  Image02Icon,
  Layers01Icon,
  ListIcon,
  ListOrderedIcon,
  MoreVerticalIcon,
  PaintBucketIcon,
  PencilEdit02Icon,
  PieChartIcon,
  PlayIcon,
  RotateClockwiseIcon,
  ShapesIcon,
  SlidersHorizontalIcon,
  SparkleIcon,
  SquareIcon,
  SquareRoundCornerIcon,
  StarIcon,
  StopIcon,
  TableIcon,
  TextAlignCenterIcon,
  TextAlignJustifyIcon,
  TextAlignLeftIcon,
  TextAlignRightIcon,
  TextBoldIcon,
  TextColorIcon,
  TextFontIcon,
  TextIcon,
  TextItalicIcon,
  TextSquareIcon,
  TextStrikethroughIcon,
  TextUnderlineIcon,
  TriangleIcon,
  WaterfallDown01Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { ButtonGroup } from './components/ui/button-group';
import { Input } from './components/ui/input';
import { Switch } from './components/ui/switch';
import { editingMenuIcons } from './menu-icons';
import { Button, Textarea } from './ui';

export { Button as OfficeButton };

const previewIcons = {
  edit: PencilEdit02Icon,
  save: Download04Icon,
  play: PlayIcon,
  stop: StopIcon,
  down: ArrowDown01Icon,
};
export function PreviewIcon({ name }: { name: keyof typeof previewIcons }) {
  return (
    <HugeiconsIcon icon={previewIcons[name]} size={13} strokeWidth={1.75} aria-hidden="true" />
  );
}

// Isolated documents receive static markup. Native dialog retains modal focus
// and Escape handling without a React portal into the document.
function OfficeDialog() {
  return <dialog data-slot="dialog-content" />;
}

export function OfficePdfPage({ page, label }: { page: number; label: string }) {
  return (
    <Button variant="ghost" size="xs" data-page={page} aria-label={label}>
      <img loading="lazy" src={`page-${page}.png`} alt="" />
      <span>{page}</span>
    </Button>
  );
}

export function OfficeRequestControls() {
  return (
    <>
      <template data-inline-icons="">
        <HugeiconsIcon
          data-location-icon=""
          icon={Layers01Icon}
          size={13}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <HugeiconsIcon
          data-answer-icon=""
          icon={SparkleIcon}
          size={13}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <HugeiconsIcon
          data-stop-icon=""
          icon={StopIcon}
          size={13}
          fill="currentColor"
          aria-hidden="true"
        />
      </template>
      <Textarea rows={1} spellCheck={false} />
      <ButtonGroup>
        <Button data-cancel="" size="icon" variant="ghost">
          <HugeiconsIcon icon={Cancel01Icon} size={13} strokeWidth={1.75} aria-hidden="true" />
        </Button>
        <Button data-draft="" size="icon" variant="ghost">
          <HugeiconsIcon icon={AddCircleIcon} size={13} strokeWidth={1.75} aria-hidden="true" />
        </Button>
        <Button data-send="" size="icon" variant="default">
          <HugeiconsIcon icon={ArrowUp02Icon} size={13} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </ButtonGroup>
    </>
  );
}

const actions = {
  undo: editingMenuIcons.undo,
  redo: editingMenuIcons.redo,
  'insert-text': TextSquareIcon,
  shapes: AddSquareIcon,
  'format-panel': SlidersHorizontalIcon,
  image: Image02Icon,
  properties: MoreVerticalIcon,
  'inline-selection': SparkleIcon,
  'chart-options': BarChartIcon,
  'shape-options': ShapesIcon,
  'insert-table': TableIcon,
  'chart-bar': BarChartHorizontalIcon,
  'chart-line': ChartLineIcon,
  'chart-pie': PieChartIcon,
  'chart-area': ChartAreaIcon,
  'chart-scatter': ChartScatterIcon,
  'chart-histogram': ChartHistogramIcon,
  'chart-waterfall': WaterfallDown01Icon,
  'chart-funnel': FunnelIcon,
  'chart-treemap': GridViewIcon,
  'shape-rect': SquareIcon,
  'shape-roundRect': SquareRoundCornerIcon,
  'shape-ellipse': CircleIcon,
  'shape-triangle': TriangleIcon,
  'shape-diamond': DiamondIcon,
  'shape-rightArrow': ArrowRight02Icon,
  'shape-star5': StarIcon,
  bold: TextBoldIcon,
  italic: TextItalicIcon,
  underline: TextUnderlineIcon,
  strike: TextStrikethroughIcon,
  'paragraph-l': TextAlignLeftIcon,
  'paragraph-ctr': TextAlignCenterIcon,
  'paragraph-r': TextAlignRightIcon,
  'paragraph-just': TextAlignJustifyIcon,
  'list-none': CircleSlashIcon,
  'list-bullet': ListIcon,
  'list-number': ListOrderedIcon,
  'quick-color': TextColorIcon,
  'quick-fill': PaintBucketIcon,
  'quick-font': TextFontIcon,
  'font-list': ArrowDown01Icon,
  previous: ArrowLeft01Icon,
  next: ArrowRight01Icon,
  'edit-text': TextIcon,
  rotate: RotateClockwiseIcon,
  'hide-panel': Cancel01Icon,
  'add-slide': Add01Icon,
  'remove-slide': Delete02Icon,
  'pin-delete': Delete02Icon,
  'up-slide': ArrowLeft02Icon,
  'down-slide': ArrowRight02Icon,
  'align-0': AlignLeftIcon,
  'align-1': AlignHorizontalCenterIcon,
  'align-2': AlignRightIcon,
  'align-3': AlignTopIcon,
  'align-4': AlignVerticalCenterIcon,
  'align-5': AlignBottomIcon,
};

// Only static chrome crosses into the document sandbox. Labels and state are bound there.
export function officeControls() {
  return {
    dialog: <OfficeDialog />,
    group: <ButtonGroup />,
    chartSwitch: <Switch />,
    'save-copy': (
      <Button size="xs" variant="default">
        <HugeiconsIcon icon={FloppyDiskIcon} size={13} strokeWidth={1.75} aria-hidden="true" />
      </Button>
    ),
    'save-options': (
      <Button size="xs" variant="default">
        <HugeiconsIcon icon={ArrowDown01Icon} size={13} strokeWidth={1.75} aria-hidden="true" />
      </Button>
    ),
    field: <Input />,
    dataField: <Textarea rows={7} spellCheck={false} />,
    'data-apply': (
      <Button size="sm" variant="default">
        label
      </Button>
    ),
    'data-cancel': (
      <Button size="sm" variant="ghost">
        label
      </Button>
    ),
    'pin-save': (
      <Button size="xs" variant="default">
        label
      </Button>
    ),
    'pin-cancel': (
      <Button size="xs" variant="outline">
        label
      </Button>
    ),
    submenu: (
      <HugeiconsIcon icon={ArrowRight01Icon} size={13} strokeWidth={1.75} aria-hidden="true" />
    ),
    action: (
      <Button variant="ghost" size="xs">
        label
      </Button>
    ),
    ...Object.fromEntries(
      Object.entries(actions).map(([name, icon]) => [
        name,
        <Button key={name} variant="ghost" size="icon-sm">
          <HugeiconsIcon icon={icon} size={13} strokeWidth={1.75} aria-hidden="true" />
        </Button>,
      ]),
    ),
  };
}
