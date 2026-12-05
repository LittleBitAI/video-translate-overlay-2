// How the app-owned companion reaches the app. On Windows the page is a Tauri
// webview and `../ui/api` speaks Tauri IPC. On Android the companion is a
// native WebView outside Tauri, so Kotlin installs `window.vtoBridge`
// (a `WebMessageListener`): each command travels to Rust through the Android
// plugin and its reply returns over the same narrow channel. Rust accepts only
// the commands the Windows companion capability allows; the site page has no
// such channel at all.
//
// The bridge is made to look like Tauri's invoke, so `../ui/api` — including
// the account ticket it attaches to every library command — runs unchanged.

import { request as appRequest } from '../ui/api';
import type { Reply } from '../ui/explainer/types';

type Bridge = {
  postMessage(message: string): void;
  onmessage: ((event: MessageEvent) => void) | null;
};

const bridge = (): Bridge | null => (globalThis as any).vtoBridge ?? null;

/** True inside the Android companion WebView, read before the bridge is installed. */
export const androidCompanion: boolean = !!bridge() && !(globalThis as any).__TAURI_INTERNALS__?.invoke;

type Pending = { resolve: (value: unknown) => void; reject: (error: unknown) => void; timer: ReturnType<typeof setTimeout> };
const pending = new Map<number, Pending>();
let nextId = 1;

/** Installs the bridge as this page's Tauri invoke. Call before mounting. */
export function installBridge(): void {
  const channel = bridge();
  if (!channel || (globalThis as any).__TAURI_INTERNALS__?.invoke) return;
  channel.onmessage = (event: MessageEvent) => {
    let m: any;
    try { m = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
    const waiting = m && pending.get(m.id);
    if (!waiting) return;
    pending.delete(m.id);
    clearTimeout(waiting.timer);
    if (m.ok) waiting.resolve(m.body);
    else waiting.reject(m.error ?? { status: 500, message: '설명을 불러오지 못했습니다.' });
  };
  (globalThis as any).__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: unknown) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        // A provider call may take up to three minutes; the Rust side keeps
        // its own timeout, so this only bounds a dead bridge.
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ status: 0, body: { error: 'unreachable', message: '앱에 닿지 않습니다. 잠시 뒤에 다시 시도해 주세요.' } });
        }, 190_000);
        pending.set(id, { resolve, reject, timer });
        channel.postMessage(JSON.stringify({ id, cmd, args: args ?? {} }));
      }),
  };
}

/** The companion's requests: the shared client, over IPC or over the bridge. */
export const request = appRequest as (method: string, path: string, body?: Record<string, unknown>) => Promise<Reply>;
