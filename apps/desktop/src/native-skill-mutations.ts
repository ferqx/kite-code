import type { NativeSettingsRequestPort, NativeSkillsScope } from './native-bridge';

type Listener = NativeSkillsScope & { changed: (kind?: 'enablement') => void };
const listeners = new WeakMap<NativeSettingsRequestPort, Set<Listener>>();

// A mutation can outlive its settings page. Only the current matching reader refreshes.
export function watchNativeSkillMutations(
  bridge: NativeSettingsRequestPort,
  scope: NativeSkillsScope,
  changed: (kind?: 'enablement') => void,
) {
  let subscribers = listeners.get(bridge);
  if (!subscribers) {
    subscribers = new Set();
    listeners.set(bridge, subscribers);
  }
  const listener = { ...scope, changed };
  subscribers.add(listener);
  return () => {
    if (!subscribers.delete(listener)) return;
    if (!subscribers.size) listeners.delete(bridge);
  };
}

export function notifyNativeSkillMutation(
  bridge: NativeSettingsRequestPort,
  scope: NativeSkillsScope,
  kind?: 'enablement',
) {
  for (const listener of listeners.get(bridge) ?? []) {
    if (listener.generation === scope.generation && listener.storeId === scope.storeId)
      listener.changed(kind);
  }
}
