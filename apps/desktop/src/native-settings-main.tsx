import { DesktopLabels } from '@kite-ai/ui/desktop/messages';
import { useLayoutEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { installNativeInputModality } from './native-input-modality';
import type { NativeSettingsOverlayBridge, NativeSettingsState } from './native-settings-bridge';
import { NativeSettingsWorkspace } from './native-settings-workspace';
import './native-tailwind.css';
import '@kite-ai/ui/desktop/style.css';
import './native-global-dialog.css';

function Settings({
  port,
  state,
}: {
  port: NativeSettingsOverlayBridge;
  state: NativeSettingsState;
}) {
  const { instanceId, theme } = state;
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }, [theme]);
  useLayoutEffect(() => {
    // Allow the committed dialog a frame before changing the backing renderer.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => port.presented(instanceId));
    });
    return () => cancelAnimationFrame(frame);
  }, [port, instanceId]);
  const bridge = useMemo(
    () => ({
      request: (request: import('./native-bridge').NativeRequest) =>
        port.request(instanceId, request),
      watch: (listener: (event: import('./native-bridge').NativeEvent) => void) =>
        port.watchPluginProgress(listener),
    }),
    [port, instanceId],
  );
  return (
    <NativeSettingsWorkspace
      bridge={bridge}
      state={state}
      retentionKey={port}
      onClose={() => port.action(instanceId, { type: 'close' })}
      onOpenArchived={(sessionId) => {
        if (state.storeId)
          port.action(instanceId, {
            type: 'openArchived',
            generation: state.generation,
            storeId: state.storeId,
            sessionId,
          });
      }}
      onEditorChange={(editor) => port.action(instanceId, { type: 'editor', editor })}
      onThemeChange={(theme) => port.action(instanceId, { type: 'theme', theme })}
      onSaved={(commit) =>
        port.action(instanceId, { type: 'saved', ...(commit ? { commit } : {}) })
      }
    />
  );
}

function NativeSettings({ port }: { port: NativeSettingsOverlayBridge }) {
  const [state, setState] = useState<NativeSettingsState | null>(null);
  useLayoutEffect(() => {
    const unwatch = port.watch(setState);
    port.ready();
    return unwatch;
  }, [port]);
  return state ? <Settings key={state.instanceId} port={port} state={state} /> : null;
}

const port = window.kiteSettingsOverlay;
if (/Macintosh|Mac OS X/i.test(navigator.userAgent))
  document.documentElement.dataset.settingsMacos = '';
else if (/Windows/i.test(navigator.userAgent)) {
  document.documentElement.dataset.platform = 'windows';
  let resolution: MediaQueryList | undefined;
  const updateDevicePixel = () => {
    const ratio = window.devicePixelRatio;
    document.documentElement.style.setProperty('--settings-device-pixel', `${1 / ratio}px`);
    resolution?.removeEventListener('change', updateDevicePixel);
    resolution = window.matchMedia(`(resolution: ${ratio}dppx)`);
    resolution.addEventListener('change', updateDevicePixel);
  };
  updateDevicePixel();
}
installNativeInputModality(document);
if (port) {
  document.documentElement.setAttribute('data-native-settings-view', '');
  createRoot(document.getElementById('root')!).render(
    <DesktopLabels>
      <NativeSettings port={port} />
    </DesktopLabels>,
  );
}
