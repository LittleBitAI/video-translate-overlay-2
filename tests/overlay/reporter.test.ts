// The site page's player reports are not retired by a missing job: a video
// whose subtitles are not made yet, or whose job was deleted, still reports
// once a job exists. Only the page going away or the account changing ends
// reporting for good.
import { expect, onTestFinished, test, vi } from 'vitest';
import { mountOverlay } from '../../src/overlay';
import { VIT_CUES } from '../subtitle-lines';
import { page } from 'vitest/browser';
import { startPage } from '../../src/overlay/page';

type Reply = { status: number; body: any };
type Report = { subtitle_version_digest: string | null; cue_seq: number | null; action?: string };

const DIGEST = 'a'.repeat(64);
const CUE = { seq: 0, start_ms: 0, end_ms: 4_000, text_ko: '저장된 자막입니다.' };

function lecture() {
  document.body.innerHTML = '';
  document.body.style.margin = '0';
  const video = document.createElement('video');
  video.style.cssText = 'position:absolute;left:0;top:0;width:640px;height:360px';
  document.body.append(video);
  Object.defineProperty(video, 'currentTime', { configurable: true, get: () => 1 });
  Object.defineProperty(video, 'duration', { configurable: true, get: () => 60 });
  Object.defineProperty(video, 'paused', { configurable: true, get: () => true });
  onTestFinished(() => (document.body.innerHTML = ''));
}

test.each(['interval', 'pause', 'play', 'explain', 'history', 'double tap', 'gap end', 'gap start', 'ad start', 'ad end'])(
  'between ticks the reported cue and box describe the same frame: %s', async (trigger) => {
    await page.viewport(1280, 720);
    lecture();
    const video = document.querySelector('video')!;
    let time = trigger === 'gap end' ? 9 : 3.95;
    video.classList.toggle('ad-showing', trigger === 'ad end');
    Object.defineProperty(video, 'currentTime', { get: () => time });
    Object.defineProperty(video, 'paused', { get: () => false });
    video.play = async () => {};
    const next = { ...VIT_CUES[1], start_ms: 4000, end_ms: 8000 };
    const reports: any[] = [];
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    onTestFinished(() => vi.useRealTimers());
    const overlay = mountOverlay({
      video, pageUrl: location.href, title: 'Lecture', mediaUrl: null,
      request: async (_, path, body) => {
        if (path === '/jobs') return { status: 200, body: { stage: 'ready', job_id: 'j', video_key: 'vk' } };
        if (path === '/videos/vk/subtitles') return { status: 200, body: { duration_ms: 60000, cues: [CUE, next] } };
        if (path === '/player/report') reports.push(body);
        return { status: 200, body: { overlay_subtitles: trigger === 'double tap' } };
      },
    });
    onTestFinished(() => overlay.destroy());
    await expect.poll(() => reports.length).toBeGreaterThan(0);
    const root = document.querySelector('[data-vto="overlay"]')!.shadowRoot!;
    const sub = root.querySelector<HTMLElement>('.sub')!;
    vi.advanceTimersByTime(200);
    const before = reports.at(-1);
    time = trigger === 'gap start' ? 9 : 4.02;
    video.classList.toggle('ad-showing', trigger === 'ad start');
    if (trigger === 'pause' || trigger === 'play') {
      window.dispatchEvent(new MessageEvent('message', { data: { __vtoPlayback: {
        action: trigger, player: before.player, navigation: before.navigation,
      } } }));
    } else if (trigger === 'double tap') {
      const box = sub.getBoundingClientRect();
      for (let i = 0; i < 2; i++) window.dispatchEvent(new PointerEvent('pointerdown', {
        pointerType: 'touch', isPrimary: true, clientX: box.left + 5, clientY: box.top + 5,
      }));
    } else if (trigger === 'explain' || trigger === 'history') {
      root.querySelector<HTMLButtonElement>(`[data-vto="${trigger}"]`)!.click();
    } else {
      vi.advanceTimersByTime(50);
    }
    const posted = reports.at(-1);
    expect(posted).not.toBe(before);
    const empty = trigger === 'gap start' || trigger === 'ad start';
    expect(posted).toMatchObject({ ad: trigger === 'ad start', cue_seq: empty ? null : next.seq });
    // Compare the first report with the layout at the next normal render.
    vi.advanceTimersByTime(100);
    expect(sub.textContent).toBe(empty ? '' : next.text_ko);
    const { left, top, width, height } = sub.getBoundingClientRect();
    expect(posted.subtitle_rect).toEqual(empty ? null : { left, top, width, height });
    if (!empty && before.subtitle_rect) expect(height).toBeGreaterThan(before.subtitle_rect.height);
  },
);

const MISSING: { form: string; status: number; denied?: boolean }[] = [
  { form: 'a 404 answer', status: 404 },
  { form: 'a 410 answer', status: 410 },
  { form: 'a deletion of the served video', status: 0 },
  { form: 'a 403 on the report before the confirmed grant', status: 404, denied: true },
];

test('a playback acknowledgement echoes the reading session and companion page its pause named', async () => {
  await page.viewport(1280, 800);
  lecture();
  const video = document.querySelector('video')!;
  let paused = false;
  Object.defineProperty(video, 'paused', { configurable: true, get: () => paused });
  const reports: any[] = [];
  const overlay = startPage({
    top: null,
    request: async (method, path, body: any): Promise<Reply> => {
      if (method === 'GET' && path === '/jobs') {
        return { status: 200, body: { job_id: 'j', video_key: 'vk', stage: 'ready', title: 'Lecture', duration_ms: 60_000, cost_krw: 0 } };
      }
      if (method === 'GET' && path === '/videos/vk/subtitles') {
        return { status: 200, body: { video_key: 'vk', duration_ms: 60_000, subtitle_version_digest: DIGEST, cues: [CUE] } };
      }
      if (method === 'POST' && path === '/player/report') {
        reports.push(body);
        return { status: 200, body: { active: true, companion: true, overlay_subtitles: false } };
      }
      return { status: 404, body: {} };
    },
  });
  onTestFinished(() => overlay.stop());
  await expect.poll(() => reports.some((r) => r.subtitle_version_digest === DIGEST), { timeout: 10_000 }).toBe(true);
  const served = reports.find((r) => r.subtitle_version_digest === DIGEST);
  const send = (action: string, reading: unknown, page: unknown) => {
    const before = reports.length;
    window.dispatchEvent(new MessageEvent('message', {
      data: { __vtoPlayback: { action, player: served.player, navigation: served.navigation, reading, page } },
    }));
    return before;
  };
  // A pause names its reading session and companion page; the acknowledgement
  // carries both back with the playback state from just before the pause.
  const beforePause = send('pause', 7, 'page-a');
  await expect.poll(() => (reports.length > beforePause ? reports.at(-1) : null), { timeout: 5_000 }).toMatchObject({ was_playing: true, reading: 7, page: 'page-a' });
  paused = false;
  // A play has no session to acknowledge.
  const beforePlay = send('play', 7, 'page-a');
  await expect.poll(() => (reports.length > beforePlay ? reports.at(-1) : null), { timeout: 5_000 }).toMatchObject({ was_playing: null, reading: null, page: null });
  // A pause without a usable session or page is acknowledged as having none.
  const beforeBare = send('pause', 0, '');
  await expect.poll(() => (reports.length > beforeBare ? reports.at(-1) : null), { timeout: 5_000 }).toMatchObject({ was_playing: true, reading: null, page: null });
});

test.each(MISSING)('a missing job ($form) does not stop later reports to the companion', async ({ status, denied }) => {
  await page.viewport(1280, 800);
  lecture();
  let jobReady = status === 0;
  const reports: Report[] = [];
  const overlay = startPage({
    top: null,
    request: async (method, path, body: any): Promise<Reply> => {
      if (method === 'GET' && path === '/jobs') {
        if (!jobReady) return { status, body: { error: 'no_job' } };
        return { status: 200, body: { job_id: 'j', video_key: 'vk', stage: 'ready', title: 'Lecture', duration_ms: 60_000, cost_krw: 0 } };
      }
      if (method === 'GET' && path === '/videos/vk/subtitles') {
        return { status: 200, body: { video_key: 'vk', duration_ms: 60_000, subtitle_version_digest: DIGEST, cues: [CUE] } };
      }
      if (method === 'POST' && path === '/jobs') {
        jobReady = true;
        return { status: 200, body: { job_id: 'j', video_key: 'vk', stage: 'ready', reused: false } };
      }
      if (method === 'POST' && path === '/player/report') {
        reports.push(body);
        // Before the person confirms an embedded player the command refuses
        // the page's report; that refusal must not silence the reporter.
        if (denied && !jobReady) return { status: 403, body: { error: 'wrong_page' } };
        // P27 hides the companion when the named job does not exist, and shows
        // it for the served cue; the page's own subtitle follows that answer.
        return body?.subtitle_version_digest === DIGEST
          ? { status: 200, body: { active: true, companion: true, overlay_subtitles: false } }
          : { status: 200, body: { active: false, companion: false, overlay_subtitles: true } };
      }
      return { status: 404, body: {} };
    },
  });
  onTestFinished(() => overlay.stop());

  if (status === 0) {
    // A served video, then its deletion: the absence is reported, not retired.
    await expect.poll(() => reports.some((r) => r.subtitle_version_digest === DIGEST), { timeout: 10_000 }).toBe(true);
    window.dispatchEvent(new CustomEvent('vto-video-deleted', { detail: 'vk' }));
    await expect.poll(() => reports.some((r) => r.subtitle_version_digest === null), { timeout: 10_000 }).toBe(true);
  } else {
    // The initial answer carries no job: the page reports that, without the
    // permanent retire that used to silence every later report.
    await expect.poll(() => reports.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(reports.some((r) => r.action === 'retire')).toBe(false);
  }

  // The page makes the job from its own button; the served cue reports again.
  const host = document.querySelector('[data-vto="overlay"]') as HTMLElement;
  const button = host.shadowRoot!.querySelector('[data-vto="detect"]') as HTMLButtonElement;
  button.click();
  await expect.poll(() => reports.some((r) => r.subtitle_version_digest === DIGEST && r.cue_seq === CUE.seq), { timeout: 10_000 }).toBe(true);
});

test('two taps on the displayed subtitle open the reader once; a single tap sends nothing', async () => {
  await page.viewport(1280, 800);
  // The page (and a previous test's overlay handle) outlives this test's DOM.
  delete (window as any).__vtoPage;
  lecture();
  const reports: any[] = [];
  const overlay = startPage({
    top: null,
    request: async (method, path, body): Promise<Reply> => {
      if (method === 'GET' && path === '/jobs') {
        return { status: 200, body: { job_id: 'j', video_key: 'vk', stage: 'ready', title: 'Lecture', duration_ms: 60_000, cost_krw: 0 } };
      }
      if (method === 'GET' && path === '/videos/vk/subtitles') {
        return { status: 200, body: { video_key: 'vk', duration_ms: 60_000, subtitle_version_digest: DIGEST, cues: [CUE] } };
      }
      if (method === 'POST' && path === '/player/report') {
        reports.push(body);
        // Android has no band: the page keeps drawing its subtitle until the
        // reader's opener asks for the companion.
        const opened = body?.action === 'open_select';
        return { status: 200, body: { active: true, companion: opened, overlay_subtitles: !opened } };
      }
      return { status: 404, body: {} };
    },
  });
  onTestFinished(() => overlay.stop());
  await expect.poll(() => reports.some((r) => r.cue_seq === CUE.seq), { timeout: 10_000 }).toBe(true);
  const host = document.querySelector('[data-vto="overlay"]') as HTMLElement;
  const sub = host.shadowRoot!.querySelector('[data-vto="subtitle"]') as HTMLElement;
  const box = sub.getBoundingClientRect();
  const tap = (x = box.left + box.width / 2, y = box.top + box.height / 2) => {
    window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, bubbles: true }));
  };

  // One tap is the player's: no report names an action.
  tap();
  expect(reports.some((r) => r.action === 'open_select')).toBe(false);
  // The second tap within the same gesture completes it exactly once.
  tap();
  await expect.poll(() => reports.filter((r) => r.action === 'open_select').length, { timeout: 5_000 }).toBe(1);
  // A cancelled first tap is not half of a double tap.
  const before = reports.filter((r) => r.action === 'open_select').length;
  tap();
  window.dispatchEvent(new PointerEvent('pointercancel', { pointerType: 'touch', isPrimary: true, bubbles: true }));
  tap();
  await new Promise((r) => setTimeout(r, 50));
  expect(reports.filter((r) => r.action === 'open_select').length).toBe(before);
  // Two taps far apart on the line are two separate taps.
  tap(box.left + 4, box.top + 4);
  tap(box.right - 4, box.bottom - 4);
  await new Promise((r) => setTimeout(r, 50));
  expect(reports.filter((r) => r.action === 'open_select').length).toBe(before);
});
