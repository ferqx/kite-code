import type { Json } from '../storage/types';
import type { RecoveryProposal } from './diagnosis';

/** Only a pending, independently checked recovery can request this single-use decision. */
export function recoveryApproval(proposal: RecoveryProposal, input: Json) {
  const { grant, exitCode } = proposal;
  const recovery =
    grant.kind === 'native'
      ? exitCode === null
        ? 'native_start'
        : 'native_retry'
      : grant.network === 'local_ip'
        ? 'local_ip_retry'
        : undefined;
  if (!recovery) return;
  const detail =
    recovery === 'local_ip_retry'
      ? '在沙箱内重新运行一次。监听端口可能被局域网设备访问。'
      : (exitCode === null ? '命令尚未启动。' : '命令已停止，将重新运行一次。') +
        '使用当前 macOS 用户权限在真实目录运行，可访问工作区外文件、网络和系统服务。';
  return {
    definitionId: 'shell.command',
    definitionVersion: '1',
    input,
    policy: {
      reason: 'shell_recovery',
      recovery,
      ...(grant.kind === 'native'
        ? { executionScope: { filesystem: grant.filesystem, network: grant.network } }
        : {}),
      grant,
    },
    options: [
      { kind: 'once', optionId: 'once', presentation: { label: '仅此次', details: [detail] } },
    ],
  } satisfies Json;
}
