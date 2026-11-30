import './node-workspaces';

try {
  const { runDaemonProcess } = await import('@kite-ai/service/daemon-main');
  await runDaemonProcess();
} catch {
  process.stderr.write(`${JSON.stringify({ code: 'daemon_process_failed' })}\n`);
  process.exitCode = 1;
}
