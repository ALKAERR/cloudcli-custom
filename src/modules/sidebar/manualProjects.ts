import { useSyncExternalStore } from 'react';

const key = 'cloudui.manualProjects.v2';
const defaults = [
  '0ae730ed-8b36-4625-8e18-4ce836db816a', // dshpentest
  '27773f9f-12fc-4129-bdab-7f7c97cf1c65', // gate-lab
];
function read() {
  try {
    const stored = localStorage.getItem(key);
    if (stored === null) {
      const previous = JSON.parse(localStorage.getItem('cloudui.manualProjects.v1') || '[]');
      const merged = new Set<string>([...defaults, ...(Array.isArray(previous) ? previous : [])]);
      try { localStorage.setItem(key, JSON.stringify([...merged])); } catch { /* memory only */ }
      return merged;
    }
    const ids = JSON.parse(stored);
    if (Array.isArray(ids)) return new Set<string>(ids);
  } catch { /* storage unavailable */ }
  return new Set(defaults);
}
let ids = read();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  function sync(event: StorageEvent) {
    if (event.key === key || !event.key) {
      ids = read();
      fn();
    }
  }
  window.addEventListener('storage', sync);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', sync);
  };
}
export function useManualProjects() {
  return useSyncExternalStore(subscribe, () => ids);
}
export function setManualProject(id: unknown, include = true) {
  if (typeof id !== 'string' || !id) return;
  ids = new Set(ids);
  if (include) ids.add(id);
  else ids.delete(id);
  try { localStorage.setItem(key, JSON.stringify([...ids])); } catch { /* memory only */ }
  listeners.forEach(fn => fn());
}
