// S1 `/`: its states (empty, loading, error, full), opening an address, the
// YouTube account screen, 영상감지 and its refusals, and a job's progress to
// its ready subtitles.
import { expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import '../../src/ui/app.css';
import { $, $$, api, button, calls, features, open, text, type } from './fake';

const YT = 'https://www.youtube.com/watch?v=kCc8FmEb1nY';
const FILE = 'https://media.example.org/lectures/attention.mp4';

test.each([[1280, 720], [384, 300]])('native stage stays inside the visible pane at %i by %i', async (width, height) => {
  await page.viewport(width, height);
  let bounds: number[] | null | undefined;
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args: any) => {
    if (command === 'get_google_account') return { generation: 0, state: 'unsupported' };
    if (command === 'get_browser') return { url: FILE, job: null, account_generation: 0 };
    if (command === 'stage_bounds') bounds = args.bounds;
    return {};
  } });
  const root = open('/');
  await vi.waitFor(() => expect(bounds).toBeInstanceOf(Array));
  const pane = $(root, '.stage-pane')!;
  const stage = $(pane, '.video-stage > div > div')!;
  const header = $(root, 'header')!;
  const nav = $(header, 'nav')!;
  const desktop = width >= 768;
  const spacer = document.createElement('div');
  spacer.style.minHeight = '150vh';
  pane.append(spacer);
  const scroll = (y: number) => (desktop ? pane : window).scrollTo(0, y);
  const top = () => Math.max(header.getBoundingClientRect().bottom, desktop ? pane.getBoundingClientRect().top : 0);
  if (!desktop) {
    const limit = nav.getBoundingClientRect().top;
    expect(stage.getBoundingClientRect().bottom).toBeGreaterThan(limit);
    expect(bounds![3]).toBe(Math.floor(limit * devicePixelRatio));
  }
  scroll(90);
  await vi.waitFor(() => {
    const rect = stage.getBoundingClientRect();
    expect(rect.top).toBeLessThan(top());
    expect(bounds![1]).toBe(Math.ceil(top() * devicePixelRatio));
    expect(bounds![3]).toBe(Math.floor(rect.bottom * devicePixelRatio));
  });
  scroll(900);
  await vi.waitFor(() => expect(bounds).toBeNull());
  scroll(0);
  await vi.waitFor(() => expect(bounds).toBeInstanceOf(Array));
});

test('a remote deletion refresh waits for a pending open and then clears only the resulting browser pointer', async () => {
  let opened: string | null = null;
  let answer: ((value: any) => void) | undefined;
  api(call => {
    if (call.path === '/browser') return [200, {url:opened, job:null}];
    return new Promise(resolve => { answer = resolve; });
  });
  const root = open('/');
  await vi.waitFor(() => expect(text(root)).toContain('영상 주소를 넣으면'));
  type($(root, '#address'), FILE);
  button(root, '열기').click();
  await vi.waitFor(() => expect(answer).toBeTruthy());
  window.dispatchEvent(new Event('vto-library-changed'));
  expect(calls.filter(call => call.path === '/browser')).toHaveLength(1);
  answer!([200, {opened_url:FILE}]);
  await vi.waitFor(() => expect(calls.filter(call => call.path === '/browser')).toHaveLength(2));
  expect(button(root, '열기').disabled).toBe(false);
  expect(text(root)).toContain('영상 주소를 넣으면');
  opened = FILE;
  window.dispatchEvent(new Event('vto-library-changed'));
  await vi.waitFor(() => expect($(root, 'video')).not.toBeNull());
  opened = null;
  window.dispatchEvent(new Event('vto-library-changed'));
  await vi.waitFor(() => expect($(root, 'video')).toBeNull());
  expect(calls.filter(call => call.path === '/browser/open')).toHaveLength(1);
});

test('empty: only the address bar and where the video will open', async () => {
  api(() => [200, { url: null, job: null }]);
  const s1 = open('/');
  await vi.waitFor(() => expect(text(s1)).toContain('영상 주소를 넣으면 여기에서 열립니다'));
  expect(features(s1)).toEqual(['open-site']);
  expect(button(s1, '설정').getAttribute('href')).toBe('/preferences');
});

const SETTINGS = { key_set: false, key_masked: null, translation_model: 'gemini-3.1-flash-lite' };

test.each([[1280, 720], [384, 854]])('at %i × %i px Watch keeps the address field between the menu tabs and the PC gear', async (width, height) => {
  await page.viewport(width, height);
  api(c => {
    if (c.path === '/settings') return [200, SETTINGS];
    if (c.path === '/account') return [200, { generation: 0, state: 'unsupported', email: null, error: null, sync_ready: false }];
    return [200, { url: null, job: null }];
  });
  const s1 = open('/');
  await vi.waitFor(() => expect(text(s1)).toContain('영상 주소를 넣으면 여기에서 열립니다'));
  const nav = $(s1, 'nav[aria-label="주 메뉴"]')!;
  const field = $(s1, '#address')!.getBoundingClientRect();
  if (width >= 768) {
    const gear = $(s1, 'a[aria-label="설정"]')!.getBoundingClientRect();
    expect($$(nav, 'a').filter(a => a.getBoundingClientRect().width > 0).map(a => [text(a), a.getAttribute('href')]))
      .toEqual([['영상', '/'], ['보관함', '/library']]);
    expect(field.left).toBeGreaterThanOrEqual(nav.getBoundingClientRect().right);
    expect(field.right).toBeLessThanOrEqual(gear.left);
    expect(gear.top).toBeGreaterThanOrEqual(0);
    expect(gear.bottom).toBeLessThanOrEqual(52);
  } else {
    expect($$(nav, 'a').map(a => [text(a), a.getAttribute('href')]))
      .toEqual([['영상', '/'], ['보관함', '/library'], ['설정', '/preferences']]);
    expect(field.bottom).toBeLessThanOrEqual(nav.getBoundingClientRect().top);
    expect($(s1, 'a[aria-label="설정"]')!.getBoundingClientRect().width).toBe(0);
  }
  (width >= 768 ? $(s1, 'a[aria-label="설정"]')! : button(s1, '설정')).click();
  await vi.waitFor(() => expect(location.pathname).toBe('/preferences'));
  await vi.waitFor(() => expect($(s1, '#api-key')).not.toBeNull());
  expect(text($(s1, 'main h1')!)).toBe('설정');
});

test.each([[1280, 720], [384, 854]])('at %i × %i px vto-open-settings opens Settings and marks its control current', async (width, height) => {
  await page.viewport(width, height);
  api(c => {
    if (c.path === '/settings') return [200, SETTINGS];
    if (c.path === '/account') return [200, { generation: 0, state: 'unsupported', email: null, error: null, sync_ready: false }];
    return [200, { url: null, job: null }];
  });
  const s1 = open('/');
  window.dispatchEvent(new Event('vto-open-settings'));
  await vi.waitFor(() => expect(location.pathname).toBe('/preferences'));
  await vi.waitFor(() => expect($(s1, '#api-key')).not.toBeNull());
  expect(document.body.dataset.vtoSettings).toBe('1');
  const current = $$(s1, '[aria-current="page"]').filter(el => el.getBoundingClientRect().width > 0);
  expect(current).toHaveLength(1);
  if (width >= 768) expect(current[0].getAttribute('aria-label')).toBe('설정');
  else expect(text(current[0])).toBe('설정');
});

test('loading: the overlay is sketched until P9 answers', async () => {
  api(() => 'hang');
  const s1 = open('/');
  expect($(s1, '[aria-busy="true"]')).not.toBeNull();
  expect(features(s1)).toEqual(['detect-video', 'job-progress', 'open-site']);
  expect((s1.querySelector('[data-feature="detect-video"]') as HTMLButtonElement).disabled).toBe(true);
});

test('error: a failed P9 says so and loads again', async () => {
  let fail = true;
  api(() => (fail ? [500, {}] : [200, { url: null, job: null }]));
  const s1 = open('/');
  await vi.waitFor(() => expect(text(s1)).toContain('화면을 불러오지 못했습니다'));
  fail = false;
  button(s1, '다시 불러오기').click();
  await vi.waitFor(() => expect(text(s1)).toContain('영상 주소를 넣으면 여기에서 열립니다'));
});

test.each([
  [1280, 720, ''],
  [1280, 720, 'Saved subtitles are ready.'],
  [768, 720, 'Saved subtitles are ready. '.repeat(8)],
  [1920, 1080, 'Saved subtitles are ready.'],
  [2560, 1440, 'Saved subtitles are ready.'],
  [384, 854, 'Saved subtitles are ready.'],
] as const)('at %i px a rejected address retains the player and keeps its frame visible below messages', async (width, height, notice) => {
  await page.viewport(width, height);
  let opened: string | null = null;
  api((c) => {
    if (c.path === '/browser') return [200, { url: opened, job: null }];
    if (c.body.url.startsWith('https://')) {
      opened = c.body.url;
      return [200, { opened_url: opened, site: 'other', account_gate: false }];
    }
    return [400, { error: 'bad_url', message: 'http나 https 주소만 열 수 있습니다.' }];
  });
  const s1 = open('/');
  await vi.waitFor(() => expect(text(s1)).toContain('여기에서 열립니다'));
  type($(s1, '#address'), 'file:///outside/target.mp4');
  button(s1, '열기').click();
  await vi.waitFor(() => expect(text($(s1, '#address-error')!)).toContain('열 수 없는 주소입니다'));

  type($(s1, '#address'), FILE);
  button(s1, '열기').click();
  await vi.waitFor(() => expect($(s1, 'video')?.getAttribute('src')).toBe(FILE));
  expect($(s1, '#address-error')).toBeNull();
  // Every feature of the first screen is on it before any job: where progress and subtitles will show.
  expect(features(s1)).toEqual(['detect-video', 'job-progress', 'open-site', 'watch-subtitles']);
  expect(text($(s1, '[data-feature="job-progress"]')!)).toBe('진행 상태 작업 전 든 비용 0원');
  expect(text($(s1, '[data-feature="watch-subtitles"]')!)).toBe('한국어 자막이 여기에 뜹니다');
  // P9 again after P1: the page's job comes with it, so P7 is not asked for a page that has none.
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /browser', 'POST /browser/open', 'POST /browser/open', 'GET /browser']);
  if (notice) (window as any).vtoReady({text:notice, url:FILE});
  type($(s1, '#address'), 'file:///outside/target.mp4');
  button(s1, '열기').click();
  await vi.waitFor(() => expect($(s1, '#address-error')).not.toBeNull());
  expect($(s1, 'video')?.getAttribute('src')).toBe(FILE);
  await vi.waitFor(() => {
    const frame = $(s1, 'video')!.getBoundingClientRect();
    expect(frame.width / frame.height).toBeCloseTo(16 / 9, 1);
    expect(frame.bottom).toBeLessThanOrEqual(height);
    expect(frame.right).toBeLessThanOrEqual(width);
  });
});

test("YouTube's first open shows Google's account screen, and it can be skipped", async () => {
  const gate = `https://accounts.google.com/ServiceLogin?service=youtube&continue=${encodeURIComponent(YT)}`;
  let opened = gate;
  api((c) => {
    if (c.path === '/browser') return [200, { url: opened, job: null }];
    opened = c.body.url;
    return [200, { opened_url: opened, site: 'youtube', account_gate: false }];
  });
  const s1 = open('/');
  await vi.waitFor(() => expect(text(s1)).toContain('유튜브 계정 화면'));
  expect(button(s1, '구글 로그인 화면 열기').getAttribute('href')).toBe(gate);
  button(s1, '유튜브 영상으로 가기').click();
  await vi.waitFor(() => expect(text(s1)).toContain('유튜브 영상 재생'));
  expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ url: YT });
});

test('영상감지 without a key: the reason, and one click to the settings', async () => {
  api((c) => {
    if (c.path === '/browser') return [200, { url: FILE, job: null }];
    if (c.path === '/jobs') return [428, { error: 'no_key', message: '설정에서 Gemini API 키를 먼저 넣어 주세요.' }];
    return [200, { key_set: false, key_masked: null, translation_model: 'gemini-3.1-flash-lite' }];
  });
  const s1 = open('/');
  await vi.waitFor(() => expect($(s1, 'video')).not.toBeNull());
  // A media file's length is the player's; here none loads, so it is sent as P6 refuses it, and the reply is shown.
  Object.defineProperty($(s1, 'video')!, 'duration', { value: 61.5 });
  $(s1, 'video')!.dispatchEvent(new Event('durationchange'));
  button(s1, '영상감지').click();
  await vi.waitFor(() => expect(text(s1)).toContain('개인키가 없어 작업을 시작하지 않았습니다'));
  const p6 = calls.find((c) => c.method === 'POST' && c.path === '/jobs')!;
  expect(p6.body).toEqual({ page_url: FILE, media_url: FILE, title: '', duration_ms: 61_500 });
  button(s1, '설정으로 가기').click();
  await vi.waitFor(() => expect(text(s1)).toContain('Gemini 개인키'));
  expect(location.pathname).toBe('/preferences');
});

test('another job running, or audio that cannot be had: the reason is shown and 영상감지 stays', async () => {
  const replies: [number, unknown][] = [
    [409, { error: 'busy', message: '다른 영상의 작업이 돌고 있습니다. 그 작업이 끝난 뒤에 다시 눌러 주세요.' }],
    [422, { error: 'drm', message: 'DRM으로 보호된 영상은 내려받을 수 없습니다.' }],
  ];
  api((c) => (c.path === '/browser' ? [200, { url: FILE, job: null }] : replies.shift()!));
  const s1 = open('/');
  await vi.waitFor(() => expect($(s1, 'video')).not.toBeNull());
  Object.defineProperty($(s1, 'video')!, 'duration', { value: 10 });
  $(s1, 'video')!.dispatchEvent(new Event('durationchange'));
  for (const reason of ['그 작업이 끝난 뒤에 다시 눌러 주세요', 'DRM으로 보호된 영상은 내려받을 수 없습니다']) {
    button(s1, '영상감지').click();
    await vi.waitFor(() => expect(text(s1)).toContain(reason));
    expect(features(s1)).toContain('detect-video');
  }
});

test('a running job shows its stage, percent and cost each second, then its subtitles are ready', async () => {
  const job = (stage: string, percent: number, cost: number) => ({ job_id: 'j', video_key: 'vk', stage, percent, cost_krw: cost, failure_reason: null });
  const looks = [job('translating', 70, 8.25), job('ready', 100, 12.5)];
  api((c) => {
    if (c.path === '/browser') return [200, { url: FILE, job: job('writing', 40, 0) }];
    if (c.path === '/jobs') return [200, looks.shift() ?? job('ready', 100, 12.5)];
    return [200, { video_key: 'vk', duration_ms: 60_000, source_language: 'en', cues: [{ seq: 1, start_ms: 0, end_ms: 4_000, text_ko: '어텐션이 전부입니다' }] }];
  });
  const s1 = open('/');
  await vi.waitFor(() => expect(text(s1)).toMatch(/진행 상태 ?write 중 ?40% ?든 비용 0원/));
  // Subtitles wait for the whole job (R11), and 영상감지 stays on the overlay, off, while it runs.
  expect(features(s1)).toEqual(['detect-video', 'job-progress', 'open-site', 'watch-subtitles']);
  expect(button(s1, '영상감지').disabled).toBe(true);
  expect(text($(s1, '[data-feature="watch-subtitles"]')!)).toBe('자막은 작업이 다 끝나면 여기에 뜹니다');
  await vi.waitFor(() => expect(text(s1)).toMatch(/번역 중 ?70% ?든 비용 8.3원/), { timeout: 3_000 });
  await vi.waitFor(() => expect(text(s1)).toContain('자막 준비됨 · 12.5원'), { timeout: 3_000 });
  // On a ready video 영상감지 is on again: it shows the saved subtitles without making them again (R25).
  expect(button(s1, '영상감지').disabled).toBe(false);
  expect(calls.filter((c) => c.path === '/jobs').every((c) => c.query.page_url === FILE)).toBe(true);
  expect(calls.filter((c) => !c.path.endsWith('/summary')).at(-1)!.path).toBe('/videos/vk/subtitles');
});

test('the downloading stage names the speech model while it is fetched, then the audio download', async () => {
  const job = (preparing_model: boolean) => ({ job_id: 'j', video_key: 'vk', stage: 'downloading', percent: 20, cost_krw: 0, failure_reason: null, preparing_model });
  const looks = [job(false)];
  api((c) => (c.path === '/browser' ? [200, { url: FILE, job: job(true) }] : [200, looks.shift() ?? job(false)]));
  const s1 = open('/');
  await vi.waitFor(() => expect(text(s1)).toMatch(/진행 상태 ?음성 인식 모델 준비 중 ?20%/));
  await vi.waitFor(() => expect(text(s1)).toMatch(/진행 상태 ?내려받는 중 ?20%/), { timeout: 3_000 });
});

test.each([
  ['no_speech', '영상에서 말소리를 찾지 못했습니다.'],
  ['unsupported_cpu', '이 휴대폰의 CPU로는 기기 안에서 말을 글로 옮길 수 없습니다.'],
])('a job that stopped (%s) shows why and offers 영상감지 again', async (reason, why) => {
  api(c => c.path === '/browser'
    ? [200, { url: FILE, job: { job_id: 'j', video_key: 'vk', stage: 'failed', percent: 30, cost_krw: 1, failure_reason: reason } }]
    : [409, { error: 'not_ready' }]);
  const s1 = open('/');
  await vi.waitFor(() => expect(text(s1)).toContain(`작업이 멈췄습니다. ${why}`));
  expect(features(s1)).toEqual(['detect-video', 'job-progress', 'open-site', 'watch-subtitles']);
});

const READY = { url: FILE, job: { job_id: 'j', video_key: 'vk', stage: 'ready', percent: 100, cost_krw: 0.4, failure_reason: null } };

test("a ready video's subtitles while they load: said with the cost, no subtitle line yet, 영상감지 off", async () => {
  api((c) => (c.path === '/browser' ? [200, READY] : 'hang'));
  const s1 = open('/');
  await vi.waitFor(() => expect(text($(s1, '[data-feature="job-progress"]')!)).toBe('자막 불러오는 중 · 0.4원'));
  expect($(s1, '[data-feature="watch-subtitles"]')).toBeNull();
  expect(button(s1, '영상감지').disabled).toBe(true);
});

test("a ready video's subtitles that fail to load: the reason, and 영상감지 brings them back", async () => {
  const CUES = { video_key: 'vk', duration_ms: 60_000, source_language: 'en', cues: [{ seq: 0, start_ms: 0, end_ms: 4_000, text_ko: '어텐션만 있으면 됩니다.' }] };
  let subtitles: [number, unknown] = [500, {}];
  api((c) => {
    if (c.path === '/browser') return [200, READY];
    if (c.path === '/jobs' && c.method === 'POST') return [200, { job_id: 'j', video_key: 'vk', stage: 'ready', reused: true }];
    if (c.path === '/jobs') return [200, READY.job];
    return subtitles;
  });
  const s1 = open('/');
  await vi.waitFor(() => expect(text($(s1, '[role="alert"]')!)).toBe('저장해 둔 자막을 읽지 못했습니다. 영상감지 버튼을 다시 눌러 주세요.'));
  subtitles = [200, CUES];
  Object.defineProperty($(s1, 'video')!, 'duration', { value: 60 });
  $(s1, 'video')!.dispatchEvent(new Event('durationchange'));
  button(s1, '영상감지').click();
  await vi.waitFor(() => expect(text($(s1, '[data-feature="watch-subtitles"]')!)).toBe('어텐션만 있으면 됩니다.'));
  expect(text(s1)).toContain('자막 준비됨 · 0.4원');
});

test.each([null, 'https://accounts.google.com/ServiceLogin'])('a matching completion can open its lecture without a player (%s)', async url => {
  api(c => c.path === '/browser' ? [200, { url, job: null, account_generation: 7 }] : [200, {}]);
  const root = open('/');
  await vi.waitFor(() => expect($(root, url ? '[aria-label="유튜브 계정 화면"]' : '[aria-label="영상 대기"]')).toBeTruthy());
  (window as any).vtoReady({ text: 'Other account', url: YT, account_generation: 6 });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(text(root)).not.toContain('Other account');
  (window as any).vtoReady({ text: 'Ready now', url: FILE, account_generation: 7 });
  await vi.waitFor(() => expect(text(root)).toContain('Ready now'));
  button(root, '영상 열기').click();
  await vi.waitFor(() => expect(calls.find(c => c.path === '/browser/open')?.body).toEqual({ url: FILE }));
  expect(text(root)).not.toContain('Ready now');
});

const readyJob = { stage: 'ready', video_key: 'vk', percent: 100, cost_krw: 4 };
const script = {
  duration_ms: 60_000,
  cues: Array.from({ length: 7 }, (_, seq) => ({
    seq, start_ms: seq * 5000, end_ms: seq * 5000 + 2000, text_ko: 'Line ' + seq,
  })),
};

test('the script follows the lecture across gaps, seeks and ads without inventing a current cue', async () => {
  await page.viewport(1920, 1080);
  api(c => c.path === '/browser' ? [200, { url: FILE, job: readyJob }]
    : c.path === '/jobs' ? [200, readyJob] : c.path.endsWith('/subtitles') ? [200, script] : [404, {}]);
  const root = open('/');
  await vi.waitFor(() => expect($(root, 'video')).toBeTruthy());
  const video = $(root, 'video') as HTMLVideoElement;
  Object.defineProperties(video, { duration: { writable: true, value: 60 }, currentTime: { writable: true, value: 16 } });
  video.dispatchEvent(new Event('timeupdate'));
  const lines = () => $$(root, '.cue-card-text').map(text);
  await vi.waitFor(() => expect(lines()).toEqual(['Line 3', 'Line 4', 'Line 5']));
  expect(text($(root, '.cue-card.active')!)).toContain('현재 자막');
  video.currentTime = 18;
  video.dispatchEvent(new Event('timeupdate'));
  await vi.waitFor(() => expect($(root, '.cue-card.active')).toBeNull());
  expect(lines()).toContain('Line 4');
  expect(lines()).not.toContain('Line 0');
  $$(root, 'button.cue-card').find(b => text(b).includes('Line 4'))!.click();
  expect(video.currentTime).toBe(20);
  await vi.waitFor(() => expect(text($(root, '.cue-card.active')!)).toContain('Line 4'));
  Object.defineProperty(video, 'duration', { value: 15 });
  video.currentTime = 0;
  video.dispatchEvent(new Event('durationchange'));
  await vi.waitFor(() => expect($(root, '.cue-card')).toBeNull());
});

test.each(['unstarted embed', 'external YouTube', 'external file', 'unsupported page'])('the script and reader respect playback ownership for %s', async kind => {
  await page.viewport(1920, 1080);
  const browser = { url: kind === 'unsupported page' ? 'https://example.org/lecture' : kind === 'external file' ? FILE : YT, job: readyJob };
  const external = kind.startsWith('external');
  const explanationActions: string[] = [];
  if (external) {
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (cmd: string, args: Record<string, string>) => {
      if (cmd === 'video_explanations') {
        explanationActions.push(args.explanation_action);
        return { conversations: [] };
      }
      if (cmd === 'get_google_account') return { generation: 0 };
      if (cmd === 'get_browser') return browser;
      if (cmd === 'get_job') return readyJob;
      if (cmd === 'get_subtitles') return { ...script, subtitle_version_digest: 'a'.repeat(64) };
      throw { status: 404 };
    } });
  } else {
    api(c => c.path === '/browser' ? [200, browser] : c.path === '/jobs' ? [200, readyJob]
      : c.path.endsWith('/subtitles') ? [200, { ...script, subtitle_version_digest: 'a'.repeat(64) }] : [404, {}]);
  }
  const root = open('/');
  await vi.waitFor(() => expect(text($(root, '.lecture-dock')!)).toContain('저장 자막 있음'));
  expect($(root, 'button.cue-card:enabled')).toBeNull();
  expect($(root, '.cue-card.active')).toBeNull();
  expect(text(root)).not.toContain('자막을 누르면');
  if (kind === 'unstarted embed') {
    button(root, '설명').click();
    await vi.waitFor(() => expect($(root, '.vto-quote')?.textContent).toContain('Line 0'));
  }
  if (external) {
    const tabs = $(root, '[role="tablist"]')!;
    button(tabs, '설명').click();
    await vi.waitFor(() => expect(button(tabs, '설명').getAttribute('aria-selected')).toBe('true'));
    expect($(root, '#vto-keyboard-cue')).toBeNull();
    expect($(root, '[data-feature="watch-subtitles"]')).toBeNull();
    expect(text(root)).toContain('영상 창에서');
    expect(explanationActions).toEqual([]);
    button(tabs, '기록').click();
    await vi.waitFor(() => expect(explanationActions).toEqual(['get']));
    // The desktop rail has no orphan collapse toggle; the reader fills the rail.
    expect($(root, '.study-rail [aria-label="설명 접기"]')).toBeNull();
    expect($(root, '.study-rail [aria-label="설명 펼치기"]')).toBeNull();
    expect(text(root)).not.toContain('영상으로 돌아가기');
    expect(text(root)).not.toContain('← 자막으로');
  }
});

test.each(['stay', 'summary', 'replace'])('delayed subtitles only open history for the selected lecture and tab (%s)', async action => {
  await page.viewport(1280, 800);
  let url = FILE;
  let release!: () => void;
  const subtitles = { ...script, subtitle_version_digest: 'a'.repeat(64) };
  api(c => {
    const job = { ...readyJob, video_key: url === FILE ? 'first' : 'second' };
    if (c.path === '/browser') return [200, { url, job }];
    if (c.path === '/jobs') return [200, job];
    if (c.path === '/browser/open') { url = c.body.url; return [200, {}]; }
    if (c.path === '/videos/first/subtitles') return new Promise(resolve => { release = () => resolve([200, subtitles]); });
    if (c.path.endsWith('/subtitles')) return [200, subtitles];
    if (c.path.endsWith('/explanations')) return [200, { conversations: [
      { id: 'b'.repeat(32), selected_text: 'Stored phrase', cue_seq: 1, turns: 1, cost_krw: 4 },
    ] }];
    return [404, {}];
  });
  const root = open('/');
  await vi.waitFor(() => expect(release).toBeDefined());
  const tab = (name: string) => button($(root, '[role="tablist"]')!, name);
  tab('기록').click();
  await vi.waitFor(() => expect(tab('기록').getAttribute('aria-selected')).toBe('true'));
  expect(text(root)).not.toContain('이 영상에서 설명한 자막이 아직 없습니다');
  if (action === 'summary') tab('요약').click();
  if (action === 'replace') {
    type($(root, '#address'), FILE + '?next');
    button(root, '열기').click();
    await vi.waitFor(() => expect($(root, 'video')?.getAttribute('src')).toBe(FILE + '?next'));
  }
  release();
  await vi.waitFor(() => expect(text(root)).toContain('저장 자막 있음'));
  if (action === 'stay') {
    await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-history-entry"]')!)).toContain('Stored phrase'));
  } else {
    expect(tab('요약').getAttribute('aria-selected')).toBe('true');
    expect($(root, '[data-feature="explanation-reader"]')).toBeNull();
  }
  expect(calls.filter(c => c.path.endsWith('/explanations')).map(c => [c.method, c.path]))
    .toEqual(action === 'stay' ? [['GET', '/videos/first/explanations']] : []);
});
