// The overlay's subtitle follows the player: the cue under the playback time,
// none between cues, and none while an ad (another length) plays, the
// lecture's cue back when it returns (R4, R18).
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import Overlay from '../../src/ui/Overlay.svelte';
import '../../src/ui/app.css';
import { page } from 'vitest/browser';
import { api, calls, text } from './fake';
import { LONG_CUE, lineWidths, expectSubtitleFits, VIT_CUES } from '../subtitle-lines';

let shown: ReturnType<typeof mount> | null = null;

test('fullscreen retains job progress while hiding only the amount', async () => {
  const job = {stage: 'writing', percent: 35, cost_krw: 12.5, failure_reason: null, video_key: 'vk'};
  api(() => [200, job]);
  const target = document.body.appendChild(document.createElement('div'));
  shown = mount(Overlay, {target, props: {pageUrl:'https://talks.example.org/7', timeMs:0, durationMs:1000, initial:job}});
  await vi.waitFor(() => expect(text(target)).toContain('12.5원'));
  try {
    Object.defineProperty(document, 'fullscreenElement', {configurable:true, value:target});
    document.dispatchEvent(new Event('fullscreenchange'));
    flushSync();
    expect(text(target)).toContain('35%');
    expect(text(target)).not.toContain('12.5원');
  } finally {
    Reflect.deleteProperty(document, 'fullscreenElement');
    document.dispatchEvent(new Event('fullscreenchange'));
  }
  await vi.waitFor(() => expect(text(target)).toContain('12.5원'));
});

test.each([
  ['quota_exceeded', 'Gemini 할당량을 초과해 번역을 멈췄습니다.'],
  ['translation_rejected', 'Gemini가 번역 요청을 받아 주지 않았습니다.'],
])('a failed translation displays its distinct cause: %s', async (reason, message) => {
  api(c => c.path === '/jobs' ? [200, {stage:'failed', failure_reason:reason, video_key:'vk'}] : [409, {}]);
  const target = document.body.appendChild(document.createElement('div'));
  shown = mount(Overlay, {target, props: {pageUrl:'https://talks.example.org/failure', timeMs:0, durationMs:1000,
    initial:{stage:'failed', percent:0, cost_krw:0, failure_reason:reason, video_key:'vk'}}});
  await vi.waitFor(() => expect(text(target)).toContain(message));
});

test('local subtitles scale with their player and wrap inside a letterboxed image', async () => {
  await page.viewport(1920, 1080);
  const cue = '이 강의에서는 트랜스포머의 어텐션 메커니즘이 긴 문맥에서 어떻게 계산량을 줄이는지 차례대로 설명합니다.\n두 번째 줄도 영상 안에 표시합니다.';
  const job = {stage: 'ready', percent: 100, cost_krw: 3, failure_reason: null, video_key: 'vk'};
  api(c => c.path === '/jobs' ? [200, job] : [200, {duration_ms: 600000, cues: [{seq: 0, start_ms: 1000, end_ms: 4000, text_ko: cue}]}]);
  const target = document.body.appendChild(document.createElement('div'));
  target.style.cssText = 'position:fixed;inset:0 auto auto 0;width:640px;height:360px';
  const video = target.appendChild(document.createElement('video'));
  video.style.cssText = 'width:100%;height:100%;object-fit:contain';
  Object.defineProperty(video, 'videoWidth', {value: 1440});
  Object.defineProperty(video, 'videoHeight', {value: 1080});
  shown = mount(Overlay, {target, props: {pageUrl: 'https://talks.example.org/7', video, timeMs: 1500, durationMs: 600000,
    initial: job}});
  for (const [width, height] of [[640, 360], [1920, 1080], [800, 450], [384, 216]]) {
    target.style.width = `${width}px`; target.style.height = `${height}px`;
    await vi.waitFor(() => {
      const sub = target.querySelector<HTMLElement>('[data-feature="watch-subtitles"]')!;
      expect(sub.textContent?.trim()).toBe(cue);
      const imageWidth = height * 4 / 3;
      expect(parseFloat(getComputedStyle(sub).fontSize)).toBeCloseTo(Math.max(14, imageWidth * 0.03), 1);
      const r = sub.getBoundingClientRect();
      expect(r.left).toBeGreaterThanOrEqual((width - imageWidth) / 2);
      expect(r.right).toBeLessThanOrEqual((width + imageWidth) / 2);
      expect(r.top).toBeGreaterThanOrEqual(target.querySelector('[data-feature="detect-video"]')!.getBoundingClientRect().bottom);
      expect(r.bottom).toBeLessThanOrEqual(height - Math.max(48, height * 0.1));
      expect(sub.scrollWidth).toBeLessThanOrEqual(sub.clientWidth + 1);
      expect(sub.scrollHeight).toBeLessThanOrEqual(sub.clientHeight + 1);
    });
  }
});

test.each(VIT_CUES)('the 3:57 region stays inside the stage above the player controls for cue $seq', async (cue) => {
  api(() => [200, {duration_ms: 600000, cues: VIT_CUES}]);
  const target = document.body.appendChild(document.createElement('div'));
  const video = target.appendChild(document.createElement('video'));
  video.style.cssText = 'width:100%;height:100%';
  shown = mount(Overlay, {target, props: {pageUrl: 'https://talks.example.org/vit', video, timeMs: cue.start_ms + 1000, durationMs: 600000,
    initial: {stage: 'ready', percent: 100, cost_krw: 3, failure_reason: null, video_key: 'vk'}}});
  for (const [w, h] of [[1024, 760], [1280, 720], [1920, 1080], [384, 854]]) {
    await page.viewport(w, h);
    target.style.cssText = `position:fixed;top:0;left:0;width:${w}px;aspect-ratio:16/9`;
    await vi.waitFor(() => {
      const sub = target.querySelector<HTMLElement>('[data-feature="watch-subtitles"]')!;
      expect(sub.textContent).toBe(cue.text_ko);
      const area = video.getBoundingClientRect();
      expect(parseFloat(getComputedStyle(sub).fontSize)).toBeCloseTo(Math.max(14, w * 0.03), 1);
      expectSubtitleFits(sub, area);
      expect(sub.getBoundingClientRect().bottom).toBeLessThanOrEqual(area.bottom - Math.max(48, area.height * 0.1));
    });
  }
});

test('a long Korean cue renders on two balanced lines at phone, windowed and fullscreen sizes', async () => {
  api(() => [200, {duration_ms: 600000, cues: [{seq: 0, start_ms: 1000, end_ms: 4000, text_ko: LONG_CUE}]}]);
  const target = document.body.appendChild(document.createElement('div'));
  const video = target.appendChild(document.createElement('video'));
  video.style.cssText = 'width:100%;height:100%';
  shown = mount(Overlay, {target, props: {pageUrl: 'https://talks.example.org/7', video, timeMs: 1500, durationMs: 600000,
    initial: {stage: 'ready', percent: 100, cost_krw: 3, failure_reason: null, video_key: 'vk'}}});
  // The watch screen's player: the phone's page width less its 16 px margins, a 1280 px window, a 1920 px full screen.
  for (const [w, h, width, height] of [[384, 854, 352, 198], [1280, 800, 1248, 702], [1920, 1080, 1920, 1080]]) {
    await page.viewport(w, h);
    target.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;height:${height}px`;
    await vi.waitFor(() => {
      const sub = target.querySelector<HTMLElement>('[data-feature="watch-subtitles"]')!;
      expect(sub.textContent?.trim()).toBe(LONG_CUE);
      const widths = lineWidths(sub);
      expect(widths.length, `${w}x${h}: ${widths}`).toBe(2);
      expect(Math.min(...widths) / Math.max(...widths), `${w}x${h}: lines of ${widths}`).toBeGreaterThan(0.75);
    });
  }
});

const deletionCases = ['native', 'broadcast'].flatMap(source => ['ready', 'failed'].map(stage => ({source, stage})));
function deletedVideo(source: string, key: string) {
  if (source === 'native') window.dispatchEvent(new CustomEvent('vto-video-deleted', {detail: key}));
  else {
    const channel = new BroadcastChannel('vto-library');
    onTestFinished(() => channel.close());
    channel.postMessage(key);
  }
}

test.each(deletionCases)('deleting another video preserves cues through a failed refresh: $source $stage', async ({source, stage}) => {
  api(c => c.path === '/jobs' ? [500, {message: 'Unavailable'}] : [200, {
    duration_ms: 600000, cues: [{seq: 0, start_ms: 1000, end_ms: 4000, text_ko: 'Unrelated saved cue'}]}]);
  const target = document.body.appendChild(document.createElement('div'));
  shown = mount(Overlay, {target, props: {pageUrl: 'https://talks.example.org/7', timeMs: 1500, durationMs: 600000,
    initial: {stage, percent: 100, cost_krw: 3, failure_reason: null, video_key: 'vk'}}});
  await vi.waitFor(() => expect(text(target)).toContain('Unrelated saved cue'));
  deletedVideo(source, 'other-video');
  await vi.waitFor(() => expect(calls.some(c => c.path === '/jobs')).toBe(true), {timeout: 2500});
  expect(text(target)).toContain('Unrelated saved cue');
  expect(calls.filter(c => c.path === '/videos/vk/subtitles')).toHaveLength(1);
  expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
});

test.each(deletionCases)('a late subtitle response after deletion cannot restore cached cues: $source $stage', async ({source, stage}) => {
  let reply: (a: any) => void=()=>{};
  api(c => c.path === '/jobs' ? [410,{message:'Deleted',deletion_token:'new-token'}]
    : new Promise(resolve=>{reply=resolve;}));
  const target=document.body.appendChild(document.createElement('div'));
  shown=mount(Overlay,{target,props:{pageUrl:'https://talks.example.org/7',timeMs:1500,durationMs:600000,
    initial:{stage,percent:100,cost_krw:3,failure_reason:null,video_key:'vk'}}});
  await vi.waitFor(()=>expect(calls.some(c=>c.path==='/videos/vk/subtitles')).toBe(true));
  deletedVideo(source, 'vk');
  await vi.waitFor(()=>expect(text(target)).toContain('Deleted'));
  reply([200,{duration_ms:600000,cues:[{seq:0,start_ms:1000,end_ms:4000,text_ko:'Deleted subtitle'}]}]);
  await new Promise(resolve=>setTimeout(resolve,50));
  expect(text(target)).not.toContain('Deleted subtitle');
  expect(calls.filter(c=>c.method==='POST')).toHaveLength(0);
});

test.each(['native', 'broadcast'])('deletion before the first job response cannot revive that video: %s', async source => {
  let resolveJob: (answer: any) => void = () => {};
  let first = true;
  api(c => {
    if (c.path === '/jobs') {
      if (first) { first = false; return new Promise(resolve => { resolveJob = resolve; }); }
      return [410, {message: 'Deleted', deletion_token: 'new-token'}];
    }
    return [200, {duration_ms: 600000, cues: [{seq: 0, start_ms: 1000, end_ms: 4000, text_ko: 'Deleted subtitle'}]}];
  });
  const target = document.body.appendChild(document.createElement('div'));
  shown = mount(Overlay, {target, props: {pageUrl: 'https://talks.example.org/7', timeMs: 1500, durationMs: 600000}});
  await vi.waitFor(() => expect(first).toBe(false));
  deletedVideo(source, 'vk');
  await new Promise(resolve => setTimeout(resolve, 50));
  resolveJob([200, {stage: 'ready', percent: 100, cost_krw: 3, failure_reason: null, video_key: 'vk'}]);
  await vi.waitFor(() => expect(text(target)).toContain('Deleted'), {timeout: 2500});
  expect(text(target)).not.toContain('Deleted subtitle');
  expect(calls.filter(c => c.path.endsWith('/subtitles'))).toHaveLength(0);
});

test.each(['native', 'broadcast'].flatMap(source => ['known', 'unknown'].map(identity => ({source, identity}))))(
  'confirmed recreation replaces earlier deletion markers: $source $identity identity', async ({source, identity}) => {
  let state = identity === 'known' ? 'ready' : 'pending';
  let resolveJob: ((answer: any) => void) | undefined;
  let consent = false;
  const ready = {stage: 'ready', percent: 100, cost_krw: 3, failure_reason: null, video_key: 'vk'};
  api(c => {
    if (c.method === 'POST') { state = 'recreated'; return [200, ready]; }
    if (c.path === '/jobs') {
      if (state === 'pending') return new Promise(resolve => { resolveJob = resolve; });
      return state === 'deleted' ? [410, {message: 'Deleted', deletion_token: 'new-token'}] : [200, ready];
    }
    return [200, {duration_ms: 600000, cues: [{seq: 0, start_ms: 1000, end_ms: 4000,
      text_ko: state === 'recreated' ? 'New saved cue' : 'Old saved cue'}]}];
  });
  vi.stubGlobal('confirm', () => consent);
  const target = document.body.appendChild(document.createElement('div'));
  shown = mount(Overlay, {target, props: {pageUrl: 'https://talks.example.org/7', timeMs: 1500, durationMs: 600000,
    initial: identity === 'known' ? ready : undefined}});
  if (identity === 'known') await vi.waitFor(() => expect(text(target)).toContain('Old saved cue'));
  else await vi.waitFor(() => expect(resolveJob).toBeDefined());
  state = 'deleted'; deletedVideo(source, 'vk');
  await new Promise(resolve => setTimeout(resolve, 50));
  resolveJob?.([410, {message: 'Deleted', deletion_token: 'new-token'}]);
  await vi.waitFor(() => expect(text(target)).toContain('Deleted'));
  const detect = target.querySelector<HTMLButtonElement>('[data-feature="detect-video"]')!;
  detect.click();
  expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
  expect(text(target)).not.toContain('New saved cue');
  consent = true; detect.click();
  await vi.waitFor(() => expect(text(target)).toContain('New saved cue'));
  const posts = calls.filter(c => c.method === 'POST');
  expect(posts).toHaveLength(1);
  expect(posts[0].body.deletion_token).toBe('new-token');
});

test.each(['native', 'broadcast'])('deletion after consent still rejects a late creation response: %s', async source => {
  let resolveCreation: ((answer: any) => void) | undefined;
  let latest = false;
  api(c => c.method === 'POST' ? new Promise(resolve => { resolveCreation = resolve; })
    : c.path === '/jobs' ? [410, {message: latest ? 'Deleted again' : 'Deleted', deletion_token: 'new-token'}]
    : [200, {duration_ms: 600000, cues: [{seq: 0, start_ms: 1000, end_ms: 4000, text_ko: 'New saved cue'}]}]);
  vi.stubGlobal('confirm', () => true);
  const target = document.body.appendChild(document.createElement('div'));
  shown = mount(Overlay, {target, props: {pageUrl: 'https://talks.example.org/7', timeMs: 1500, durationMs: 600000}});
  await vi.waitFor(() => expect(text(target)).toContain('Deleted'));
  target.querySelector<HTMLButtonElement>('[data-feature="detect-video"]')!.click();
  await vi.waitFor(() => expect(resolveCreation).toBeDefined());
  latest = true; deletedVideo(source, 'vk');
  await new Promise(resolve => setTimeout(resolve, 50));
  resolveCreation!([200, {stage: 'ready', video_key: 'vk'}]);
  await vi.waitFor(() => expect(text(target)).toContain('Deleted again'), {timeout: 2500});
  expect(text(target)).not.toContain('New saved cue');
  expect(calls.filter(c => c.path.endsWith('/subtitles'))).toHaveLength(0);
  expect(calls.filter(c => c.method === 'POST')).toHaveLength(1);
});
afterEach(() => {
  if (shown) unmount(shown);
  shown = null;
});

test('the cue under the playback time, hidden while an ad plays', async () => {
  api(() => [
    200,
    {
      video_key: 'vk',
      duration_ms: 600_000,
      cues: [
        { seq: 2, start_ms: 5_000, end_ms: 8_000, text_ko: '두 번째 문장' },
        { seq: 1, start_ms: 1_000, end_ms: 4_000, text_ko: '첫 번째 문장' },
      ],
    },
  ]);
  const player = $state({ timeMs: 0, durationMs: 600_000 });
  const target = document.body.appendChild(document.createElement('div'));
  shown = mount(Overlay, {
    target,
    props: {
      pageUrl: 'https://talks.example.org/7',
      initial: { stage: 'ready', percent: 100, cost_krw: 3, failure_reason: null, video_key: 'vk' },
      get timeMs() {
        return player.timeMs;
      },
      get durationMs() {
        return player.durationMs;
      },
    },
  });
  const sub = () => target.querySelector('[data-feature="watch-subtitles"]');
  await vi.waitFor(() => expect(text(target)).toContain('자막 준비됨'));
  const at = (ms: number, length = 600_000) => {
    player.timeMs = ms;
    player.durationMs = length;
    flushSync();
    return sub() ? text(sub()!) : null;
  };
  expect(at(500)).toBeNull();
  expect(at(1_000)).toBe('첫 번째 문장');
  expect(at(3_999)).toBe('첫 번째 문장');
  expect(at(4_500)).toBeNull();
  expect(at(6_000)).toBe('두 번째 문장');
  // A 15 s ad: the player's length is the ad's.
  expect(at(2_000, 15_000)).toBeNull();
  expect(at(6_000, 600_400)).toBe('두 번째 문장');
});

// A failed latest job does not determine whether an older completed set exists.
test.each([
  ['initial', true], ['initial', false], ['poll', true], ['poll', false],
] as const)('failed jobs recover saved subtitles and keep the failure reason: %s, saved=%s', async (entry, saved) => {
  const failed = { stage: 'failed', percent: 0, cost_krw: 3, failure_reason: 'translate_failed', video_key: 'vk' };
  api(c => {
    if (c.path === '/jobs') return [200, failed];
    if (c.path === '/videos/vk/subtitles') return saved
      ? [200, { duration_ms: 600_000, cues: [{ seq: 0, start_ms: 1_000, end_ms: 4_000, text_ko: 'Saved subtitle' }] }]
      : [409, { error: 'not_ready' }];
    return [404, {}];
  });
  const target = document.body.appendChild(document.createElement('div'));
  shown = mount(Overlay, {
    target,
    props: {
      pageUrl: 'https://talks.example.org/7', timeMs: 2_000, durationMs: 600_000,
      initial: entry === 'initial' ? failed : { ...failed, stage: 'translating', failure_reason: null },
    },
  });
  await vi.waitFor(() => expect(calls.some(c => c.path === '/videos/vk/subtitles')).toBe(true), { timeout: 3_000 });
  await vi.waitFor(() => expect(text(target)).toContain('작업이 멈췄습니다. 번역하지 못했습니다.'));
  expect(text(target.querySelector('[data-feature="watch-subtitles"]')!)).toBe(saved ? 'Saved subtitle' : '한국어 자막이 여기에 뜹니다');
  expect((target.querySelector('[data-feature="detect-video"]') as HTMLButtonElement).disabled).toBe(false);
  expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
});
