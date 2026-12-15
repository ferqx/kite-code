import type { PluginProgress } from './plugin-bridge';
import '../../../packages/plugins/assets/styles/native-plugin-registration-progress.css';

const phaseLabels = {
  fetch: '正在获取插件文件',
  verify: '正在核对插件清单',
  register: '正在注册插件',
  confirm: '正在核对注册结果',
} satisfies Record<PluginProgress['phase'], string>;

export function NativePluginRegistrationProgress({ progress }: { progress: PluginProgress }) {
  const label = phaseLabels[progress.phase];
  const { completed, total } = progress.phase === 'register' ? progress : {};
  const count =
    completed !== undefined && total !== undefined && total > 0
      ? `${completed.toLocaleString()} / ${total.toLocaleString()} 个文件`
      : undefined;

  return (
    <div className="plugin-registration-progress">
      <div className="plugin-registration-labels">
        <span role="status">{label}</span>
        {count && <span className="plugin-registration-count">{count}</span>}
      </div>
      <progress
        aria-label={label}
        aria-valuetext={count}
        max={count ? total : undefined}
        value={count ? completed : undefined}
      />
    </div>
  );
}
