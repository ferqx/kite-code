import { release } from 'node:os';
import { inspectWindowsProduct } from './verify-windows-product';

export function matchesRunner(
  label: unknown,
  platform: unknown,
  arch: unknown,
  osRelease: unknown,
  product: unknown,
) {
  if (label === 'macos-15-arm64-github-hosted')
    return (
      platform === 'darwin' &&
      arch === 'arm64' &&
      typeof osRelease === 'string' &&
      /^24[.]\d+[.]\d+$/u.test(osRelease) &&
      product === null
    );
  if (platform !== 'win32' || arch !== 'x64' || product !== '3') return false;
  return (
    (label === 'windows-2022-x64-github-hosted' && osRelease === '10.0.20348') ||
    (label === 'windows-2025-x64-github-hosted' && osRelease === '10.0.26100')
  );
}

export function runnerEvidence() {
  const runnerClass = process.env.QUALIFICATION_RUNNER_CLASS;
  if (runnerClass === undefined) return {};
  if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted')
    throw Error('platform_runner_environment_invalid');
  const osRelease = release();
  const windowsProduct =
    process.platform === 'win32'
      ? String(inspectWindowsProduct(runnerClass.split('-x64-')[0]!).product)
      : null;
  if (!matchesRunner(runnerClass, process.platform, process.arch, osRelease, windowsProduct))
    throw Error('platform_runner_mismatch');
  return { runnerClass, osRelease, windowsProduct };
}
