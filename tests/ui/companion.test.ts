// A band press freezes the served cue. Only Watch can submit the selected range.
import { expect, onTestFinished, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { flushSync, mount, unmount } from 'svelte';
import '../../src/ui/app.css';
import Companion from '../../src/companion/Companion.svelte';
import { $, api, calls } from './fake';
import { mountOverlay } from '../../src/overlay';
import { expectSubtitleFits, lineWidths, VIT_CUES } from '../subtitle-lines';

const DIGEST = 'a'.repeat(64);
const CUE = { seq: 0, start_ms: 0, end_ms: 4_000, text_ko: '어텐션만 있으면 됩니다.' };
const OTHER = { seq: 1, start_ms: 5_000, end_ms: 9_000, text_ko: '완전히 다른 자막입니다.' };

function report(overrides: Record<string, unknown> = {}) {
  return {
    active: true, video_key: 'vk', title: 'Attention', subtitle_version_digest: DIGEST,
    cue_seq: CUE.seq, cue_start_ms: CUE.start_ms, cue_end_ms: CUE.end_ms, cue_text: CUE.text_ko,
    playing: true, ad: false, navigation: 0, player: 'player-1',
    subtitle_rect: { left: 40, top: 300, width: 800, height: 64 },
    viewport: { left: 0, top: 0, width: 960, height: 540 },
    dpr: 1, font_px: 48,
    ...overrides,
  };
}

/** `[x, y]` of a UTF-16 offset inside the band's one text node. */
function pointAt(line: HTMLElement, offset: number, side: 'start' | 'end'): { x: number; y: number } {
  const node = line.firstChild as Text;
  const r = document.createRange();
  const a = side === 'start' ? offset : Math.max(0, offset - 1);
  r.setStart(node, a);
  r.setEnd(node, a + 1);
  const rect = r.getBoundingClientRect();
  return { x: side === 'start' ? rect.left + 1 : rect.right - 1, y: rect.top + rect.height / 2 };
}

function downAt(point: { x: number; y: number }, pointerId: number) {
  window.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: point.x, clientY: point.y, pointerId, bubbles: true }));
}

function moveTo(point: { x: number; y: number }, pointerId: number) {
  window.dispatchEvent(new PointerEvent('pointermove', { button: 2, buttons: 2, clientX: point.x, clientY: point.y, pointerId, bubbles: true }));
}

function upAt(point: { x: number; y: number }, pointerId: number) {
  window.dispatchEvent(new PointerEvent('pointerup', { button: 2, clientX: point.x, clientY: point.y, pointerId, bubbles: true }));
}

function serve() {
  api(c => c.path === '/companion/action' ? [200, {}] : [403, {}]);
}

function openCompanion() {
  const target = document.createElement('div');
  document.body.append(target);
  const app = mount(Companion, { target });
  flushSync();
  onTestFinished(() => {
    unmount(app);
    target.remove();
  });
  return target;
}

function send(payload: Record<string, unknown>) {
  (window as any).vtoReport(payload);
  flushSync();
}

const band = (root: ParentNode) => $(root, '[data-feature="companion-subtitle"]');
const selections = () => calls.filter(c => c.body?.action === 'select');

test.each(VIT_CUES)('the companion fits the site measurement immediately after seeking to cue $seq', async (cue) => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  const video = document.body.appendChild(document.createElement('video'));
  video.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;object-fit:contain';
  Object.defineProperties(video, {
    videoWidth: { value: 1920 }, videoHeight: { value: 1080 }, duration: { value: 600 },
  });
  const reports: {cue_seq: number; subtitle_rect: DOMRect; video_rect: DOMRect; font_px: number}[] = [];
  const overlay = mountOverlay({
    video, pageUrl: 'https://talks.example.org/vit', title: 'ViT', mediaUrl: null,
    request: async (_, path, body) => {
      if (path === '/jobs') return { status: 200, body: { stage: 'ready', video_key: 'vk', job_id: 'j' } };
      if (path === '/videos/vk/subtitles') return { status: 200, body: { duration_ms: 600000, cues: [CUE, ...VIT_CUES] } };
      if (path === '/player/report') reports.push(body as typeof reports[number]);
      return { status: 200, body: { overlay_subtitles: false } };
    },
  });
  onTestFinished(() => { overlay.destroy(); video.remove(); });
  await vi.waitFor(() => expect(reports.at(-1)?.cue_seq).toBe(CUE.seq));
  const sub = document.querySelector('[data-vto="overlay"]')!.shadowRoot!.querySelector<HTMLElement>('.sub')!;
  for (const [w, h] of [[1024, 760], [1280, 720], [1920, 1080], [384, 854]]) {
    await page.viewport(w, h);
    video.currentTime = 1;
    video.dispatchEvent(new Event('seeked'));
    video.currentTime = cue.start_ms / 1000 + 1;
    video.dispatchEvent(new Event('seeked'));
    const { cue_seq, subtitle_rect, video_rect, font_px } = reports.at(-1)!;
    expect(cue_seq).toBe(cue.seq);
    expect(sub.textContent).toBe(cue.text_ko);
    expectSubtitleFits(sub, new DOMRect(video_rect.left, video_rect.top, video_rect.width, video_rect.height));
    expect(subtitle_rect.height).toBe(sub.getBoundingClientRect().height);
    const lines = lineWidths(sub).length;
    if (cue.seq === 51) expect(lines).toBeGreaterThan(1);
    await page.viewport(Math.floor(subtitle_rect.width), Math.floor(subtitle_rect.height));
    send(report({ cue_seq, subtitle_rect, font_px, cue_text: cue.text_ko }));
    const line = band(root)!;
    // Headless Chromium uses overlay scrollbars even with a stable gutter.
    expect(getComputedStyle(document.documentElement).scrollbarGutter).toBe('auto');
    expect(line.clientWidth).toBe(innerWidth);
    expect(lineWidths(line)).toHaveLength(lines);
    expectSubtitleFits(line, new DOMRect(0, 0, innerWidth, innerHeight));
  }
});

test('a report during the drag does not replace the cue the gesture started on', async () => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const from = pointAt(band(root)!, 0, 'start');
  const to = pointAt(band(root)!, 2, 'end');

  downAt(from, 21);
  // The page pauses and reports again; its current cue has moved on.
  send(report({ cue_seq: OTHER.seq, cue_start_ms: OTHER.start_ms, cue_end_ms: OTHER.end_ms, cue_text: OTHER.text_ko, playing: false }));
  expect(band(root)?.textContent).toBe(CUE.text_ko);

  moveTo(to, 21);
  upAt(to, 21);
  await vi.waitFor(() => expect(selections()).toHaveLength(1));
  expect(selections()[0].body.cue_seq).toBe(CUE.seq);
  expect(selections()[0].body.start_utf16).toBe(0);
  expect(selections()[0].body.end_utf16).toBe(2);
  expect(calls.every(c => c.path === '/companion/action')).toBe(true);
  expect(selections()[0].body).toMatchObject({ player: 'player-1', navigation: 0, reading: 1, was_playing: true,
    subtitle_version_digest: DIGEST, video_key: 'vk' });
  expect($(root, '[role=dialog]')).toBeNull();
});

test.each([true, false])('a cancelled press restores only playing video (%s)', async playing => {
  serve();
  const root = openCompanion();
  send(report({ playing, clock: 8 }));
  const from = pointAt(band(root)!, 0, 'start');
  downAt(from, 22);
  upAt(from, 22);
  await vi.waitFor(() => expect(calls.some(c => c.body?.pressed === false)).toBe(true));
  expect(calls.find(c => c.body?.action === 'pause')?.body.reading).toBe(9);
  expect(calls.some(c => c.body?.action === 'play')).toBe(playing);
  expect(selections()).toHaveLength(0);
  send(report({ reader_open: true }));
  downAt(from, 23);
  upAt(from, 23);
  expect(calls.filter(c => c.body?.action === 'pause')).toHaveLength(1);
});
