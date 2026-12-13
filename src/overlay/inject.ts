// The app's initialization script for site pages, run in every frame: mounts
// the overlay on the page's main <video> (`page.ts`) and bridges its requests
// to the site commands P6-P8 and P27. Built into one IIFE by
// `vite build -c vite.overlay.config.ts` (the app's build.rs).

import type { Reply, Request } from './index';
import { startPage } from './page';
import { signInHelp } from './signin';

type Invoke = (cmd: string, args?: unknown) => Promise<unknown>;

/** Google's sign-in pages never get the overlay, only the skip button (R22, R23). */
const SIGN_IN_HOSTS = ['accounts.google.com', 'accounts.youtube.com'];

// Only the top frame has a native request channel. Child players forward
// through page.ts so the host can bind every request to the top document.
function siteInvoke(): Invoke | undefined {
  const port = (window as any).vtoSite;
  if (window !== window.top || !port?.postMessage) return;
  let next = 0;
  const pending = new Map<number, (reply: any) => void>();
  port.onmessage = (event: MessageEvent) => {
    const reply = JSON.parse(event.data);
    pending.get(reply.id)?.(reply);
  };
  return (cmd, args) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Site request timed out')); }, 120000);
    pending.set(id, reply => {
      clearTimeout(timer);
      pending.delete(id);
      if (reply.ok) resolve(reply.body);
      else reject(reply.error);
    });
    port.postMessage(JSON.stringify({ id, cmd, args }));
  });
}
const android = siteInvoke();
const invoke = (): Invoke | undefined => android ?? (window as any).__TAURI_INTERNALS__?.invoke;
let owner: number | undefined;
let retired = false;
window.addEventListener('vto-account-changed', () => { retired = true; });

export const request: Request = async (method, path, body) => {
  let cmd: string;
  let args: Record<string, unknown> = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
  const subs = /^\/videos\/([^/]+)\/subtitles$/.exec(path);
  if (method === 'POST' && path === '/jobs') cmd = 'create_job';
  else if (method === 'GET' && path === '/jobs') cmd = 'get_job';
  else if (method === 'POST' && path === '/player/report') {
    cmd = 'player_report';
    // The command takes the report as one value; the account ticket rides beside it.
    args = { report: args };
  }
  else if (path === '/playback' && (method === 'GET' || method === 'PUT')) {
    cmd = 'get_job'; args = {...args, playback_action:method === 'GET' ? 'get' : 'set'};
  }
  else if (method === 'GET' && subs) {
    cmd = 'get_subtitles';
    args = { video_key: decodeURIComponent(subs[1]) };
  } else return { status: 404, body: { error: 'no_route', message: `${method} ${path}` } };
  const call = invoke();
  if (!call) return { status: 503, body: { error: 'no_app', message: '앱 안에서만 쓸 수 있습니다.' } };
  const changed: Reply = { status: 409, body: { error:'account_changed', message:'계정 상태가 바뀌었습니다. 앱에서 영상을 다시 열어 주세요.' } };
  if (retired) return changed;
  try {
    const result = await call(cmd, {...args, account_generation:owner});
    return retired ? changed : { status: 200, body: result };
  } catch (e: any) {
    if (retired) return changed;
    // Any narrow command can be the first to meet the account transition (a
    // page loaded while the account was still restoring). Learn the ticket from
    // whichever answer carries it and retry once with it; the same generation
    // coming back again means the retry failed, not that another is needed.
    if (e?.error === 'account_required' && Number.isSafeInteger(e.account_generation) && owner !== e.account_generation) {
      owner = e.account_generation;
      return request(method, path, body);
    }
    if (e?.error === 'account_changed') {
      retired = true;
      window.dispatchEvent(new Event('vto-account-changed'));
    }
    // Commands reject with the API's error body, which carries its HTTP status.
    return { status: typeof e?.status === 'number' ? e.status : 403, body: e } as Reply;
  }
};

function start() {
  const top = window.top === window ? null : window.top;
  if (SIGN_IN_HOSTS.includes(location.hostname)) {
    if (!top) signInHelp({ store: sessionStorage, go: (u) => location.assign(u) });
    return;
  }
  startPage({ top, request });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
