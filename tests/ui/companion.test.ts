// The app-owned companion's reader: the cue a gesture started on stays under
// the caret even when a report arrives mid-drag, and an account change closes
// the old reader while the next account can open a new one.
import { expect, onTestFinished, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { flushSync, mount, unmount } from 'svelte';
import '../../src/ui/app.css';
import Companion from '../../src/companion/Companion.svelte';
import { $, api, button, calls, text } from './fake';
import { mountOverlay } from '../../src/overlay';
import { expectSubtitleFits, lineWidths, VIT_CUES } from '../subtitle-lines';
import { PROCESS } from './visual-fixtures';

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

function serve(answer: unknown = view()) {
  api((c) => {
    if (c.path === '/companion/action') return [200, {}];
    if (c.method === 'GET' && c.path === '/videos/vk/subtitles') return [200, { video_key: 'vk', subtitle_version_digest: DIGEST, cues: [CUE, OTHER] }];
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [200, answer];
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
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  expect(creates()[0].body.cue_seq).toBe(CUE.seq);
  expect(creates()[0].body.start_utf16).toBe(0);
  expect(creates()[0].body.end_utf16).toBe(2);
});

test('a replaced player’s report during the gesture and the reader opening keeps the pressed cue and reader', async () => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const from = pointAt(band(root)!, 0, 'start');

  downAt(from, 61);
  // The press names the player the gesture belongs to on the companion's own
  // channel, before any reader opens.
  await vi.waitFor(() => expect(calls.some((c) => c.path === '/companion/action' && c.body?.pressed === true && c.body?.player === 'player-1')).toBe(true));
  // The player the page replaced reports its own cue while the person is still
  // selecting: the frozen cue does not move and the claim is still the press's.
  send(report({ player: 'player-0', cue_seq: OTHER.seq, cue_start_ms: OTHER.start_ms, cue_end_ms: OTHER.end_ms, cue_text: OTHER.text_ko, playing: false }));
  expect(band(root)?.textContent).toBe(CUE.text_ko);

  const to = pointAt(band(root)!, 2, 'end');
  moveTo(to, 61);
  upAt(to, 61);
  // The reader opened locally; its panel claim to the app is still in flight
  // when the replaced player's report arrives again.
  send(report({ player: 'player-0', cue_seq: OTHER.seq, cue_start_ms: OTHER.start_ms, cue_end_ms: OTHER.end_ms, cue_text: OTHER.text_ko, playing: false }));
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  expect(text($(root, '[data-feature="explanation-selection"]')!)).toContain('어텐');
  await vi.waitFor(() => expect(calls.some((c) => c.path === '/companion/action' && c.body?.panel === true && c.body?.player === 'player-1')).toBe(true));
  // Every update names this companion page and carries the next sequence on
  // it, so the app can reject an older press, release or panel update.
  const modes = calls.filter((c) => c.path === '/companion/action' && c.body?.action === 'mode');
  const seqs = modes.map((c) => c.body.seq);
  expect(new Set(modes.map((c) => c.body.page)).size).toBe(1);
  expect(seqs.every((s, i) => s > 0 && (i === 0 || s > seqs[i - 1]))).toBe(true);
  // The press pause, the claim and the Return play of one reading session all
  // name the same session, so the app can refuse a Return held across a later
  // press on the same player.
  const pauses = calls.filter((c) => c.path === '/companion/action' && c.body?.action === 'pause' && c.body?.player === 'player-1');
  expect(pauses).toHaveLength(1);
  const reading = pauses[0].body.reading;
  expect(reading).toBeGreaterThan(0);
  expect(modes.filter((c) => c.body?.player === 'player-1' && (c.body.pressed || c.body.panel)).every((c) => c.body.reading === reading)).toBe(true);
  // The pending Return survived: it resumes the player the reader belongs to.
  button(root, '영상으로 돌아가기').click();
  await vi.waitFor(() => expect(calls.some((c) => c.path === '/companion/action' && c.body?.action === 'play' && c.body?.player === 'player-1')).toBe(true));
  const plays = calls.filter((c) => c.path === '/companion/action' && c.body?.action === 'play' && c.body?.player === 'player-1');
  expect(plays[0].body.reading).toBe(reading);
  expect($(root, '[data-feature="explanation-reader"]')).toBeNull();
});

test('each selection on the same player names its own reading session', async () => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const drag = (pointer: number) => {
    const from = pointAt(band(root)!, 0, 'start');
    const to = pointAt(band(root)!, 2, 'end');
    downAt(from, pointer);
    moveTo(to, pointer);
    upAt(to, pointer);
  };
  drag(71);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  button(root, '닫기').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  drag(72);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  const readings = calls.filter((c) => c.path === '/companion/action' && c.body?.action === 'pause').map((c) => c.body.reading);
  expect(readings).toHaveLength(2);
  expect(readings[1]).toBeGreaterThan(readings[0]);
});

test('a companion selection after resumed playback uses a fresh pause and ignores the old acknowledgement', async () => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  const actions = (action: string) => calls.filter(c => c.path === '/companion/action' && c.body.action === action).map(c => c.body);
  send(report({ action: 'open_select', playing: false }));
  const [first] = actions('pause');
  send(report({ action: 'open_history', playing: false }));
  send(report({ action: 'open_select', playing: true, cue_seq: OTHER.seq, cue_text: OTHER.text_ko, cue_start_ms: OTHER.start_ms, cue_end_ms: OTHER.end_ms }));
  expect(root.querySelector<HTMLTextAreaElement>('#vto-keyboard-cue')?.value).toBe(OTHER.text_ko);
  expect(actions('pause')).toHaveLength(2);
  const second = actions('pause')[1];
  expect(second.reading).toBeGreaterThan(first.reading);
  send(report({ playing: false, reading: first.reading, page: first.page, was_playing: false }));
  button(root, '영상으로 돌아가기').click();
  expect(actions('play')).toMatchObject([{ reading: second.reading, page: second.page }]);
});

test('the pressed subtitle version is submitted even when a report names a replacement', async () => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const from = pointAt(band(root)!, 0, 'start');
  downAt(from, 41);
  // The served version is replaced while the gesture is in progress. The band
  // still shows the pressed cue, so the release must submit its version too.
  send(report({ subtitle_version_digest: 'b'.repeat(64) }));
  const to = pointAt(band(root)!, 2, 'end');
  moveTo(to, 41);
  upAt(to, 41);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  expect(creates()[0].body.subtitle_version_digest).toBe(DIGEST);
  expect(creates()[0].body.cue_seq).toBe(CUE.seq);
});

test('a missing key opens the screens window and leaves the companion reader loaded', async () => {
  api((c) => {
    if (c.path === '/companion/action') return [200, {}];
    if (c.method === 'GET' && c.path === '/videos/vk/subtitles') return [200, { video_key: 'vk', subtitle_version_digest: DIGEST, cues: [CUE, OTHER] }];
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [428, { error: 'no_key', message: '개인키가 없어 설명을 시작하지 않았습니다.' }];
    if (c.method === 'POST' && c.path === '/settings/open') return [200, { opened: true }];
    return [404, {}];
  });
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const from = pointAt(band(root)!, 0, 'start');
  downAt(from, 42);
  const to = pointAt(band(root)!, 2, 'end');
  moveTo(to, 42);
  upAt(to, 42);
  await vi.waitFor(() => expect(text(root)).toContain('설정으로 가기'), { timeout: 5_000 });

  const settings = $(root, '[data-feature="explanation-settings"]')!;
  // Not a link: the companion may not navigate to the settings screen itself.
  expect(settings.tagName).toBe('BUTTON');
  settings.click();
  await vi.waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === '/settings/open')).toBe(true));
  // The reader document stays loaded: P27 keeps answering through vtoReport.
  expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull();
  expect(typeof (window as any).vtoReport).toBe('function');
});

test('an account change closes the reader and the next account opens a new one', async () => {
  const answer = view();
  const block = { kind: 'visual', id: 'v1', caption: '단계', fallback: '그림', program: PROCESS, initial_state: { step: 0 } };
  serve({ ...answer, turns: [{ ...answer.turns[0], blocks: { version: 1, blocks: [block] } }] });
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

  await vi.waitFor(() => expect(text(root)).toContain('현재 단계: 1'), { timeout: 10_000 });
  button(root, '다음').click();
  await vi.waitFor(() => expect(text(root)).toContain('현재 단계: 2'), { interval: 10 });
  window.dispatchEvent(new Event('vto-account-changed'));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  expect(band(root)).toBeNull();
  await new Promise(resolve => setTimeout(resolve, 550));
  expect(calls.filter(c => c.method === 'PUT')).toHaveLength(0);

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

test('a pause acknowledgement from the reader’s own reading session updates the Return state', async () => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const from = pointAt(band(root)!, 0, 'start');
  const to = pointAt(band(root)!, 2, 'end');
  downAt(from, 81);
  moveTo(to, 81);
  upAt(to, 81);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  const paused = calls.find((c) => c.path === '/companion/action' && c.body?.action === 'pause')!.body;
  // The page answers the pause: the player was no longer playing when it
  // arrived, so Return must leave it paused. The acknowledgement names the
  // session and the companion page the pause carried.
  send(report({ playing: false, was_playing: false, reading: paused.reading, page: paused.page }));
  button(root, '영상으로 돌아가기').click();
  flushSync();
  expect(calls.some((c) => c.path === '/companion/action' && c.body?.action === 'play')).toBe(false);
  expect($(root, '[data-feature="explanation-reader"]')).toBeNull();
});

test('a pause acknowledgement held from an earlier reading session cannot make Return resume a paused player', async () => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const drag = (pointer: number) => {
    const from = pointAt(band(root)!, 0, 'start');
    const to = pointAt(band(root)!, 2, 'end');
    downAt(from, pointer);
    moveTo(to, pointer);
    upAt(to, pointer);
  };
  // Reading 1 pauses the playing player; its acknowledgement is delayed.
  drag(82);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  button(root, '닫기').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  // The player stays paused, and reading 2 starts on that paused player.
  send(report({ playing: false }));
  drag(83);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  const pauses = calls.filter((c) => c.path === '/companion/action' && c.body?.action === 'pause').map((c) => c.body);
  expect(pauses).toHaveLength(2);
  expect(pauses[1].reading).toBeGreaterThan(pauses[0].reading);
  // Reading 2's own acknowledgement says the player was already paused.
  send(report({ playing: false, was_playing: false, reading: pauses[1].reading, page: pauses[1].page }));
  // Reading 1's held acknowledgement arrives last; it may not speak for 2.
  send(report({ playing: false, was_playing: true, reading: pauses[0].reading, page: pauses[0].page }));
  button(root, '영상으로 돌아가기').click();
  flushSync();
  expect(calls.some((c) => c.path === '/companion/action' && c.body?.action === 'play')).toBe(false);
  expect($(root, '[data-feature="explanation-reader"]')).toBeNull();
});

test('a reloaded companion’s reused reading number cannot accept the previous document’s acknowledgement', async () => {
  serve();
  const mountOne = () => {
    const target = document.createElement('div');
    document.body.append(target);
    const app = mount(Companion, { target });
    flushSync();
    return { target, app };
  };
  const drag = async (root: HTMLElement, pointer: number) => {
    const from = pointAt(band(root)!, 0, 'start');
    const to = pointAt(band(root)!, 2, 'end');
    downAt(from, pointer);
    moveTo(to, pointer);
    upAt(to, pointer);
    await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  };
  const pauses = () => calls.filter((c) => c.path === '/companion/action' && c.body?.action === 'pause').map((c) => c.body);
  const first = mountOne();
  onTestFinished(() => {
    if (!first.target.isConnected) return;
    unmount(first.app);
    first.target.remove();
  });
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(first.target)?.textContent).toBe(CUE.text_ko));
  // The first document pauses the playing player in its reading 1 and closes.
  await drag(first.target, 91);
  button(first.target, '닫기').click();
  await vi.waitFor(() => expect($(first.target, '[data-feature="explanation-reader"]')).toBeNull());
  const firstPause = pauses()[0];
  // The companion is reloaded while the player stays paused: the old document
  // goes away and the replacement document's counter starts again at 1.
  unmount(first.app);
  first.target.remove();
  const second = mountOne();
  onTestFinished(() => {
    unmount(second.app);
    second.target.remove();
  });
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report({ playing: false }));
  await vi.waitFor(() => expect(band(second.target)?.textContent).toBe(CUE.text_ko));
  await drag(second.target, 92);
  const secondPause = pauses()[1];
  expect(secondPause.reading).toBe(firstPause.reading);
  expect(secondPause.page).not.toBe(firstPause.page);
  // The replacement document's acknowledgement says the player was paused.
  send(report({ playing: false, was_playing: false, reading: secondPause.reading, page: secondPause.page }));
  // The departed document's held acknowledgement reuses the same reading
  // number; it may not speak for the replacement page.
  send(report({ playing: false, was_playing: true, reading: firstPause.reading, page: firstPause.page }));
  button(second.target, '영상으로 돌아가기').click();
  flushSync();
  expect(calls.some((c) => c.path === '/companion/action' && c.body?.action === 'play')).toBe(false);
  expect($(second.target, '[data-feature="explanation-reader"]')).toBeNull();
});

test('a deleted video closes its band and reader; another video leaves them alone', async () => {
  serve();
  const root = openCompanion();
  await vi.waitFor(() => expect(typeof (window as any).vtoReport).toBe('function'));
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const from = pointAt(band(root)!, 0, 'start');
  const to = pointAt(band(root)!, 2, 'end');
  downAt(from, 51);
  moveTo(to, 51);
  upAt(to, 51);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());

  // Another video's library entry was deleted: this companion keeps its reader.
  window.dispatchEvent(new CustomEvent('vto-video-deleted', { detail: 'other' }));
  flushSync();
  expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull();

  // This video's entry was deleted: the reader closes (its pending resume is
  // dropped with the session) and the band does not come back from a stale report.
  window.dispatchEvent(new CustomEvent('vto-video-deleted', { detail: 'vk' }));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  expect(band(root)).toBeNull();
});

test('the desktop companion centers its reader and collapses against the bottom of a transparent host', async () => {
  await page.viewport(1920, 1080);
  serve();
  const root = openCompanion();
  send(report());
  await vi.waitFor(() => expect(band(root)?.textContent).toBe(CUE.text_ko));
  const end = pointAt(band(root)!, 2, 'end');
  downAt(pointAt(band(root)!, 0, 'start'), 31);
  moveTo(end, 31);
  upAt(end, 31);
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  const shell = $(root, '.companion-shell')!;
  const expanded = shell.getBoundingClientRect();
  expect(expanded).toMatchObject({ width: 720, left: 600, top: 0, height: 1080 });
  expect(getComputedStyle($(root, '.vto-companion')!).backgroundColor).toBe('rgba(0, 0, 0, 0)');
  $(shell, '[aria-label="설명 접기"]')!.click();
  flushSync();
  const collapsed = shell.getBoundingClientRect();
  expect(collapsed.bottom).toBe(1080);
  expect(collapsed.height).toBeLessThan(540);
  expect(button(shell, '영상으로 돌아가기').getBoundingClientRect().bottom).toBeLessThanOrEqual(1080);
  $(shell, '[aria-label="설명 펼치기"]')!.click();
  flushSync();
  expect(shell.getBoundingClientRect().toJSON()).toEqual(expanded.toJSON());
  await page.viewport(375, 812);
  // The desktop shell also fills a narrow viewport before the media query switches to the sheet.
  await vi.waitFor(() => {
    const phone = shell.getBoundingClientRect();
    expect(phone.width).toBe(375);
    expect(phone.height).toBeLessThanOrEqual(812 * 0.82 + 1);
    expect(phone.bottom).toBe(812);
  });
  expect($(root, '#vto-follow-up')).toBeTruthy();
});
