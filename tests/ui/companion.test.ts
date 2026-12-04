// The app-owned companion's reader: the cue a gesture started on stays under
// the caret even when a report arrives mid-drag, and an account change closes
// the old reader while the next account can open a new one.
import { expect, onTestFinished, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import '../../src/ui/app.css';
import Companion from '../../src/companion/Companion.svelte';
import { $, api, calls, text } from './fake';

const DIGEST = 'a'.repeat(64);
const CUE = { seq: 0, start_ms: 0, end_ms: 4_000, text_ko: '어텐션만 있으면 됩니다.' };
const OTHER = { seq: 1, start_ms: 5_000, end_ms: 9_000, text_ko: '완전히 다른 자막입니다.' };

function view() {
  return {
    conversation: {
      id: '0123456789abcdef0123456789abcdef', video_key: 'vk', subtitle_version_digest: DIGEST,
      cue_seq: 0, start_utf16: 0, end_utf16: 2, selected_text: '어텐', title: 'Attention',
      source_sentence: 'Attention is all you need.', before: [], after: [], terms: [],
      created_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T00:00:00Z',
    },
    turns: [{ seq: 0, question: null, blocks: { version: 1, blocks: [{ kind: 'prose', text: '선택한 표현은 어텐션의 동작을 가리킵니다.' }] }, attempt_id: 'reader-1', created_at: '2026-12-04T00:00:00Z' }],
    attempts: [{ id: 'reader-1', kind: 'initial', state: 'succeeded', error: null, message: null, input_amount: 900, output_amount: 120, cost_krw: 3.4, model: 'gemini-3.8-flash', created_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T00:00:00Z' }],
    visual_state: null,
    cost_krw: 3.4,
    reused: false,
  };
}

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
  api((c) => {
    if (c.path === '/companion/action') return [200, {}];
    if (c.method === 'GET' && c.path === '/videos/vk/subtitles') return [200, { video_key: 'vk', subtitle_version_digest: DIGEST, cues: [CUE, OTHER] }];
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [200, view()];
    return [404, {}];
  });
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
const creates = () => calls.filter((c) => c.method === 'POST' && c.path === '/videos/vk/explanations');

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
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  expect(creates()[0].body.cue_seq).toBe(CUE.seq);
  expect(creates()[0].body.start_utf16).toBe(0);
  expect(creates()[0].body.end_utf16).toBe(2);
});

test('an account change closes the reader and the next account opens a new one', async () => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));

  const from = pointAt(band(root)!, 0, 'start');
  const to = pointAt(band(root)!, 2, 'end');
  downAt(from, 31);
  moveTo(to, 31);
  upAt(to, 31);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());

  window.dispatchEvent(new Event('vto-account-changed'));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  expect(band(root)).toBeNull();

  // The site page, reopened for the account now in use, reports a cue again.
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const again = pointAt(band(root)!, 0, 'start');
  const end = pointAt(band(root)!, 2, 'end');
  downAt(again, 32);
  moveTo(end, 32);
  upAt(end, 32);
  await vi.waitFor(() => expect(creates()).toHaveLength(2));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  expect(text($(root, '[data-feature="explanation-selection"]')!)).toContain('어텐');
});
