// Overlay contract tests. They run in Chromium (the engine of Android WebView
// and WebView2) and load the overlay at run time from `src/overlay/index.ts`,
// which must export:
//
//   mountOverlay({
//     video: HTMLVideoElement,     // the page's main video
//     pageUrl: string,
//     title: string,
//     mediaUrl: string | null,
//     request: (method: string, path: string, body?: unknown)
//       => Promise<{ status: number; body: any }>,   // P6, P7, P8 of docs/design/api.yaml
//   }): { destroy(): void } | Promise<{ destroy(): void }>
//
// The overlay's 영상감지 button carries `data-vto="detect"` and the subtitle box
// `data-vto="subtitle"` (light DOM or an open shadow root). A subtitle counts as
// shown when that box is visible and its text is not empty.

import { expect, onTestFinished, test, vi } from 'vitest';
import { page } from 'vitest/browser';

type Reply = { status: number; body: any };
type Call = { method: string; path: string; body?: any };
type Mount = (opts: {
  video: HTMLVideoElement;
  pageUrl: string;
  title: string;
  mediaUrl: string | null | (() => string | null | Promise<string | null>);
  request: (method: string, path: string, body?: unknown) => Promise<Reply>;
}) => { destroy(): void } | Promise<{ destroy(): void }>;

const OVERLAY_MODULE = '/src/overlay/index.ts';
const YT = 'https://www.youtube.com/watch?v=overlay0001';
const TITLE = 'Attention Is All You Need, explained';
const VIDEO_KEY = 'vk-overlay-0001';
const MAIN_MS = 120_000;
const CUES = [
  { seq: 1, start_ms: 1_000, end_ms: 3_000, text_ko: '첫 번째 문장입니다.' },
  { seq: 2, start_ms: 5_000, end_ms: 8_000, text_ko: '두 번째 문장입니다.' },
  { seq: 3, start_ms: 60_000, end_ms: 63_000, text_ko: '뒤쪽에서 나오는 문장입니다.' },
  { seq: 4, start_ms: 70_000, end_ms: 72_000, text_ko: '더 뒤쪽의 문장입니다.' },
];
const LONG_CUE = {
  seq: 1,
  start_ms: 2_000,
  end_ms: 6_000,
  text_ko:
    '이 강의에서는 트랜스포머의 어텐션 메커니즘이 긴 문맥에서 어떻게 계산량을 줄이는지, 그리고 그 과정에서 생기는 근사 오차를 어떻게 다루는지 차례대로 설명합니다.',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function mountOverlay(opts: Parameters<Mount>[0]) {
  const mod = await import(/* @vite-ignore */ OVERLAY_MODULE);
  if (typeof mod.mountOverlay !== 'function') throw new Error(`${OVERLAY_MODULE} does not export mountOverlay`);
  const handle = await (mod.mountOverlay as Mount)(opts);
  let destroyed = false;
  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    handle?.destroy?.();
  };
  onTestFinished(destroy);
  return { destroy };
}

/** A page with a player whose clock the test drives. */
function makePlayer(durationS: number) {
  document.body.innerHTML = '';
  document.body.style.margin = '0';
  const player = document.createElement('div');
  player.id = 'movie_player';
  player.className = 'html5-video-player';
  player.style.cssText = 'position:relative;width:100%;max-width:1280px;aspect-ratio:16/9;background:#000';
  const video = document.createElement('video');
  video.style.cssText = 'display:block;width:100%;height:100%';
  player.append(video);
  const below = document.createElement('p');
  below.textContent = 'Lecture description and comments.';
  document.body.append(player, below);

  const state = { time: 0, duration: durationS, paused: true, seeking: false, rate: 1 };
  const writes: string[] = [];
  const define = (name: string, get: () => unknown, set?: (v: any) => void) =>
    Object.defineProperty(video, name, { configurable: true, get, set });
  define('currentTime', () => state.time, (v) => { writes.push(`currentTime=${v}`); state.time = Number(v); });
  define('playbackRate', () => state.rate, (v) => { writes.push(`playbackRate=${v}`); state.rate = Number(v); });
  define('duration', () => state.duration);
  define('paused', () => state.paused);
  define('seeking', () => state.seeking);
  define('readyState', () => 4);
  video.play = async () => { writes.push('play()'); };
  video.pause = () => { writes.push('pause()'); };
  const fire = (...names: string[]) => names.forEach((n) => video.dispatchEvent(new Event(n)));

  return {
    player,
    video,
    writes,
    play(at: number) { state.time = at; state.paused = false; fire('play', 'playing', 'timeupdate'); },
    tick(at: number) { state.time = at; fire('timeupdate'); },
    seek(at: number) {
      state.seeking = true; fire('seeking');
      state.time = at; state.seeking = false; fire('seeked', 'timeupdate');
    },
    pause() { state.paused = true; fire('pause', 'timeupdate'); },
    /** The element switches to another media (an ad, or back to the lecture). */
    load(seconds: number) {
      state.duration = seconds; state.time = 0;
      fire('emptied', 'loadstart', 'durationchange', 'loadedmetadata', 'loadeddata', 'canplay');
    },
  };
}

function fakeBackend(handle: (call: Call) => Reply | Promise<Reply>) {
  const calls: Call[] = [];
  const request = async (method: string, path: string, body?: unknown): Promise<Reply> => {
    // This fixture models jobs; player reporting is exercised by companion tests.
    if (path === '/player/report') return { status: 404, body: {} };
    const call = { method: method.toUpperCase(), path, body };
    calls.push(call);
    return structuredClone(await handle(call));
  };
  return { calls, request };
}

const route = (c: Call) => `${c.method} ${c.path.split('?')[0]}`;
const job = (stage: string, percent: number) => ({
  job_id: 'job-0001', video_key: VIDEO_KEY, title: TITLE, stage, percent, failure_reason: null,
  input_amount: 0, output_amount: 0, cost_krw: 0, notified: stage === 'ready',
});
const subtitlesBody = (cues: unknown[]) => ({ video_key: VIDEO_KEY, duration_ms: MAIN_MS, source_language: 'en', cues });

/** A video whose subtitles are already made. */
function readyBackend() {
  return fakeBackend((c) => {
    switch (route(c)) {
      case 'POST /jobs': return { status: 200, body: { job_id: 'job-0001', video_key: VIDEO_KEY, stage: 'ready', reused: true } };
      case 'GET /jobs': return { status: 200, body: job('ready', 100) };
      case `GET /videos/${VIDEO_KEY}/subtitles`: return { status: 200, body: subtitlesBody(CUES) };
      default: return { status: 404, body: { error: 'not found' } };
    }
  });
}

test('player fullscreen hides the injected amount and restores the current job cost', async () => {
  const player = makePlayer(MAIN_MS / 1000);
  const backend = readyBackend();
  await mountOverlay({video: player.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request});
  const cost = () => deepAll('[data-vto="cost"]')[0] as HTMLElement;
  await expect.poll(() => cost()?.innerText).toContain('원');
  const amount = cost().textContent;
  try {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: player.video.parentElement });
    document.dispatchEvent(new Event('fullscreenchange'));
    await expect.poll(() => cost().hidden).toBe(true);
  } finally {
    Reflect.deleteProperty(document, 'fullscreenElement');
    document.dispatchEvent(new Event('fullscreenchange'));
  }
  await expect.poll(() => cost().hidden).toBe(false);
  expect(cost().textContent).toBe(amount);
});

test('an account change clears visible subtitles and rejects a late subtitle reply until the video is reopened', async () => {
  const player = makePlayer(MAIN_MS / 1000);
  player.seek(2);
  let reply: ((body: Reply) => void) | undefined;
  const backend = fakeBackend(c => route(c) === 'GET /jobs' ? {status:200, body:job('ready', 100)}
    : new Promise(resolve => { reply = resolve; }));
  await mountOverlay({video:player.video, pageUrl:YT, title:TITLE, mediaUrl:null, request:backend.request});
  await expect.poll(() => !!reply).toBe(true);
  window.dispatchEvent(new Event('vto-account-changed'));
  reply!({status:200, body:subtitlesBody(CUES)});
  await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent).toContain('앱에서 영상을 다시 열어 주세요');
  expect(shownSubtitle()).toBe('');
  expect((deepAll('[data-vto="detect"]')[0] as HTMLButtonElement).disabled).toBe(true);
  expect(backend.calls.filter(c => c.method === 'POST')).toHaveLength(0);
});

test('the downloading stage names the speech model while it is fetched, then the audio', async () => {
  const player = makePlayer(MAIN_MS / 1000);
  let preparing = true;
  const backend = fakeBackend(c => route(c) === 'GET /jobs'
    ? { status: 200, body: { ...job('downloading', 20), preparing_model: preparing } }
    : { status: 404, body: { error: 'not found' } });
  await mountOverlay({ video: player.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request });
  const status = () => deepAll('[data-vto="status"]')[0]?.textContent;
  await expect.poll(status).toBe('음성 인식 모델 준비 중(처음 한 번) 20%');
  preparing = false;
  await expect.poll(status, { timeout: 2500 }).toBe('오디오 내려받는 중 20%');
});

test('ready subtitles offer translation repair without fetching or rewriting the audio', async () => {
  const player = makePlayer(MAIN_MS / 1000);
  const backend = readyBackend();
  await mountOverlay({ video: player.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request });
  const detect = () => deepAll('[data-vto="detect"]')[0] as HTMLButtonElement;
  await expect.poll(() => detect()?.textContent).toBe('다시 번역');
  expect(detect().title).toContain('API 비용');
  detect().click();
  await expect.poll(() => backend.calls.filter(c => c.method === 'POST').length).toBe(1);
  expect(backend.calls.find(c => c.method === 'POST')?.body).toEqual({ page_url: YT, retranslate: true });
  await expect.poll(() => detect()?.disabled).toBe(false);
});

test.each(['ready', 'failed'])('deleting another video preserves cues through a failed refresh: %s', async stage => {
  const player = makePlayer(MAIN_MS / 1000);
  let failing = false;
  const backend = fakeBackend(c => c.path === '/jobs'
    ? failing ? {status: 500, body: {message: 'Unavailable'}} : {status: 200, body: job(stage, 100)}
    : {status: 200, body: subtitlesBody(CUES)});
  await mountOverlay({video: player.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request});
  player.seek(1.5);
  await expect.poll(shownSubtitle).toBe(CUES[0].text_ko);
  const reads = backend.calls.filter(c => c.path === '/jobs').length;
  failing = true;
  window.dispatchEvent(new CustomEvent('vto-video-deleted', {detail: 'other-video'}));
  await expect.poll(() => backend.calls.filter(c => c.path === '/jobs').length, {timeout: 2500}).toBeGreaterThan(reads);
  expect(shownSubtitle()).toBe(CUES[0].text_ko);
  expect(backend.calls.filter(c => c.path.endsWith('/subtitles'))).toHaveLength(1);
  expect(backend.calls.filter(c => c.method === 'POST')).toHaveLength(0);
});

test.each(['ready', 'failed'])('deletion rejects a late saved-subtitle response and status: %s', async (stage) => {
  const player=makePlayer(MAIN_MS/1000);
  let deleted=false;
  let reply: (r: Reply) => void=()=>{};
  let requested=false;
  const request = async (method: string,path: string): Promise<Reply> => {
    if(path==='/jobs') return deleted ? {status:410,body:{message:'Deleted',deletion_token:'new-token'}} : {status:200,body:job(stage,100)};
    requested=true;
    return new Promise(resolve=>{reply=resolve;});
  };
  await mountOverlay({video:player.video,pageUrl:YT,title:TITLE,mediaUrl:null,request});
  player.seek(1.5);
  await expect.poll(()=>requested).toBe(true);
  deleted=true;
  window.dispatchEvent(new CustomEvent('vto-video-deleted',{detail:VIDEO_KEY}));
  await expect.poll(()=>deepAll('[data-vto="status"]')[0]?.textContent).toBe('Deleted');
  reply({status:200,body:subtitlesBody(CUES)});
  await sleep(50);
  expect(shownSubtitle()).toBe('');
  expect(deepAll('[data-vto="status"]')[0]?.textContent).toBe('Deleted');
  expect(deepAll('[data-vto="detect"]')[0]?.textContent).toBe('영상감지');
});

test('deletion before the first job response cannot revive that video', async () => {
  const player = makePlayer(MAIN_MS / 1000);
  let first = true;
  let resolveJob: (reply: Reply) => void = () => {};
  const backend = fakeBackend(c => {
    if (c.path === '/jobs') {
      if (first) { first = false; return new Promise(resolve => { resolveJob = resolve; }); }
      return {status: 410, body: {message: 'Deleted', deletion_token: 'new-token'}};
    }
    return {status: 200, body: subtitlesBody(CUES)};
  });
  await mountOverlay({video: player.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request});
  player.seek(1.5);
  await expect.poll(() => first).toBe(false);
  window.dispatchEvent(new CustomEvent('vto-video-deleted', {detail: VIDEO_KEY}));
  resolveJob({status: 200, body: job('ready', 100)});
  await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent, {timeout: 2500}).toBe('Deleted');
  expect(shownSubtitle()).toBe('');
  expect(backend.calls.filter(c => c.path.endsWith('/subtitles'))).toHaveLength(0);
});

test.each(['known', 'unknown'])('confirmed recreation replaces earlier deletion markers: %s identity', async identity => {
  const player = makePlayer(MAIN_MS / 1000);
  let state = identity === 'known' ? 'ready' : 'pending';
  let resolveJob: ((answer: Reply) => void) | undefined;
  let allow = false;
  const backend = fakeBackend(c => {
    if (c.method === 'POST') { state = 'recreated'; return {status: 200, body: job('ready', 100)}; }
    if (c.path === '/jobs') {
      if (state === 'pending') return new Promise(resolve => { resolveJob = resolve; });
      return state === 'deleted' ? {status: 410, body: {message: 'Deleted', deletion_token: 'new-token'}}
        : {status: 200, body: job('ready', 100)};
    }
    return {status: 200, body: subtitlesBody(CUES)};
  });
  const consent = vi.spyOn(window, 'confirm').mockImplementation(() => allow);
  onTestFinished(() => consent.mockRestore());
  await mountOverlay({video: player.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request});
  player.seek(1.5);
  if (identity === 'known') await expect.poll(shownSubtitle).toBe(CUES[0].text_ko);
  else await expect.poll(() => !!resolveJob).toBe(true);
  state = 'deleted';
  window.dispatchEvent(new CustomEvent('vto-video-deleted', {detail: VIDEO_KEY}));
  resolveJob?.({status: 410, body: {message: 'Deleted', deletion_token: 'new-token'}});
  await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent).toBe('Deleted');
  const detect = deepAll('[data-vto="detect"]')[0] as HTMLButtonElement;
  detect.click();
  expect(backend.calls.filter(c => c.method === 'POST')).toHaveLength(0);
  expect(shownSubtitle()).toBe('');
  allow = true; detect.click();
  await expect.poll(shownSubtitle).toBe(CUES[0].text_ko);
  const posts = backend.calls.filter(c => c.method === 'POST');
  expect(posts).toHaveLength(1);
  expect(posts[0].body.deletion_token).toBe('new-token');
});

test('deletion after consent still rejects a late creation response', async () => {
  const player = makePlayer(MAIN_MS / 1000);
  let resolveCreation: ((answer: Reply) => void) | undefined;
  let latest = false;
  const backend = fakeBackend(c => c.method === 'POST' ? new Promise(resolve => { resolveCreation = resolve; })
    : c.path === '/jobs' ? {status: 410, body: {message: latest ? 'Deleted again' : 'Deleted', deletion_token: 'new-token'}}
    : {status: 200, body: subtitlesBody(CUES)});
  const consent = vi.spyOn(window, 'confirm').mockReturnValue(true);
  onTestFinished(() => consent.mockRestore());
  await mountOverlay({video: player.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request});
  player.seek(1.5);
  await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent).toBe('Deleted');
  (deepAll('[data-vto="detect"]')[0] as HTMLButtonElement).click();
  await expect.poll(() => !!resolveCreation).toBe(true);
  latest = true;
  window.dispatchEvent(new CustomEvent('vto-video-deleted', {detail: VIDEO_KEY}));
  resolveCreation!({status: 200, body: job('ready', 100)});
  await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent, {timeout: 2500}).toBe('Deleted again');
  expect(shownSubtitle()).toBe('');
  expect(backend.calls.filter(c => c.path.endsWith('/subtitles'))).toHaveLength(0);
  expect(backend.calls.filter(c => c.method === 'POST')).toHaveLength(1);
});

test.each(['recreation', 'retranslation'])(
  'an older job read cannot erase the replacement: %s', async operation => {
  const player = makePlayer(MAIN_MS / 1000);
  let state = 'ready';
  let oldRead: ((answer: Reply) => void) | undefined;
  let resolveCreation: ((answer: Reply) => void) | undefined;
  const backend = fakeBackend(c => {
    if (c.method === 'POST') return new Promise(resolve => { resolveCreation = resolve; });
    if (c.path === '/jobs') {
      if (state === 'hold') return new Promise(resolve => { oldRead = resolve; });
      if (state === 'deleted') return {status: 410, body: {message: 'Deleted', deletion_token: 'new-token'}};
      return {status: 200, body: job('ready', 100)};
    }
    return {status: 200, body: subtitlesBody(CUES)};
  });
  const consent = vi.spyOn(window, 'confirm').mockReturnValue(true);
  onTestFinished(() => consent.mockRestore());
  await mountOverlay({video: player.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request});
  player.seek(1.5);
  await expect.poll(shownSubtitle).toBe(CUES[0].text_ko);
  if (operation === 'recreation') {
    state = 'deleted'; window.dispatchEvent(new CustomEvent('vto-video-deleted', {detail: VIDEO_KEY}));
    await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent).toBe('Deleted');
  }
  const detect = deepAll('[data-vto="detect"]')[0] as HTMLButtonElement;
  state = 'hold'; document.dispatchEvent(new Event('visibilitychange'));
  await expect.poll(() => !!oldRead).toBe(true);
  detect.click();
  await expect.poll(() => !!resolveCreation).toBe(true);
  state = 'recreated'; resolveCreation!({status: 200, body: job('ready', 100)});
  await expect.poll(shownSubtitle).toBe(CUES[0].text_ko);
  oldRead!({status: 410, body: {message: 'Old deletion', deletion_token: 'old-token'}});
  await sleep(50);
  expect(shownSubtitle()).toBe(CUES[0].text_ko);
  const posts = backend.calls.filter(c => c.method === 'POST');
  expect(posts).toHaveLength(1);
  if (operation === 'retranslation') expect(posts[0].body.retranslate).toBe(true);
});

test.each(['media', 'advertisement', 'creation', 'retranslation'].flatMap(phase => ['interval', 'visibility'].map(trigger => ({phase, trigger}))))(
  'confirmed recreation owns the attempt while waiting for $phase across $trigger polling', async ({phase, trigger}) => {
  const player = makePlayer(MAIN_MS / 1000);
  let resolveMedia: ((url: string | null) => void) | undefined;
  let resolveCreation: ((answer: Reply) => void) | undefined;
  const backend = fakeBackend(c => c.method === 'POST'
    ? new Promise(resolve => { resolveCreation = resolve; })
    : c.path === '/jobs' ? phase === 'retranslation' ? {status: 200, body: job('ready', 100)}
      : {status: 410, body: {message: 'Deleted', deletion_token: 'new-token'}}
    : {status: 200, body: subtitlesBody(CUES)});
  const consent = vi.spyOn(window, 'confirm').mockReturnValue(true);
  onTestFinished(() => consent.mockRestore());
  await mountOverlay({video: player.video, pageUrl: YT, title: TITLE,
    mediaUrl: phase === 'media' ? () => new Promise(resolve => { resolveMedia = resolve; }) : null,
    request: backend.request});
  player.seek(1.5);
  if (phase === 'retranslation') await expect.poll(shownSubtitle).toBe(CUES[0].text_ko);
  else await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent).toBe('Deleted');
  if (phase === 'advertisement') player.player.classList.add('ad-showing');
  const reads = backend.calls.filter(c => c.method === 'GET' && c.path === '/jobs').length;
  const detect = deepAll('[data-vto="detect"]')[0] as HTMLButtonElement;
  detect.click();
  if (phase === 'media') await expect.poll(() => !!resolveMedia).toBe(true);
  if (phase === 'creation' || phase === 'retranslation') await expect.poll(() => !!resolveCreation).toBe(true);
  if (trigger === 'visibility') document.dispatchEvent(new Event('visibilitychange'));
  await sleep(trigger === 'interval' ? 1150 : 50);
  expect(detect.disabled).toBe(true);
  expect(backend.calls.filter(c => c.method === 'GET' && c.path === '/jobs')).toHaveLength(reads);
  if (phase === 'advertisement') player.player.classList.remove('ad-showing');
  resolveMedia?.('https://media.example.org/lecture.mp4');
  await expect.poll(() => !!resolveCreation).toBe(true);
  resolveCreation!({status: 200, body: job('ready', 100)});
  await expect.poll(shownSubtitle).toBe(CUES[0].text_ko);
  const posts = backend.calls.filter(c => c.method === 'POST');
  expect(posts).toHaveLength(1);
  if (phase === 'retranslation') expect(posts[0].body.retranslate).toBe(true);
  else expect(posts[0].body.deletion_token).toBe('new-token');
});

test.each(['media', 'request', 'refusal'])('a failed explicit attempt releases polling and allows retry: %s', async failure => {
  const player = makePlayer(MAIN_MS / 1000);
  let failing = true;
  const backend = fakeBackend(c => {
    if (c.method === 'POST') {
      if (failing && failure === 'request') throw new Error('Unavailable');
      if (failing && failure === 'refusal') return {status: 428, body: {}};
      return {status: 200, body: job('ready', 100)};
    }
    return c.path === '/jobs' ? {status: 410, body: {message: 'Deleted', deletion_token: 'new-token'}}
      : {status: 200, body: subtitlesBody(CUES)};
  });
  const consent = vi.spyOn(window, 'confirm').mockReturnValue(true);
  onTestFinished(() => consent.mockRestore());
  await mountOverlay({video: player.video, pageUrl: YT, title: TITLE, mediaUrl: () => {
    if (failing && failure === 'media') throw new Error('Unavailable');
    return null;
  }, request: backend.request});
  player.seek(1.5);
  const status = () => deepAll('[data-vto="status"]')[0]?.textContent;
  await expect.poll(status).toBe('Deleted');
  const reads = backend.calls.filter(c => c.method === 'GET' && c.path === '/jobs').length;
  const detect = deepAll('[data-vto="detect"]')[0] as HTMLButtonElement;
  detect.click();
  await expect.poll(status).toBe(failure === 'refusal' ? '설정에서 Gemini API 키를 넣어 주세요.' : '작업을 시작하지 못했습니다. 다시 눌러 주세요.');
  expect(detect.disabled).toBe(false);
  await expect.poll(() => backend.calls.filter(c => c.method === 'GET' && c.path === '/jobs').length,
    {timeout: 2500}).toBeGreaterThan(reads);
  failing = false;
  detect.click();
  await expect.poll(shownSubtitle).toBe(CUES[0].text_ko);
  expect(backend.calls.filter(c => c.method === 'POST')).toHaveLength(failure === 'media' ? 1 : 2);
});

test('a visible saved overlay notices deletion from another screen without a native event', async () => {
  const player=makePlayer(MAIN_MS/1000);
  let deleted=false;
  const backend=fakeBackend(c => c.path==='/jobs'
    ? deleted ? {status:410,body:{message:'Deleted'}} : {status:200,body:job('ready',100)}
    : {status:200,body:subtitlesBody(CUES)});
  await mountOverlay({video:player.video,pageUrl:YT,title:TITLE,mediaUrl:null,request:backend.request});
  player.seek(1.5);
  await expect.poll(shownSubtitle).toBe(CUES[0].text_ko);
  deleted=true;
  await expect.poll(shownSubtitle,{timeout:3000}).toBe('');
});

// A failed replacement must show the completed set without another detect click,
// both after a retry on this page and when reopening an already failed job.
test.each(['retry', 'reopen'])('completed subtitles remain available after retranslation failure: %s', async (entry) => {
  for (const [reason, message] of [
    ['translate_failed', '번역하지 못했습니다.'],
    ['quota_exceeded', 'Gemini 할당량을 초과해 번역을 멈췄습니다.'],
    ['translation_rejected', 'Gemini가 번역 요청을 받아 주지 않았습니다.'],
    ['key_rejected', 'Gemini가 API 키를 받아 주지 않았습니다.'],
    ['cost_limit', '번역을 멈췄습니다.'],
  ]) {
    const p = makePlayer(MAIN_MS / 1000);
    let stage = entry === 'retry' ? 'ready' : 'failed';
    const backend = fakeBackend((c) => {
      switch (route(c)) {
        case 'POST /jobs':
          stage = 'translating';
          return { status: 200, body: job(stage, 0) };
        case 'GET /jobs':
          return { status: 200, body: { ...job(stage, 0), failure_reason: stage === 'failed' ? reason : null } };
        case `GET /videos/${VIDEO_KEY}/subtitles`:
          return { status: 200, body: subtitlesBody(CUES) };
        default: return { status: 404, body: {} };
      }
    });
    const handle = await mountOverlay({ video: p.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request });
    p.seek(1.5);
    const detect = () => deepAll('[data-vto="detect"]')[0] as HTMLButtonElement;
    await expect.poll(shownSubtitle, SHOWN).toBe(CUES[0].text_ko);
    if (entry === 'retry') {
      detect().click();
      await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent).toContain('한국어로 번역하는 중');
      expect(detect().disabled).toBe(true);
      expect(shownSubtitle()).toBe(CUES[0].text_ko);
      stage = 'failed';
    }
    await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent, SHOWN).toContain(message);
    await expect.poll(shownSubtitle, SHOWN).toBe(CUES[0].text_ko);
    expect(detect().textContent).toBe('다시 번역');
    expect(detect().disabled).toBe(false);
    expect(backend.calls.filter(c => c.method === 'POST')).toHaveLength(entry === 'retry' ? 1 : 0);
    p.seek(61);
    await expect.poll(shownSubtitle, SHOWN).toBe(CUES[2].text_ko);
    detect().click();
    await expect.poll(() => backend.calls.filter(c => c.method === 'POST').length).toBe(entry === 'retry' ? 2 : 1);
    expect(backend.calls.filter(c => c.method === 'POST').at(-1)?.body).toEqual({ page_url: YT, retranslate: true });
    handle.destroy();
  }
});

test.each([
  [409, 'no_speech', '영상에서 말소리를 찾지 못했습니다.'],
  [404, 'no_speech', '영상에서 말소리를 찾지 못했습니다.'],
  [500, 'no_speech', '영상에서 말소리를 찾지 못했습니다.'],
  [409, 'unsupported_cpu', '이 휴대폰의 CPU로는 기기 안에서 말을 글로 옮길 수 없습니다.'],
])('a failed job without readable saved subtitles still offers detection: %i %s', async (status, reason, why) => {
  const p = makePlayer(MAIN_MS / 1000);
  const backend = fakeBackend((c) => route(c) === 'GET /jobs'
    ? { status: 200, body: { ...job('failed', 0), failure_reason: reason } }
    : { status, body: { message: 'Subtitles unavailable' } });
  await mountOverlay({ video: p.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request });
  await subtitlesLoaded(backend);
  await expect.poll(() => deepAll('[data-vto="status"]')[0]?.textContent).toContain(why);
  expect(shownSubtitle()).toBe('');
  const detect = deepAll('[data-vto="detect"]')[0] as HTMLButtonElement;
  expect(detect.textContent).toBe('영상감지');
  expect(detect.disabled).toBe(false);
  expect(backend.calls.filter(c => c.method === 'POST')).toHaveLength(0);
});

function deepAll(selector: string, root: Document | ShadowRoot = document): Element[] {
  const found = [...root.querySelectorAll(selector)];
  for (const el of root.querySelectorAll('*')) if (el.shadowRoot) found.push(...deepAll(selector, el.shadowRoot));
  return found;
}

function visible(el: Element) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}

function shownSubtitle(): string {
  return deepAll('[data-vto="subtitle"]')
    .filter(visible)
    .map((el) => (el.textContent ?? '').trim())
    .filter(Boolean)
    .join('\n');
}

function expectOnScreen(el: Element, what: string) {
  const r = el.getBoundingClientRect();
  const box = `${what} at ${JSON.stringify(r)} in ${innerWidth}x${innerHeight}`;
  expect(r.width > 0 && r.height > 0, box).toBe(true);
  expect(r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, box).toBe(true);
  expect(el.scrollWidth <= el.clientWidth + 1, `${what} overflows sideways`).toBe(true);
}

const SHOWN = { timeout: 3_000, interval: 50 };

async function subtitlesLoaded(backend: ReturnType<typeof fakeBackend>) {
  await expect
    .poll(() => backend.calls.some((c) => route(c) === `GET /videos/${VIDEO_KEY}/subtitles`), { timeout: 20_000 })
    .toBe(true);
}

test('test_overlay_follows_seek_and_pause', async () => {
  const p = makePlayer(MAIN_MS / 1000);
  const backend = readyBackend();
  await mountOverlay({ video: p.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request });
  await subtitlesLoaded(backend);

  p.play(1.5);
  await expect.poll(shownSubtitle, SHOWN).toBe(CUES[0].text_ko);
  p.tick(4.0);
  await expect.poll(shownSubtitle, SHOWN).toBe('');

  p.seek(61);
  await expect.poll(shownSubtitle, SHOWN).toBe(CUES[2].text_ko);
  p.pause();
  await sleep(300);
  expect(shownSubtitle()).toBe(CUES[2].text_ko);
  p.play(61.2);
  await expect.poll(shownSubtitle, SHOWN).toBe(CUES[2].text_ko);
  p.tick(70.5);
  await expect.poll(shownSubtitle, SHOWN).toBe(CUES[3].text_ko);

  p.pause();
  p.seek(6);
  p.play(6.0);
  await expect.poll(shownSubtitle, SHOWN).toBe(CUES[1].text_ko);
  expect(p.writes).toEqual([]);
});

test('a fifteen-minute timeline and repeated backward seeks keep the source clock', async () => {
  const p = makePlayer(900);
  const cues = Array.from({ length: 15 }, (_, minute) => ({
    seq: minute, start_ms: (minute * 60 + 1) * 1000, end_ms: (minute * 60 + 5) * 1000, text_ko: `${minute}분 기준 자막`,
  }));
  const backend = fakeBackend((call) => route(call) === 'GET /jobs'
    ? { status: 200, body: job('ready', 100) }
    : { status: 200, body: { ...subtitlesBody(cues), duration_ms: 900_000 } });
  await mountOverlay({ video: p.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request });
  await subtitlesLoaded(backend);
  for (const minute of [...Array.from({ length: 15 }, (_, i) => i), 0, 12, 3, 14, 1]) {
    p.seek(minute * 60 + 2);
    p.play(minute * 60 + 2);
    await expect.poll(shownSubtitle, SHOWN).toBe(cues[minute].text_ko);
    p.pause();
  }
  expect(p.writes).toEqual([]);
});

test('test_overlay_fits_phone_and_desktop_screens', async () => {
  const sequences: string[][] = [];
  for (const [w, h] of [[384, 854], [1280, 720], [1920, 1080]]) {
    await page.viewport(w, h);
    expect([innerWidth, innerHeight]).toEqual([w, h]);
    const p = makePlayer(MAIN_MS / 1000);
    let polls = 0;
    let created = false;
    let stage = '';
    const steps = [job('downloading', 0), job('writing', 40), job('translating', 60), job('ready', 100)];
    const backend = fakeBackend((c) => {
      switch (route(c)) {
        case 'POST /jobs':
          created = true;
          return { status: 200, body: { job_id: 'job-0001', video_key: VIDEO_KEY, stage: 'downloading', reused: false } };
        case 'GET /jobs':
          if (!created) return { status: 404, body: { error: 'no job' } };
          const step = steps[Math.min(polls++, steps.length - 1)];
          stage = step.stage;
          return { status: 200, body: step };
        case `GET /videos/${VIDEO_KEY}/subtitles`:
          return stage === 'ready'
            ? { status: 200, body: subtitlesBody([LONG_CUE]) }
            : { status: 409, body: { error: 'not ready' } };
        default:
          return { status: 404, body: { error: 'not found' } };
      }
    });
    const handle = await mountOverlay({ video: p.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request });

    await expect.poll(() => deepAll('[data-vto="detect"]').filter(visible).length, { timeout: 5_000 }).toBe(1);
    const button = deepAll('[data-vto="detect"]').filter(visible)[0] as HTMLElement;
    expectOnScreen(button, `detect button at ${w}x${h}`);
    button.click();

    await expect.poll(() => backend.calls.some((c) => route(c) === 'POST /jobs'), { timeout: 5_000 }).toBe(true);
    const post = backend.calls.find((c) => route(c) === 'POST /jobs')!;
    expect(post.body).toMatchObject({ page_url: YT, title: TITLE, duration_ms: MAIN_MS });
    await subtitlesLoaded(backend);

    p.play(3.0);
    await expect.poll(shownSubtitle, SHOWN).toBe(LONG_CUE.text_ko);
    const box = deepAll('[data-vto="subtitle"]').filter(visible)[0];
    expectOnScreen(box, `subtitle at ${w}x${h}`);
    for (const b of deepAll('[data-vto="detect"]').filter(visible)) expectOnScreen(b, `detect button after ready at ${w}x${h}`);

    // The calls up to the first subtitle download, repeats collapsed.
    const all = backend.calls.map(route);
    const upto = all.slice(0, all.indexOf(`GET /videos/${VIDEO_KEY}/subtitles`) + 1);
    sequences.push(upto.filter((r, i) => i === 0 || upto[i - 1] !== r));
    handle.destroy();
  }
  expect(sequences[0]).toEqual(sequences[1]);
  expect(sequences[0]).toEqual(sequences[2]);
  const steps = sequences[0];
  const post = steps.indexOf('POST /jobs');
  expect(post, `no POST /jobs in ${steps}`).toBeGreaterThanOrEqual(0);
  expect(steps.indexOf('GET /jobs', post), `no polling after POST /jobs in ${steps}`).toBeGreaterThan(post);
  expect(steps.lastIndexOf(`GET /videos/${VIDEO_KEY}/subtitles`)).toBeGreaterThan(steps.indexOf('GET /jobs', post));
});

test('subtitles scale with the visible image through restore, letterboxing and seek', async () => {
  await page.viewport(1920, 1080);
  const p = makePlayer(MAIN_MS / 1000);
  p.player.style.maxWidth = 'none';
  p.video.style.objectFit = 'contain';
  let image = [1920, 1080];
  Object.defineProperty(p.video, 'videoWidth', {get: () => image[0]});
  Object.defineProperty(p.video, 'videoHeight', {get: () => image[1]});
  const cues = [CUES[0], {...LONG_CUE, start_ms: 5000, end_ms: 8000, text_ko: `${LONG_CUE.text_ko}\n${CUES[1].text_ko}`}];
  const backend = fakeBackend(c => c.path === '/jobs' ? {status: 200, body: job('ready', 100)}
    : {status: 200, body: subtitlesBody(cues)});
  await mountOverlay({video: p.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request});
  for (const [width, height, iw, ih] of [[640, 360, 1920, 1080], [1920, 1080, 1920, 1080],
    [1920, 1080, 1440, 1080], [1920, 1080, 2520, 1080], [800, 450, 1920, 1080], [384, 216, 1920, 1080]]) {
    image = [iw, ih];
    p.player.style.width = `${width}px`;
    p.player.style.height = `${height}px`;
    p.video.dispatchEvent(new Event('loadedmetadata'));
    for (const cue of cues) {
      p.seek(cue.start_ms / 1000 + 0.1);
      p.pause();
      await expect.poll(shownSubtitle).toBe(cue.text_ko);
      const sub = deepAll('[data-vto="subtitle"]')[0] as HTMLElement;
      const scale = Math.min(width / iw, height / ih);
      const w = iw * scale, h = ih * scale;
      const expected = Math.max(14, Math.min(w * 0.03, h * 0.055));
      await expect.poll(() => parseFloat(getComputedStyle(sub).fontSize)).toBeCloseTo(expected, 1);
      const bounds = sub.getBoundingClientRect();
      const left = (width - w) / 2, top = (height - h) / 2;
      expect(bounds.left).toBeGreaterThanOrEqual(left);
      expect(bounds.right).toBeLessThanOrEqual(left + w);
      expect(bounds.top).toBeGreaterThanOrEqual(deepAll('[data-vto="detect"]')[0].getBoundingClientRect().bottom);
      expect(bounds.bottom).toBeLessThanOrEqual(top + h - Math.max(48, h * 0.1));
      expect(sub.scrollWidth).toBeLessThanOrEqual(sub.clientWidth + 1);
      expect(sub.scrollHeight).toBeLessThanOrEqual(sub.clientHeight + 1);
    }
  }
  expect(p.writes).toEqual([]);
});

test('test_subtitles_hide_during_ad_and_return', async () => {
  const p = makePlayer(MAIN_MS / 1000);
  const backend = readyBackend();
  await mountOverlay({ video: p.video, pageUrl: YT, title: TITLE, mediaUrl: null, request: backend.request });
  await subtitlesLoaded(backend);

  p.play(61);
  await expect.poll(shownSubtitle, SHOWN).toBe(CUES[2].text_ko);

  // A 15 s ad takes over the same <video>, as on YouTube.
  let skipClicks = 0;
  const skip = document.createElement('button');
  skip.className = 'ytp-ad-skip-button-modern ytp-button';
  skip.textContent = 'Skip';
  skip.addEventListener('click', () => skipClicks++);
  p.player.classList.add('ad-showing', 'ad-interrupting');
  p.player.append(skip);
  p.load(15);
  p.play(1.5); // 1.5 s and 6 s fall inside lecture cues: an ad must not show them
  await expect.poll(shownSubtitle, SHOWN).toBe('');
  for (const t of [2.0, 2.5, 6.0, 7.0]) {
    p.tick(t);
    await sleep(150);
    expect(shownSubtitle(), `subtitle during the ad at ${t}s`).toBe('');
  }

  // The ad ends and the lecture resumes where it was.
  p.player.classList.remove('ad-showing', 'ad-interrupting');
  skip.remove();
  p.load(MAIN_MS / 1000);
  p.play(61.5);
  await expect.poll(shownSubtitle, SHOWN).toBe(CUES[2].text_ko);
  p.tick(70.5);
  await expect.poll(shownSubtitle, SHOWN).toBe(CUES[3].text_ko);

  expect(skipClicks).toBe(0);
  expect(p.writes).toEqual([]);
});
