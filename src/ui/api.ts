// The API of docs/design/api.yaml as the screens call it: Tauri's IPC in the
// app's window, HTTP to `vto-web` in a browser (a GET's arguments in the query).
// Every answer is `{status, body}`; an error body is `{error, message}`.

export type Reply = { status: number; body: any };
export type StreamEvent = { type: string; [key: string]: any };

type Invoke = (cmd: string, args?: unknown) => Promise<unknown>;

const COMMANDS: Record<string, string> = {
  'GET /account': 'get_google_account',
  'POST /account/sign-in': 'google_sign_in',
  'POST /account/sign-out': 'google_sign_out',
  'POST /privacy/open': 'open_privacy_policy',
  'POST /updates/check': 'check_updates',
  'POST /updates/dismiss': 'dismiss_update',
  'POST /updates/open': 'open_update',
  'POST /browser/open': 'browser_open',
  'GET /browser': 'get_browser',
  'GET /library/data': 'get_library',
  'POST /library/data': 'library_action',
  'DELETE /browser/site-data': 'clear_site_data',
  'GET /settings': 'get_settings',
  'PUT /settings/api-key': 'put_api_key',
  'DELETE /settings/api-key': 'delete_api_key',
  'PUT /settings/youtube-key': 'put_youtube_key',
  'DELETE /settings/youtube-key': 'delete_youtube_key',
  'GET /library/recommendations': 'playlist_recommendation',
  'POST /library/recommendations': 'playlist_recommendation',
  'POST /subtitles/tokenize': 'tokenize_subtitle',
  'POST /jobs': 'create_job',
  'GET /jobs': 'get_job',
  'GET /playback': 'get_job',
  'PUT /playback': 'get_job',
  // The companion's own lifecycle (it is bundled app content; site pages never get it).
  'POST /companion/action': 'companion_action',
  // A local app surface asks the screens window for its settings screen.
  'POST /settings/open': 'open_preferences',
};

const invoke = (): Invoke | undefined => (globalThis as any).__TAURI_INTERNALS__?.invoke;

/** True in the app's own window, where sites open in the app's webview. */
export const inApp = (): boolean => !!invoke();

const UNREACHABLE: Reply = { status: 0, body: { error: 'unreachable', message: '앱에 닿지 않습니다. 잠시 뒤에 다시 해 주세요.' } };

const LIBRARY_COMMANDS = new Set(['browser_open', 'get_browser', 'get_library', 'library_action', 'create_job', 'get_job', 'get_subtitles', 'video_summary', 'playlist_recommendation', 'tokenize_subtitle', 'video_explanations', 'get_explanation', 'create_explanation_turn', 'save_explanation_visual_state']);
let accountGeneration: number | undefined;
let accountEpoch = 0;
window.addEventListener('vto-account-changed', () => { accountGeneration = undefined; accountEpoch++; });
const ACCOUNT_CHANGED: Reply = { status: 409, body: { error: 'account_changed', message: '계정 상태가 바뀌었습니다. 화면을 다시 불러와 주세요.' } };

export async function request(method: string, path: string, body?: Record<string, unknown>): Promise<Reply> {
  const call = invoke();
  if (call) return viaIpc(call, method, path, body);
  let url = path;
  const init: RequestInit = { method };
  if (body && method === 'GET') {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(body)) if (v != null) q.set(k, String(v));
    url += `?${q}`;
  } else if (body) {
    init.body = JSON.stringify(body);
    init.headers = { 'Content-Type': 'application/json' };
  }
  let r: Response;
  try {
    r = await fetch(url, init);
  } catch {
    return UNREACHABLE;
  }
  let parsed: any = null;
  try {
    parsed = await r.json();
  } catch {
    // An error page without a JSON body: the status says enough.
  }
  return { status: r.status, body: parsed ?? {} };
}

/**
 * POST an explanation and receive its streamed events (`prose_delta`,
 * `diagram_loading`, `block_ready`, `slot_skipped`) while the final `Reply`
 * stays the same JSON body P23/P25 return. IPC uses a Tauri Channel argument;
 * the browser uses SSE (`?stream=1`). A server that answers plain JSON is
 * used as it is.
 */
export async function streamRequest(
  method: string,
  path: string,
  body: Record<string, unknown> | undefined,
  onEvent: (event: StreamEvent) => void,
): Promise<Reply> {
  const call = invoke();
  if (call) {
    const routed = routeFor(method, path, body);
    if (!routed) return request(method, path, body);
    return viaIpcStream(call, routed.cmd, routed.args, routed.scoped, onEvent);
  }
  return viaHttpStream(method, path, body, onEvent);
}

type Routed = { cmd: string; args: Record<string, unknown>; scoped: boolean };

function routeFor(method: string, path: string, body?: Record<string, unknown>): Routed | null {
  const subs = /^\/videos\/([^/]+)\/subtitles$/.exec(path);
  const summary = /^\/videos\/([^/]+)\/summary$/.exec(path);
  const explanations = /^\/videos\/([^/]+)\/explanations$/.exec(path);
  const conversation = /^\/explanations\/([0-9a-f]{32})$/.exec(path);
  const turns = /^\/explanations\/([0-9a-f]{32})\/turns$/.exec(path);
  const visual = /^\/explanations\/([0-9a-f]{32})\/visual-state$/.exec(path);
  const reason =
    subs && method === 'GET' ? 'get_subtitles'
    : summary && (method === 'GET' || method === 'POST') ? 'video_summary'
    : explanations && (method === 'GET' || method === 'POST') ? 'video_explanations'
    : conversation && method === 'GET' ? 'get_explanation'
    : turns && method === 'POST' ? 'create_explanation_turn'
    : visual && method === 'PUT' ? 'save_explanation_visual_state'
    : COMMANDS[`${method} ${path}`];
  if (!reason) return null;
  let args: Record<string, unknown> = subs ? { video_key: decodeURIComponent(subs[1]) } : path === '/library/data' && method === 'POST' ? { action: body } : (body ?? {});
  if (summary) args = { video_key: decodeURIComponent(summary[1]), summary_action: method === 'GET' ? 'get' : body?.again ? 'again' : 'make' };
  if (explanations) args = { ...(body ?? {}), video_key: decodeURIComponent(explanations[1]), explanation_action: method === 'GET' ? 'get' : 'create' };
  if (conversation || turns || visual) args = { ...(body ?? {}), conversation_id: (conversation ?? turns ?? visual)![1] };
  if (path === '/companion/action') args = { action: body ?? {} };
  if (path === '/library/recommendations' && method === 'GET') args = { ...args, recommendation_action: 'get' };
  if (path === '/playback') args = { ...args, playback_action: method === 'GET' ? 'get' : 'set' };
  return { cmd: reason, args, scoped: LIBRARY_COMMANDS.has(reason) };
}

/** Binds the request to the account generation the screen displayed. */
async function scope(call: Invoke, args: Record<string, unknown>, scoped: boolean, epoch: number): Promise<Record<string, unknown> | Reply> {
  if (!scoped) return args;
  const status: any = await call('get_google_account', {});
  if (epoch !== accountEpoch) return ACCOUNT_CHANGED;
  if (!Number.isSafeInteger(status?.generation)) return ACCOUNT_CHANGED;
  if (accountGeneration !== undefined && accountGeneration !== status.generation) {
    window.dispatchEvent(new CustomEvent('vto-account-changed'));
    return ACCOUNT_CHANGED;
  }
  accountGeneration = status.generation;
  return { ...args, account_generation: accountGeneration };
}

async function viaIpc(call: Invoke, method: string, path: string, body?: Record<string, unknown>): Promise<Reply> {
  const routed = routeFor(method, path, body);
  if (!routed) return { status: 404, body: { error: 'no_route', message: `${method} ${path}` } };
  const epoch = accountEpoch;
  try {
    const scoped = await scope(call, routed.args, routed.scoped, epoch);
    if ('status' in scoped && 'body' in scoped) return scoped as Reply;
    const result = await call(routed.cmd, scoped);
    if (routed.scoped && epoch !== accountEpoch) return ACCOUNT_CHANGED;
    return { status: 200, body: result };
  } catch (e: any) {
    if (routed.scoped && epoch !== accountEpoch) return ACCOUNT_CHANGED;
    // Commands reject with the API's error body, which carries its HTTP status.
    return { status: typeof e?.status === 'number' ? e.status : 500, body: typeof e === 'object' && e ? e : { message: String(e) } };
  }
}

async function viaIpcStream(call: Invoke, cmd: string, args: Record<string, unknown>, scoped: boolean, onEvent: (event: StreamEvent) => void): Promise<Reply> {
  const epoch = accountEpoch;
  const internals = (globalThis as any).__TAURI_INTERNALS__;
  let callbackId: number | undefined;
  let chunks: string[] = [];
  let sent = { ...args };
  // Tauri 2 wraps every channel message as { message, index } (and sends
  // { end: true, index } when the channel drops). Frames are delivered in
  // send order by index, and an event arriving after an account change is
  // dropped without touching the reader.
  let nextIndex = 0;
  const pending = new Map<number, unknown>();
  const handlePayload = (payload: any) => {
    if (scoped && epoch !== accountEpoch) return;
    try {
      if (payload && payload.$chunk) {
        chunks[payload.i] = String(payload.data ?? '');
        if (typeof payload.of === 'number' && payload.i === payload.of - 1) {
          const text = chunks.join('');
          chunks = [];
          onEvent(JSON.parse(text));
        }
        return;
      }
      onEvent(payload);
    } catch {
      // A malformed streamed event does not break the final reply.
    }
  };
  const receive = (envelope: any) => {
    if (!envelope || typeof envelope !== 'object') return;
    if (envelope.end === true) return;
    const index = envelope.index;
    if (typeof index === 'number') {
      if (index < nextIndex || pending.has(index)) return;
      pending.set(index, envelope.message);
      while (pending.has(nextIndex)) {
        const payload = pending.get(nextIndex);
        pending.delete(nextIndex);
        nextIndex++;
        handlePayload(payload);
      }
      return;
    }
    // A transport without the envelope (plain callback) passes the event itself.
    handlePayload(envelope.message !== undefined && envelope.type === undefined ? envelope.message : envelope);
  };
  try {
    const bound = await scope(call, args, scoped, epoch);
    if ('status' in bound && 'body' in bound) return bound as Reply;
    sent = bound as Record<string, unknown>;
    if (internals?.transformCallback) {
      callbackId = internals.transformCallback((envelope: any) => {
        try {
          receive(envelope);
        } catch {
          // A malformed streamed event does not break the final reply.
        }
      });
      sent = { ...sent, stream_channel: `__CHANNEL__:${callbackId}` };
    }
    const result = await call(cmd, sent);
    if (scoped && epoch !== accountEpoch) return ACCOUNT_CHANGED;
    return { status: 200, body: result };
  } catch (e: any) {
    if (scoped && epoch !== accountEpoch) return ACCOUNT_CHANGED;
    return { status: typeof e?.status === 'number' ? e.status : 500, body: typeof e === 'object' && e ? e : { message: String(e) } };
  } finally {
    if (callbackId !== undefined) internals?.unregisterCallback?.(callbackId);
  }
}

async function viaHttpStream(
  method: string,
  path: string,
  body: Record<string, unknown> | undefined,
  onEvent: (event: StreamEvent) => void,
): Promise<Reply> {
  const init: RequestInit = { method, headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' } };
  if (body) init.body = JSON.stringify(body);
  let r: Response;
  try {
    r = await fetch(`${path}?stream=1`, init);
  } catch {
    return UNREACHABLE;
  }
  const type = r.headers.get('content-type') ?? '';
  if (!type.includes('text/event-stream') || !r.body) {
    let parsed: any = null;
    try {
      parsed = await r.json();
    } catch {
      // A server without streaming answers the ordinary JSON reply.
    }
    return { status: r.status, body: parsed ?? {} };
  }
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let data = '';
  let result: Reply | null = null;
  const pushLine = (line: string) => {
    if (!line) {
      if (!data) return;
      const payload = data;
      data = '';
      try {
        const event = JSON.parse(payload);
        if (event?.type === 'result') result = { status: Number(event.status) || 200, body: event.body ?? {} };
        else onEvent(event);
      } catch {
        // Ignore an unreadable event; the final result still decides.
      }
    } else if (line.startsWith('data:')) {
      const part = line.slice(5).replace(/^ /, '');
      data = data ? `${data}\n${part}` : part;
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      let index: number;
      while ((index = pending.indexOf('\n')) >= 0) {
        pushLine(pending.slice(0, index).replace(/\r$/, ''));
        pending = pending.slice(index + 1);
      }
    }
    pending += decoder.decode();
    if (pending.trim()) pushLine(pending.replace(/\r$/, ''));
    pushLine('');
    return result ?? UNREACHABLE;
  } catch {
    // A reset or cut stream is an unreachable reply, like a failed request;
    // the reader clears its busy state and shows the failure.
    void reader.cancel().catch(() => {});
    return UNREACHABLE;
  }
}

/** Won with at most one decimal, as the cost is shown. */
export function won(krw: number | null | undefined): string {
  return `${(krw ?? 0).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}원`;
}
