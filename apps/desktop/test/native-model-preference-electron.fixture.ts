import { join } from 'node:path';
import { app } from 'electron';
import { createNativeRootWindow } from '../electron/native-root-window';

const url = process.argv.find((value) => value.startsWith('--fixture-url='))!.slice(14);
void app.whenReady().then(async () => {
  const window = createNativeRootWindow({
    width: 900,
    height: 600,
    title: '新对话不继承模型验证',
    webPreferences: {
      preload: join(app.getAppPath(), 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  await window.loadURL(url);
});
app.on('window-all-closed', () => app.quit());
