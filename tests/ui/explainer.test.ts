// The shared subtitle-explanation reader on the app-owned watch screen:
// right-drag selection, the keyboard path, history, follow-ups, costs, visual
// state, return/close playback and the wide panel vs narrow sheet.
import { flushSync } from 'svelte';
import { expect, onTestFinished, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import '../../src/ui/app.css';
import { $, $$, api, button, calls, open, text, type as typeInto } from './fake';
import { PROCESS } from './visual-fixtures';

const FILE = 'https://media.example.org/lectures/attention.mp4';
const DIGEST = 'a'.repeat(64);
const CUE = { seq: 0, start_ms: 12_000, end_ms: 16_000, text_ko: '어텐션만 있으면 됩니다.' };
const TOKENS = [
  { text: '어텐션', start_utf16: 0, end_utf16: 3 },
  { text: '있으면', start_utf16: 5, end_utf16: 8 },
  { text: '됩니다', start_utf16: 9, end_utf16: 12 },
];
const NEXT = { seq: 1, start_ms: 18_000, end_ms: 22_000, text_ko: '다음 자막입니다.' };
// "션만 있" is UTF-16 [2, 6) of the cue.
const SELECTED = '션만 있';

function view(overrides: Record<string, unknown> = {}) {
  return {
    conversation: {
      id: '0123456789abcdef0123456789abcdef', video_key: 'vk', subtitle_version_digest: DIGEST,
      cue_seq: 0, start_utf16: 2, end_utf16: 6, selected_text: SELECTED, title: 'Attention',
      source_sentence: 'Attention is all you need.', before: [], after: [], terms: [],
      created_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T00:00:00Z',
    },
    turns: [{ seq: 0, question: null, blocks: { version: 1, blocks: [{ kind: 'prose', text: '선택한 표현은 어텐션의 동작을 가리킵니다.' }] }, attempt_id: 'reader-1', created_at: '2026-12-04T00:00:00Z' }],
    attempts: [{ id: 'reader-1', kind: 'initial', state: 'succeeded', error: null, message: null, input_amount: 900, output_amount: 120, cost_krw: 3.4, model: 'gemini-3.8-flash', created_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T00:00:00Z' }],
    visual_state: null,
    cost_krw: 3.4,
    reused: false,
    ...overrides,
  };
}

/** A ready video starting inside CUE at 12.5 s. */
async function ready(handle: (c: any) => [number, unknown] | Promise<[number, unknown]>, width = 1280, height = 720, cues = [CUE]) {
  await page.viewport(width, height);
  api((c) => {
    if (c.path === '/browser') return [200, { url: FILE, job: { job_id: 'j', video_key: 'vk', stage: 'ready', percent: 100, cost_krw: 0.4, failure_reason: null } }];
    if (c.path === '/jobs') return [200, { job_id: 'j', video_key: 'vk', stage: 'ready', percent: 100, cost_krw: 0.4, failure_reason: null }];
    if (c.path === '/videos/vk/subtitles') return [200, { video_key: 'vk', duration_ms: 60_000, subtitle_version_digest: DIGEST, cues }];
    if (c.path === '/subtitles/tokenize' && c.body.text === CUE.text_ko) return [200, { tokens: TOKENS }];
    return handle(c);
  });
  const root = open('/');
  await vi.waitFor(() => expect($(root, 'video')).not.toBeNull());
  const video = $(root, 'video') as HTMLVideoElement;
  Object.defineProperty(video, 'duration', { configurable: true, get: () => 60, set: () => {} });
  Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: 12.5 });
  video.dispatchEvent(new Event('durationchange'));
  video.dispatchEvent(new Event('timeupdate'));
  await vi.waitFor(() => expect($(root, '[data-feature="watch-subtitles"]')?.textContent).toBe(CUE.text_ko));
  return { root, video };
}

/** Makes the player report itself as playing, and records pause/play calls. */
function playback(video: HTMLVideoElement) {
  let playing = true;
  Object.defineProperty(video, 'paused', { configurable: true, get: () => !playing });
  const play = vi.spyOn(video, 'play').mockImplementation(async () => { playing = true; });
  const pause = vi.spyOn(video, 'pause').mockImplementation(() => { playing = false; });
  return { play, pause, setPlaying: (value: boolean) => (playing = value) };
}

/** The x,y of a UTF-16 offset inside the subtitle's one text node. */
function pointAt(line: HTMLElement, offset: number, side: 'start' | 'end'): { x: number; y: number } {
  const node = line.firstChild as Text;
  const r = document.createRange();
  const a = side === 'start' ? offset : Math.max(0, offset - 1);
  r.setStart(node, a);
  r.setEnd(node, a + 1);
  const rect = r.getBoundingClientRect();
  return { x: side === 'start' ? rect.left + 1 : rect.right - 1, y: rect.top + rect.height / 2 };
}

/** A real right-button drag over the subtitle: press at `start`, release at `end`. */
function rightDrag(line: HTMLElement, start: number, end: number) {
  const from = pointAt(line, start, 'start');
  const to = pointAt(line, end, 'end');
  window.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: from.x, clientY: from.y, pointerId: 7, bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { button: 2, buttons: 2, clientX: to.x, clientY: to.y, pointerId: 7, bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { button: 2, clientX: to.x, clientY: to.y, pointerId: 7, bubbles: true }));
}

/** An ordinary right-click: the same point pressed and released, no movement. */
function rightClick(line: HTMLElement, offset: number) {
  const at = pointAt(line, offset, 'start');
  window.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: at.x, clientY: at.y, pointerId: 8, bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { button: 2, clientX: at.x, clientY: at.y, pointerId: 8, bubbles: true }));
}

const creates = () => calls.filter((c) => c.method === 'POST' && c.path === '/videos/vk/explanations');

test('a right-drag selects the exact UTF-16 range, pauses, and sends one request', async () => {
  const { root, video } = await ready((c) => (c.method === 'POST' && c.path === '/videos/vk/explanations' ? [200, view()] : [404, {}]));
  const { pause, play, setPlaying } = playback(video);
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  expect(pause).toHaveBeenCalled();
  expect(creates()[0].body).toEqual({
    subtitle_version_digest: DIGEST, cue_seq: 0, start_utf16: 2, end_utf16: 6, submission_id: expect.stringMatching(/^reader-[A-Za-z0-9_-]{1,100}$/),
  });
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  // The heading falls back to the selected wording for a conversation without a topic title.
  await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-title"]')!)).toBe(SELECTED));
  // The compact chip names the cue time and reveals the exact quote on click.
  const chip = $(root, '[data-feature="explanation-original"]')!;
  expect(text(chip)).toBe('0:12 · 원문');
  expect($(root, '[data-feature="explanation-selection"]')).toBeNull();
  chip.click();
  flushSync();
  expect(text($(root, '[data-feature="explanation-selection"]')!)).toContain(SELECTED);
  chip.click();
  flushSync();
  expect($(root, '[data-feature="explanation-selection"]')).toBeNull();
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'), { timeout: 5_000, interval: 20 });
  expect(text($(root, '[data-feature="explanation-cost"]')!)).toBe('든 비용 3.4원');
  // The desktop rail has no Return control: the player sits beside the reader.
  expect(text(root)).not.toContain('영상으로 돌아가기');
  expect(text(root)).not.toContain('닫기');
  expect(play).not.toHaveBeenCalled();
  // Playing from the player itself releases the frozen band; the conversation stays.
  setPlaying(true);
  video.dispatchEvent(new Event('play'));
  expect(play).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(text($(root, '.cue-card.active')!)).toContain('현재 자막'));
  expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.');
  expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull();
});

test('an ordinary right-click or a cancelled drag sends nothing, unfreezes the cue and resumes the player', async () => {
  const { root, video } = await ready(() => [404, {}]);
  const { play } = playback(video);
  const band = () => $(root, '[data-feature="watch-subtitles"]');
  rightClick(band()!, 2);
  expect(creates()).toHaveLength(0);
  expect(play).toHaveBeenCalledTimes(1);
  // The frozen cue is released: outside it, the band follows the clock again.
  video.currentTime = 30;
  video.dispatchEvent(new Event('timeupdate'));
  await vi.waitFor(() => expect(band()).toBeNull());
  video.currentTime = 12.5;
  video.dispatchEvent(new Event('timeupdate'));
  await vi.waitFor(() => expect(band()?.textContent).toBe(CUE.text_ko));
  // A cancelled drag (Escape while dragging) is the same: no request, the player
  // continues, and the cue is not held on the band.
  const from = pointAt(band()!, 2, 'start');
  window.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: from.x, clientY: from.y, pointerId: 9, bubbles: true }));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { button: 2, clientX: from.x, clientY: from.y, pointerId: 9, bubbles: true }));
  expect(creates()).toHaveLength(0);
  expect(play).toHaveBeenCalledTimes(2);
  video.currentTime = 30;
  video.dispatchEvent(new Event('timeupdate'));
  await vi.waitFor(() => expect(band()).toBeNull());
});

/** A live SSE response whose events the test pushes one at a time. */
function sseAnswer() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  return {
    response: new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    send(event: unknown) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    close() {
      controller.close();
    },
  };
}

test('a streamed explanation shows prose, an inline diagram loader and the ready diagram before the stored turn', async () => {
  const answer = sseAnswer();
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') {
      expect(c.query.stream).toBe('1');
      return answer.response;
    }
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  answer.send({ type: 'prose_delta', text: '먼저 선택한 표현을 풀어 봅니다.' });
  await vi.waitFor(() => expect(text(root)).toContain('먼저 선택한 표현을 풀어 봅니다.'));
  expect($(root, '[data-feature="explanation-stream"]')).not.toBeNull();
  answer.send({ type: 'diagram_loading', slot: 0, id: 'd1', caption: '단계 그림' });
  await vi.waitFor(() => expect($(root, '[data-feature="diagram-loading"]')).not.toBeNull());
  expect(text($(root, '[data-feature="diagram-loading"]')!)).toContain('단계 그림');
  answer.send({
    type: 'block_ready', slot: 0, id: 'd1',
    block: { kind: 'diagram', id: 'd1', caption: '단계 그림', layout: 'sequence',
      nodes: [{ id: 'a', label: '입력', tone: 'neutral' }, { id: 'b', label: '출력', tone: 'neutral' }] },
  });
  await vi.waitFor(() => expect($(root, '.visual-card')).not.toBeNull());
  expect($(root, '[data-feature="diagram-loading"]')).toBeNull();
  expect(text($(root, '.visual-card')!)).toContain('입력');
  answer.send({ type: 'prose_delta', text: '그림 뒤의 설명입니다.' });
  await vi.waitFor(() => expect(text(root)).toContain('그림 뒤의 설명입니다.'));
  answer.send({ type: 'result', status: 200, body: view() });
  answer.close();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-cost"]')).not.toBeNull());
  expect($(root, '[data-feature="explanation-stream"]')).toBeNull();
  expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.');
});

test('a streamed follow-up shows its question, prose and loader above the earlier turn', async () => {
  const follow = sseAnswer();
  const stored = view({
    turns: [
      view().turns[0],
      { seq: 1, question: '다시 비교해 주세요.', blocks: { version: 1, blocks: [{ kind: 'prose', text: '비교 설명입니다.' }] }, attempt_id: 'reader-2', created_at: '2026-12-04T00:00:01Z' },
    ],
  });
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [200, view()];
    if (c.method === 'POST' && c.path === '/explanations/0123456789abcdef0123456789abcdef/turns') {
      expect(c.query.stream).toBe('1');
      return follow.response;
    }
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'));
  const input = $(root, '[data-feature="explanation-follow-up"]') as HTMLTextAreaElement;
  const send = $(root, '[data-feature="explanation-send"]') as HTMLButtonElement;
  typeInto(input, '다시 비교해 주세요.');
  await vi.waitFor(() => expect(send.disabled).toBe(false));
  send.click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-stream"]')).not.toBeNull());
  follow.send({ type: 'prose_delta', text: '비교를 시작합니다.' });
  await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-stream"]')!)).toContain('비교를 시작합니다.'));
  expect(text($(root, '[data-feature="explanation-stream"]')!)).toContain('다시 비교해 주세요.');
  expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.');
  follow.send({ type: 'diagram_loading', slot: 0, id: 'd1', caption: '비교 그림' });
  await vi.waitFor(() => expect($(root, '[data-feature="diagram-loading"]')).not.toBeNull());
  follow.send({
    type: 'block_ready', slot: 0, id: 'd1',
    block: { kind: 'diagram', id: 'd1', caption: '비교 그림', layout: 'compare',
      nodes: [{ id: 'a', label: '방식 A', tone: 'neutral' }, { id: 'b', label: '방식 B', tone: 'neutral' }],
      attributes: [{ label: '속도', values: { a: '빠름', b: '느림' } }] },
  });
  await vi.waitFor(() => expect(text($(root, '.visual-card')!)).toContain('속도'));
  follow.send({ type: 'result', status: 200, body: stored });
  follow.close();
  await vi.waitFor(() => expect(text(root)).toContain('비교 설명입니다.'));
  expect($(root, '[data-feature="explanation-stream"]')).toBeNull();
  expect(text(root)).not.toContain('비교를 시작합니다.');
});

test('streamed prose blocks stay separate after a skipped slot and replace only their own block', async () => {
  const answer = sseAnswer();
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return answer.response;
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  answer.send({ type: 'prose_delta', block: 0, text: '첫 프로 문단입니다.' });
  await vi.waitFor(() => expect(text(root)).toContain('첫 프로 문단입니다.'));
  answer.send({ type: 'prose_end', block: 0 });
  answer.send({ type: 'diagram_loading', slot: 0, id: 'd1', caption: '그림' });
  await vi.waitFor(() => expect($(root, '[data-feature="diagram-loading"]')).not.toBeNull());
  answer.send({ type: 'slot_skipped', slot: 0, id: 'd1' });
  await vi.waitFor(() => expect($(root, '[data-feature="diagram-loading"]')).toBeNull());
  answer.send({ type: 'prose_delta', block: 1, text: '둘째 프로 문단입니다.' });
  await vi.waitFor(() => expect(text(root)).toContain('둘째 프로 문단입니다.'));
  const liveProse = () => $$(root, '[data-feature="explanation-stream"] .vto-prose');
  expect(liveProse()).toHaveLength(2);
  expect(text(liveProse()[0])).toBe('첫 프로 문단입니다.');
  expect(text(liveProse()[1])).toBe('둘째 프로 문단입니다.');
  answer.send({ type: 'prose_replace', block: 1, text: '고쳐진 둘째 문단입니다.' });
  await vi.waitFor(() => expect(text(root)).toContain('고쳐진 둘째 문단입니다.'));
  expect(liveProse()).toHaveLength(2);
  expect(text(liveProse()[0])).toBe('첫 프로 문단입니다.');
  expect(text(root)).not.toContain('둘째 프로 문단입니다.');
  answer.send({ type: 'result', status: 200, body: view() });
  answer.close();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-cost"]')).not.toBeNull());
  expect($(root, '[data-feature="explanation-stream"]')).toBeNull();
});

test('a broken event stream clears the reader and shows a retryable failure', async () => {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') {
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'prose_delta', block: 0, text: '도중까지 온 글' })}\n\n`));
  await vi.waitFor(() => expect(text(root)).toContain('도중까지 온 글'));
  controller.error(new Error('connection reset'));
  await vi.waitFor(() => expect(text(root)).toContain('앱에 닿지 않습니다. 잠시 뒤에 다시 해 주세요.'), { timeout: 5_000 });
  expect($(root, '[data-feature="explanation-stream"]')).toBeNull();
  expect($(root, '[role="status"][aria-busy="true"]')).toBeNull();
  const alert = $(root, '[role="alert"]')!;
  expect(alert).not.toBeNull();
  expect([...alert.querySelectorAll('button')].map((b) => text(b))).toContain('다시 시도');
});

test('a repeated delivery of one gesture sends one paid request', async () => {
  const { root } = await ready(() => [200, view()]);
  const line = $(root, '[data-feature="watch-subtitles"]')!;
  rightDrag(line, 2, 6);
  rightDrag(line, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  await new Promise((r) => setTimeout(r, 200));
  expect(creates()).toHaveLength(1);
});

test('Escape leaves the player paused; a fresh selection may then resume only itself', async () => {
  const { root, video } = await ready(() => [200, view()]);
  const player = playback(video);
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  expect(player.play).not.toHaveBeenCalled();
  // The player was left paused; the next selection captures that state, so its
  // pause restored nothing on Return either.
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  expect(player.play).not.toHaveBeenCalled();
});

test('the keyboard action opens the same selection controls without a mouse gesture', async () => {
  let created: any = null;
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') {
      created = c.body;
      return [200, view({ conversation: { ...view().conversation, start_utf16: 0, end_utf16: 8, selected_text: '어텐션만 있으면' } })];
    }
    return [404, {}];
  });
  button(root, '설명').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-keyboard-selection"] button')).not.toBeNull());
  const first = $(root, '#vto-keyboard-cue button')!;
  first.focus();
  first.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight', shiftKey:true, bubbles:true}));
  flushSync();
  expect(document.activeElement).toBe(first.nextElementSibling);
  expect($$(root, '#vto-keyboard-cue [aria-pressed=true]')).toHaveLength(2);
  button(root, '선택한 부분 설명').click();
  await vi.waitFor(() => expect(created).not.toBeNull());
  expect(created).toEqual({ subtitle_version_digest: DIGEST, cue_seq: 0, start_utf16: 0, end_utf16: 8, submission_id: expect.stringMatching(/^reader-/) });
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'));
});

test.each([TOKENS[0], TOKENS[1]])('a chip previews $text and submits its exact UTF-16 range', async token => {
  const { root } = await ready(() => [200, view()]);
  button(root, '설명').click();
  await vi.waitFor(() => expect($(root, '#vto-keyboard-cue button')).toBeTruthy());
  expect(calls.filter(c => c.path === '/subtitles/tokenize')).toMatchObject([{ method: 'POST', body: { text: CUE.text_ko } }]);
  expect(creates()).toHaveLength(0);
  const chips = $$(root, '#vto-keyboard-cue button');
  expect(chips.map(text)).toEqual(['어텐션', '있으면', '됩니다']);
  expect(chips.every(chip => chip.getBoundingClientRect().height >= 44)).toBe(true);
  expect($(root, 'textarea[readonly]')).toBeNull();
  const preview = () => text($(root, '.vto-selection-preview')!);
  button(root, token.text).click();
  await vi.waitFor(() => expect(preview()).toContain(`“${token.text}”`));
  button(root, '선택한 부분 설명').click();
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  expect(creates()[0].body).toMatchObject({ start_utf16: token.start_utf16, end_utf16: token.end_utf16 });
});

test('a late token response cannot replace the reopened picker', async () => {
  let finish!: () => void;
  const { root, video } = await ready(c => {
    if (c.path === '/subtitles/tokenize') return new Promise(resolve => {
      finish = () => resolve([200, { tokens: [{ text: '다음', start_utf16: 0, end_utf16: 2 }] }]);
    });
    return [404, {}];
  }, 1280, 720, [CUE, NEXT]);
  video.currentTime = 18.5;
  video.dispatchEvent(new Event('timeupdate'));
  await vi.waitFor(() => expect($(root, '[data-feature="watch-subtitles"]')?.textContent).toBe(NEXT.text_ko));
  button(root, '설명').click();
  await vi.waitFor(() => expect(finish).toBeDefined());
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  video.currentTime = 12.5;
  video.dispatchEvent(new Event('timeupdate'));
  await vi.waitFor(() => expect($(root, '[data-feature="watch-subtitles"]')?.textContent).toBe(CUE.text_ko));
  button(root, '설명').click();
  await vi.waitFor(() => expect($(root, '.vto-cue-token')?.textContent).toBe('어텐션'));
  finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect($(root, '.vto-cue-token')?.textContent).toBe('어텐션');
  expect(creates()).toHaveLength(0);
});

test('reselecting the explanation tab preserves a pending answer, draft and player session', async () => {
  let finish!: () => void;
  const { root, video } = await ready(c => c.method === 'POST'
    ? new Promise(resolve => { finish = () => resolve([200, view()]); }) : [404, {}]);
  const { pause, play, setPlaying } = playback(video);
  const tab = button($(root, '[role="tablist"]')!, '설명');
  tab.click();
  await vi.waitFor(() => expect(button(root, '자막 전체 설명')).toBeTruthy());
  button(root, '자막 전체 설명').click();
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  tab.click();
  finish();
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  typeInto($(root, '#vto-follow-up'), 'More detail');
  tab.click();
  await vi.waitFor(() => {
    expect($(root, '[data-feature="explanation-answer"]')).toBeTruthy();
    expect(($(root, '#vto-follow-up') as HTMLTextAreaElement).value).toBe('More detail');
  });
  expect(pause).toHaveBeenCalledTimes(1);
  // The captured pause is still pinned to the selected cue; a manual play from
  // the player releases it and nothing else starts playback.
  expect(text($(root, '.cue-card.active')!)).toContain('선택된 자막');
  setPlaying(true);
  video.dispatchEvent(new Event('play'));
  expect(play).not.toHaveBeenCalled();
  expect(creates()).toHaveLength(1);
});

test.each(['history', 'another thread'])('a pending visual change belongs to the outgoing conversation when opening %s', async destination => {
  const first = view();
  const second = { ...first.conversation, id: 'b'.repeat(32), selected_text: 'Other' };
  let failSave!: () => void;
  const { root } = await ready(c => {
    if (c.method === 'POST') return [200, demonstration()];
    if (c.method === 'PUT') return new Promise(resolve => { failSave = () => resolve([500, {}]); });
    if (c.path === '/videos/vk/explanations') return [200, { conversations: [{ ...second, turns: 1, cost_krw: 1 }] }];
    if (c.path === '/explanations/' + second.id) return [200, view({ conversation: second })];
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(text(root)).toContain('현재 단계: 1'), { timeout: 10_000 });
  button(root, '다음').click();
  await vi.waitFor(() => expect(text(root)).toContain('현재 단계: 2'), { interval: 10 });
  button(root, '기록').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-history-entry"]')).toBeTruthy());
  if (destination === 'another thread') {
    $(root, '[data-feature="explanation-history-entry"]')!.click();
    await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-title"]')!)).toBe('Other'));
  }
  await new Promise(resolve => setTimeout(resolve, 550));
  const saves = calls.filter(c => c.method === 'PUT');
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({ path: '/explanations/' + first.conversation.id + '/visual-state', body: { state: { '0:v1': { step: 1 } } } });
  failSave();
  await new Promise(resolve => setTimeout(resolve, 0));
  // The reader keeps the conversation it showed: a stored history list is not shown in its place.
  expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull();
});

function demonstration() {
  const block = { kind: 'visual', id: 'v1', caption: '단계', fallback: '그림', program: PROCESS, initial_state: { step: 0 } };
  return view({ turns: [{ ...view().turns[0], blocks: { version: 1, blocks: [block] } }] });
}

test.each(['close', 'account change'])('a saved demonstration only writes to its original native account on %s', async transition => {
  await page.viewport(1280, 720);
  window.dispatchEvent(new Event('vto-account-changed'));
  let account = 7;
  const saves: unknown[] = [];
  const first = demonstration();
  const job = { stage: 'ready', video_key: 'vk', percent: 100, cost_krw: 4 };
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === 'get_google_account') return { generation: account };
    if (cmd === 'get_browser') return { url: FILE, job, account_generation: account };
    if (cmd === 'get_job') return job;
    if (cmd === 'get_subtitles') return { cues: [CUE], subtitle_version_digest: DIGEST, duration_ms: 60_000 };
    if (cmd === 'video_explanations') return { conversations: [{ ...first.conversation, turns: 1, cost_krw: 1 }] };
    if (cmd === 'get_explanation') return first;
    if (cmd === 'save_explanation_visual_state') { saves.push(args); return {}; }
    throw { status: 404 };
  } });
  const root = open('/');
  await vi.waitFor(() => expect($(root, '[role="tablist"]')).toBeTruthy());
  button($(root, '[role="tablist"]')!, '기록').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-history-entry"]')).toBeTruthy());
  $(root, '[data-feature="explanation-history-entry"]')!.click();
  await vi.waitFor(() => expect(text(root)).toContain('현재 단계: 1'), { timeout: 10_000 });
  button(root, '다음').click();
  await vi.waitFor(() => expect(text(root)).toContain('현재 단계: 2'), { interval: 10 });
  expect(saves).toHaveLength(0);
  if (transition === 'close') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  else {
    account++;
    window.dispatchEvent(new Event('vto-account-changed'));
  }
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  await new Promise(resolve => setTimeout(resolve, 550));
  expect(saves).toEqual(transition === 'close' ? [{
    account_generation: 7, conversation_id: first.conversation.id, state: { '0:v1': { step: 1 } },
  }] : []);
});

test('history reads a stored conversation and its visual state with no model call', async () => {
  const program = "function init(input){return {state:input,view:{tag:'div',text:'값 '+String(input&&input.n)}};} function update(state,event){return {state:state,view:{tag:'div',text:'값 '+String(state&&state.n)}};}";
  const saved = view({
    visual_state: { '0:v1': { n: 7 } },
    turns: [{ seq: 0, question: null, blocks: { version: 1, blocks: [{ kind: 'prose', text: '그래프를 봅니다.' }, { kind: 'visual', id: 'v1', caption: '단계', fallback: '그림을 그리지 못했습니다.', program, initial_state: { n: 1 } }] }, attempt_id: 'reader-1', created_at: '2026-12-04T00:00:00Z' }],
  });
  const { root } = await ready((c) => {
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') return [200, { video_key: 'vk', conversations: [{ id: '0123456789abcdef0123456789abcdef', subtitle_version_digest: DIGEST, cue_seq: 0, start_utf16: 2, end_utf16: 6, selected_text: SELECTED, created_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T00:00:00Z', turns: 1, cost_krw: 3.4 }] }];
    if (c.method === 'GET' && c.path === '/explanations/0123456789abcdef0123456789abcdef') return [200, saved];
    return [404, {}];
  });
  const before = calls.length;
  button(root, '기록').click();
  await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-history-entry"]')!)).toContain(SELECTED));
  // The row's chip shows the cue time and reveals the original quote on click.
  expect(text($(root, '[data-feature="explanation-history-original"]')!)).toBe('0:12 · 원문');
  expect($(root, '[data-feature="explanation-history-quote"]')).toBeNull();
  $(root, '[data-feature="explanation-history-original"]')!.click();
  flushSync();
  expect(text($(root, '[data-feature="explanation-history-quote"]')!)).toContain(SELECTED);
  $(root, '[data-feature="explanation-history-entry"]')!.click();
  await vi.waitFor(() => expect(text(root)).toContain('그래프를 봅니다.'));
  await vi.waitFor(() => expect(text(root)).toContain('값 7'), { timeout: 10_000 });
  expect(creates()).toHaveLength(0);
  const modelCalls = calls.slice(before).filter((c) => c.method === 'POST' && (c.path === '/videos/vk/explanations' || c.path.endsWith('/turns')));
  expect(modelCalls).toHaveLength(0);
});

test('a follow-up uses the stored conversation and keeps earlier answers when it fails', async () => {
  let fail = false;
  let turns = 0;
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [200, view()];
    if (c.method === 'POST' && c.path === '/explanations/0123456789abcdef0123456789abcdef/turns') {
      turns++;
      if (fail) return [503, { error: 'explanation_unavailable', message: '지금은 설명을 받을 수 없습니다.' }];
      return [200, view({ turns: [
        { seq: 0, question: null, blocks: { version: 1, blocks: [{ kind: 'prose', text: '선택한 표현은 어텐션의 동작을 가리킵니다.' }] }, attempt_id: 'reader-1', created_at: '2026-12-04T00:00:00Z' },
        { seq: 1, question: '왜 그런가요?', blocks: { version: 1, blocks: [{ kind: 'prose', text: '가중치 합이기 때문입니다.' }] }, attempt_id: 'reader-2', created_at: '2026-12-04T00:00:01Z' },
      ] })];
    }
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'));
  const input = $(root, '[data-feature="explanation-follow-up"]') as HTMLTextAreaElement;
  const send = $(root, '[data-feature="explanation-send"]') as HTMLButtonElement;
  typeInto(input, '왜 그런가요?');
  await vi.waitFor(() => expect(send.disabled).toBe(false));
  send.click();
  await vi.waitFor(() => expect(text(root)).toContain('가중치 합이기 때문입니다.'), { timeout: 5_000, interval: 20 });
  expect(turns).toBe(1);
  const sent = calls.filter((c) => c.path.endsWith('/turns')).at(-1)!;
  expect(sent.body).toEqual({ message: '왜 그런가요?', submission_id: expect.stringMatching(/^reader-/) });
  // A failed follow-up keeps both earlier answers and shows the failure.
  fail = true;
  typeInto(input, '더 설명해 주세요');
  await vi.waitFor(() => expect(send.disabled).toBe(false));
  send.click();
  await vi.waitFor(() => expect(text(root)).toContain('지금은 설명을 받을 수 없습니다.'), { timeout: 5_000, interval: 20 });
  expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.');
  expect(text(root)).toContain('가중치 합이기 때문입니다.');
});

test('a failed follow-up refreshes the stored charges and keeps the earlier answers', async () => {
  let stored = view();
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [200, view()];
    if (c.method === 'POST' && c.path === '/explanations/0123456789abcdef0123456789abcdef/turns') {
      // The provider charged the attempt before it failed; the store records it.
      stored = view({
        attempts: [
          view().attempts[0],
          { id: 'failed-turn', kind: 'followup', state: 'failed', error: 'provider', message: '지금은 설명을 받을 수 없습니다.', input_amount: 200, output_amount: 0, cost_krw: 1.2, model: 'gemini-3.8-flash', created_at: 'x', updated_at: 'x' },
        ],
        cost_krw: 4.6,
      });
      return [503, { error: 'explanation_unavailable', message: '지금은 설명을 받을 수 없습니다.' }];
    }
    if (c.method === 'GET' && c.path === '/explanations/0123456789abcdef0123456789abcdef' && stored.cost_krw === 4.6) return [200, stored];
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'));
  const input = $(root, '[data-feature="explanation-follow-up"]') as HTMLTextAreaElement;
  const send = $(root, '[data-feature="explanation-send"]') as HTMLButtonElement;
  typeInto(input, '왜 그런가요?');
  await vi.waitFor(() => expect(send.disabled).toBe(false));
  send.click();
  await vi.waitFor(() => expect(text(root)).toContain('지금은 설명을 받을 수 없습니다.'), { timeout: 5_000, interval: 20 });
  // The stored attempt's charge is shown; the successful answer is still there.
  await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-cost"]')!)).toBe('든 비용 4.6원'), { timeout: 5_000, interval: 20 });
  expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.');
});

test('each turn keeps its own visual state under the same block id', async () => {
  const block = { kind: 'visual', id: 'v1', caption: '단계', fallback: '그림을 그리지 못했습니다.', program: PROCESS, initial_state: { step: 0 } };
  const turn = (seq: number, question: string | null, prose: string) => ({
    seq, question, blocks: { version: 1, blocks: [{ kind: 'prose', text: prose }, block] }, attempt_id: `reader-${seq}`, created_at: '2026-12-04T00:00:00Z',
  });
  let saved: any = null;
  const twoTurns = view({
    turns: [turn(0, null, '첫 답변'), turn(1, '이어서?', '둘째 답변')],
    visual_state: { '0:v1': { step: 2 }, '1:v1': { step: 0 } },
  });
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [200, twoTurns];
    if (c.method === 'PUT' && c.path === '/explanations/0123456789abcdef0123456789abcdef/visual-state') {
      saved = c.body;
      return [200, { conversation_id: '0123456789abcdef0123456789abcdef', visual_state: c.body.state }];
    }
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect($$(root, '[data-feature="explanation-answer"]')).toHaveLength(2), { timeout: 10_000 });
  const answers = $$(root, '[data-feature="explanation-answer"]');
  // One visual runs at a time across the conversation; the newer answer holds
  // the slot first, restoring its own turn's state.
  await vi.waitFor(() => expect(text(answers[1])).toContain('현재 단계: 1'), { timeout: 10_000 });
  // Activating the older answer restores the older turn's state for the same id.
  [...answers[0].querySelectorAll('button')].find((b) => text(b) === '그림 보기')!.click();
  await vi.waitFor(() => expect(text(answers[0])).toContain('현재 단계: 3'), { timeout: 10_000 });
  [...answers[0].querySelectorAll('button')].find((b) => text(b) === '다음')!.click();
  await vi.waitFor(() => expect(text(answers[0])).toContain('현재 단계: 4'), { timeout: 10_000 });
  await vi.waitFor(() => expect(saved?.state).toEqual({ '0:v1': { step: 3 }, '1:v1': { step: 0 } }), { timeout: 10_000 });
});

test('the reader says when part of the charge is unknown', async () => {
  const unknown = view({ attempts: [{ id: 'reader-1', kind: 'initial', state: 'succeeded', error: null, message: null, input_amount: null, output_amount: null, cost_krw: null, model: 'gemini-3.8-flash', created_at: 'x', updated_at: 'x' }], cost_krw: 0 });
  const { root } = await ready(() => [200, unknown]);
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-cost"]')!)).toBe('든 비용 일부를 알 수 없음'));
});

test('a missing key opens the settings screen in the watch screen itself', async () => {
  const { root } = await ready((c) => {
    if (c.method === 'GET' && c.path === '/settings') return [200, { key_set: false, key_masked: null, translation_model: 'gemini-3.8-flash' }];
    return [428, { error: 'no_key', message: '개인키가 없어 설명을 시작하지 않았습니다.' }];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(text(root)).toContain('개인키가 없어 설명을 시작하지 않았습니다.'), { timeout: 5_000 });
  const settings = $(root, '[data-feature="explanation-settings"]')!;
  // The same host action: the watch screen's own router, not a page load.
  expect(settings.tagName).toBe('BUTTON');
  settings.click();
  await vi.waitFor(() => expect(text(root)).toContain('Gemini 개인키'), { timeout: 5_000 });
  expect($(root, '[data-feature="explanation-reader"]')).toBeNull();
});

test('an advertisement that ends before Return still invalidates the pending resume', async () => {
  const { root, video } = await ready(() => [200, view()], 1280, 720, [CUE, NEXT]);
  const player = playback(video);
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  // The ad's length appears, then the lecture's returns: a transition happened,
  // so the player that was playing before selection is no longer the captured one.
  Object.defineProperty(video, 'duration', { configurable: true, get: () => 30, set: () => {} });
  video.dispatchEvent(new Event('durationchange'));
  await vi.waitFor(() => expect($(root, '[data-feature="watch-subtitles"]')).toBeNull());
  video.currentTime = 18.5;
  Object.defineProperty(video, 'duration', { configurable: true, get: () => 60, set: () => {} });
  video.dispatchEvent(new Event('durationchange'));
  await vi.waitFor(() => expect($(root, '[data-feature="watch-subtitles"]')?.textContent).toBe(NEXT.text_ko));
  // The lecture's own cue is live again rather than the captured one pinned.
  await vi.waitFor(() => expect(text($(root, '.cue-card.active')!)).toContain('현재 자막'));
  expect(player.play).not.toHaveBeenCalled();
  expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.');
});

test('an account change closes the reader and leaves the player paused', async () => {
  const { root, video } = await ready(() => [200, view()]);
  const player = playback(video);
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  window.dispatchEvent(new Event('vto-account-changed'));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  expect(player.play).not.toHaveBeenCalled();
});

async function readyEmbed(preview: boolean, mobile = preview) {
  const YT = 'https://www.youtube.com/watch?v=kCc8FmEb1nY';
  const job = { job_id: 'j', video_key: 'vk', stage: 'ready', percent: 100, cost_krw: 0.4, failure_reason: null };
  const opening = { seq: 0, start_ms: 0, end_ms: 4_000, text_ko: '첫 자막' };
  const cues = preview ? [opening, { ...CUE, seq: 1 }] : [CUE, NEXT];
  await page.viewport(mobile ? 375 : 1280, mobile ? 812 : 720);
  // Keep the frame local so we can observe commands without loading YouTube.
  const attrs = vi.spyOn(HTMLIFrameElement.prototype, 'setAttribute').mockImplementation(function (this: HTMLIFrameElement, name, value) {
    Element.prototype.setAttribute.call(this, name, name === 'src' ? 'about:blank' : value);
  });
  onTestFinished(() => attrs.mockRestore());
  api((c) => {
    if (c.path === '/subtitles/tokenize' && c.body.text === CUE.text_ko) return [200, { tokens: TOKENS }];
    if (c.path === '/browser') return [200, { url: YT, job }];
    if (c.path === '/jobs') return [200, job];
    if (c.path === '/videos/vk/subtitles') return [200, { video_key: 'vk', duration_ms: 60_000, subtitle_version_digest: DIGEST, cues }];
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') return [200, { conversations: [] }];
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [200, view()];
    return [404, {}];
  });
  const root = open('/');
  await vi.waitFor(() => expect(button(root, '▶ 유튜브 영상 재생')).not.toBeNull());
  const stage = $(root, '.video-stage')!;
  const selected = () => $(root, '.vto-quote')?.textContent?.slice(1,-1);
  if (preview) {
    await vi.waitFor(() => expect($(stage, '[data-feature="watch-subtitles"]')).toBeTruthy());
    button(root, '설명').click();
    await vi.waitFor(() => expect(selected()).toBe(opening.text_ko));
  }
  button(root, '▶ 유튜브 영상 재생').click();
  await vi.waitFor(() => expect($(root, 'iframe')).not.toBeNull());
  const frame = root.querySelector('iframe')!.contentWindow!;
  const commands: string[] = [];
  const messages = vi.spyOn(frame, 'postMessage').mockImplementation(raw => {
    const msg = JSON.parse(raw);
    if (msg.event === 'command') commands.push(msg.func);
  });
  onTestFinished(() => messages.mockRestore());
  // A message left over from another frame cannot supply the lecture clock.
  window.dispatchEvent(new MessageEvent('message', {
    source: window,
    origin: 'https://www.youtube-nocookie.com',
    data: JSON.stringify({ event: 'infoDelivery', info: { currentTime: 12.5 } }),
  }));
  flushSync();
  expect($(root, '.cue-card:enabled')).toBeNull();
  // The embed's own player API reports its time, length and state through postMessage.
  const report = (playerState: number, currentTime = 12.5) => window.dispatchEvent(new MessageEvent('message', {
    source: frame,
    origin: 'https://www.youtube-nocookie.com',
    data: JSON.stringify({ event: 'infoDelivery', info: { duration: 60, currentTime, playerState, videoData: { title: 'Attention' } } }),
  }));
  report(1);
  await vi.waitFor(() => expect($(root, '[data-feature="watch-subtitles"]')?.textContent).toBe(CUE.text_ko), { timeout: 5_000, interval: 20 });
  expect($(root, '.cue-card:enabled.active')).toBeTruthy();
  return { root, stage, selected, report, commands };
}

test.each(['drag', 'preview then history', 'manual pause in history'])('YouTube selection captures the connected iframe after %s', async path => {
  const preview = path === 'preview then history';
  const { root, selected, report, commands } = await readyEmbed(preview);
  const manuallyPaused = path === 'manual pause in history';
  if (manuallyPaused) {
    button(root, '설명').click();
    await vi.waitFor(() => expect(selected()).toBe(CUE.text_ko));
    report(2);
  }
  if (preview || manuallyPaused) {
    button(root, '기록').click();
    await vi.waitFor(() => expect($(root, '[role="dialog"][aria-label="설명 기록"]')).toBeTruthy());
    if (manuallyPaused) {
      report(1);
      report(2);
    }
    button(root, '설명').click();
    // The selection step keeps the cue it captured through the tab switch.
    await vi.waitFor(() => expect(selected()).toBe(preview ? '첫 자막' : CUE.text_ko));
    expect(creates()).toHaveLength(0);
  } else {
    rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
    await vi.waitFor(() => expect(creates()).toHaveLength(1), { timeout: 5_000 });
    await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'), { timeout: 5_000, interval: 20 });
  }
  // The pause reached the connected embed; the desktop reader stays open beside it.
  // The preview has no player yet, so nothing is paused there.
  expect(commands).toEqual(preview ? [] : ['pauseVideo']);
  expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull();
});

test('Return resumes the captured embed player only after an uninterrupted pause', async () => {
  const { root, report, commands } = await readyEmbed(false, true);
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1), { timeout: 5_000 });
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'), { timeout: 5_000, interval: 20 });
  expect(commands).toEqual(['pauseVideo']);
  // On the phone sheet the full-width Return resumes the embed it paused.
  button(root, '영상으로 돌아가기').click();
  expect(commands).toEqual(['pauseVideo', 'playVideo']);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
});

test('a play restarted in the embed leaves Return unable to resume the old pause', async () => {
  const { root, report, commands } = await readyEmbed(false, true);
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1), { timeout: 5_000 });
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'), { timeout: 5_000, interval: 20 });
  // The embed reports the pause, then the person plays and pauses it again: a new capture would be needed.
  report(2);
  report(1);
  report(2);
  flushSync();
  button(root, '영상으로 돌아가기').click();
  expect(commands).toEqual(['pauseVideo']);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
});

test('a narrow portrait window uses an expandable reader drawer', async () => {
  const { root } = await ready(() => [200, view()], 384, 854);
  button(root, '설명').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).not.toBeNull());
  const handle = $(root, '[data-feature="explanation-reader"] button[aria-expanded]')!;
  expect(handle.getAttribute('aria-expanded')).toBe('true');
  handle.click();
  await vi.waitFor(() => expect(handle.getAttribute('aria-expanded')).toBe('false'));
  const box = $(root, '[data-feature="explanation-reader"]')!.getBoundingClientRect();
  expect(box.width).toBeLessThanOrEqual(384);
});

test.each([
  { mode: 'selection', width: 1280, height: 720 },
  { mode: 'conversation', width: 1920, height: 1080 },
])('확대 hides the video stage and centers the 설명 column at $width ($mode)', async ({ mode, width, height }) => {
  await page.viewport(width, height);
  const bounds: (number[] | null)[] = [];
  let created = 0;
  const job = { job_id: 'j', video_key: 'vk', stage: 'ready', percent: 100, cost_krw: 0.4, failure_reason: null };
  const account = 3;
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args: any) => {
    if (command === 'get_google_account') return { generation: account };
    if (command === 'get_browser') return { url: FILE, job, account_generation: account };
    if (command === 'get_job') return job;
    if (command === 'get_subtitles') return { video_key: 'vk', duration_ms: 60_000, subtitle_version_digest: DIGEST, cues: [CUE] };
    if (command === 'tokenize_subtitle') return { tokens: TOKENS };
    if (command === 'video_explanations') {
      if (args.explanation_action !== 'create') return { conversations: [] };
      created++;
      return view();
    }
    if (command === 'stage_bounds') { bounds.push(args.bounds); return {}; }
    if (command === 'companion_action') return {};
    throw { status: 404 };
  } });
  const root = open('/');
  const ownership = { stage: FILE, account, document: 1, session: 0 };
  const report = (extra = {}) => window.dispatchEvent(new CustomEvent('vto-study', { detail: {
    active: true, ownership, video_key: 'vk', subtitle_version_digest: DIGEST, player: 'one', navigation: 0,
    playing: false, position_ms: 12_500, duration_ms: 60_000, clock: 4, cue_seq: 0, ...extra,
  } }));
  await vi.waitFor(() => expect(bounds.at(-1)).toBeInstanceOf(Array), { timeout: 5_000 });
  report({ action: 'open_select' });
  await vi.waitFor(() => expect($(root, '#vto-keyboard-cue button')?.textContent).toBe('어텐션'));
  if (mode === 'conversation') {
    button(root, '자막 전체 설명').click();
    await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
    typeInto($(root, '#vto-follow-up'), 'More detail');
  } else {
    button(root, '있으면').click();
  }
  const reader = $(root, '[data-feature="explanation-reader"]')!;
  const stage = $(root, '.stage-pane')!;
  // The desktop rail drops the old collapse toggle and 닫기; 확대 takes their place.
  expect($(root, '.study-rail [aria-label="설명 접기"]')).toBeNull();
  expect(text(reader)).not.toContain('닫기');
  expect(text(root)).not.toContain('영상으로 돌아가기');
  const zoom = button(reader, '확대');
  expect(Math.min(zoom.getBoundingClientRect().width, zoom.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  zoom.click();
  flushSync();
  await vi.waitFor(() => expect(bounds.at(-1)).toBeNull());
  expect(stage.getClientRects()).toHaveLength(0);
  const rail = $(root, '.study-rail')!.getBoundingClientRect();
  const column = $(reader, '.vto-reader-body')!.getBoundingClientRect();
  expect(rail.width).toBeGreaterThan(width * 0.95);
  expect(column.width).toBeLessThanOrEqual(920);
  expect(column.width).toBeGreaterThan(680);
  expect(Math.abs((column.left + column.right) / 2 - (rail.left + rail.right) / 2)).toBeLessThan(4);
  // The reader keeps its step through the zoom.
  if (mode === 'conversation') expect(reader.querySelector<HTMLTextAreaElement>('#vto-follow-up')?.value).toBe('More detail');
  else expect(text($(reader, '.vto-selection-preview')!)).toContain('“있으면”');
  button(reader, '축소').click();
  flushSync();
  await vi.waitFor(() => expect(bounds.at(-1)).toBeInstanceOf(Array));
  expect(stage.getClientRects()).toHaveLength(1);
  expect(button(reader, '확대')).toBeTruthy();
  expect(created).toBe(mode === 'conversation' ? 1 : 0);
});

test('switching to 요약 or 기록 leaves the expanded reading view and restores the split', async () => {
  await page.viewport(1280, 720);
  const bounds: (number[] | null)[] = [];
  const job = { job_id: 'j', video_key: 'vk', stage: 'ready', percent: 100, cost_krw: 0.4, failure_reason: null };
  const account = 3;
  const saved = view({ conversation: { ...view().conversation, topic_title: '어텐션 가중합' } });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args: any) => {
    if (command === 'get_google_account') return { generation: account };
    if (command === 'get_browser') return { url: FILE, job, account_generation: account };
    if (command === 'get_job') return job;
    if (command === 'get_subtitles') return { video_key: 'vk', duration_ms: 60_000, subtitle_version_digest: DIGEST, cues: [CUE] };
    if (command === 'tokenize_subtitle') return { tokens: TOKENS };
    if (command === 'video_explanations') return args.explanation_action === 'create' ? saved : { conversations: [{ ...saved.conversation, turns: 1, cost_krw: 3.4 }] };
    if (command === 'get_explanation') return saved;
    if (command === 'stage_bounds') { bounds.push(args.bounds); return {}; }
    if (command === 'companion_action') return {};
    throw { status: 404 };
  } });
  const root = open('/');
  const ownership = { stage: FILE, account, document: 1, session: 0 };
  const report = (extra = {}) => window.dispatchEvent(new CustomEvent('vto-study', { detail: {
    active: true, ownership, video_key: 'vk', subtitle_version_digest: DIGEST, player: 'one', navigation: 0,
    playing: false, position_ms: 12_500, duration_ms: 60_000, clock: 4, cue_seq: 0, ...extra,
  } }));
  await vi.waitFor(() => expect(bounds.at(-1)).toBeInstanceOf(Array), { timeout: 5_000 });
  report({ action: 'open_select' });
  await vi.waitFor(() => expect($(root, '#vto-keyboard-cue button')?.textContent).toBe('어텐션'));
  button(root, '자막 전체 설명').click();
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  const tabs = $(root, '[role="tablist"]')!;
  button(root, '확대').click();
  flushSync();
  await vi.waitFor(() => expect(bounds.at(-1)).toBeNull());
  // 요약 shows the summary rail again and restores the split.
  button(tabs, '요약').click();
  flushSync();
  await vi.waitFor(() => expect(bounds.at(-1)).toBeInstanceOf(Array));
  expect($(root, '[data-feature="explanation-reader"]')).toBeNull();
  // 설명 shows the same conversation, unzoomed.
  button(tabs, '설명').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-title"]')?.textContent).toBe('어텐션 가중합'));
  expect(button(root, '확대')).toBeTruthy();
  // 기록 also restores the split, and 설명 brings the conversation back untouched.
  button(root, '확대').click();
  flushSync();
  await vi.waitFor(() => expect(bounds.at(-1)).toBeNull());
  button(tabs, '기록').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-history-entry"]')).toBeTruthy());
  await vi.waitFor(() => expect(bounds.at(-1)).toBeInstanceOf(Array));
  // 확대 belongs to 설명 alone: 기록 shows no zoom control.
  expect($$(root, 'button').some(b => text(b) === '확대' || text(b) === '축소')).toBe(false);
  button(tabs, '설명').click();
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'));
  expect(button(root, '확대')).toBeTruthy();
});

test('opening 기록 first and then 설명 opens the current cue picker, not an empty selection step', async () => {
  const { root } = await ready((c) => (c.method === 'GET' && c.path === '/videos/vk/explanations' ? [200, { conversations: [] }] : [404, {}]), 1280, 720, [CUE, NEXT]);
  const tabs = $(root, '[role="tablist"]')!;
  button(tabs, '기록').click();
  await vi.waitFor(() => expect(text(root)).toContain('이 영상에서 설명한 자막이 아직 없습니다'));
  button(tabs, '설명').click();
  // The picker shows the cue under the player, with usable word chips and explain actions.
  await vi.waitFor(() => expect($(root, '#vto-keyboard-cue button')?.textContent).toBe('어텐션'));
  button(root, '있으면').click();
  await vi.waitFor(() => expect(text($(root, '.vto-selection-preview')!)).toContain('“있으면”'));
  expect((button(root, '선택한 부분 설명') as HTMLButtonElement).disabled).toBe(false);
  expect(text(root)).toContain('자막 전체 설명');
  expect(creates()).toHaveLength(0);
});

test('switching from 기록 to 설명 with no cue under the player leaves the rail guide, not an empty picker', async () => {
  const { root, video } = await ready((c) => (c.method === 'GET' && c.path === '/videos/vk/explanations' ? [200, { conversations: [] }] : [404, {}]), 1280, 720, [CUE, NEXT]);
  // The player leaves every cue: there is nothing to select.
  video.currentTime = 40;
  video.dispatchEvent(new Event('timeupdate'));
  await vi.waitFor(() => expect($(root, '[data-feature="watch-subtitles"]')).toBeNull());
  const tabs = $(root, '[role="tablist"]')!;
  button(tabs, '기록').click();
  await vi.waitFor(() => expect(text(root)).toContain('이 영상에서 설명한 자막이 아직 없습니다'));
  button(tabs, '설명').click();
  flushSync();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  expect(button(tabs, '설명').getAttribute('aria-selected')).toBe('true');
  expect(text(root)).toContain('설명 탭을 누르거나 자막을 끌어 모르는 표현을 선택하면');
  expect(creates()).toHaveLength(0);
});

test('+ 새 대화 while 확대 leaves the expanded view and opens the picker for the current cue', async () => {
  const { root } = await ready((c) => (c.method === 'POST' ? [200, view()] : [200, { conversations: [] }]), 1280, 720, [CUE, NEXT]);
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  button(root, '확대').click();
  flushSync();
  expect(button(root, '축소')).toBeTruthy();
  button(root, '+ 새 대화').click();
  // The picker opens for the cue under the player and the split view is back.
  await vi.waitFor(() => expect($(root, '#vto-keyboard-cue button')?.textContent).toBe('어텐션'));
  await vi.waitFor(() => expect($(root, '.stage-pane')!.getClientRects().length).toBe(1));
  expect(button(root, '확대')).toBeTruthy();
  expect(text($(root, '.vto-selection-preview')!)).toContain('낱말을 선택하거나');
  expect(creates()).toHaveLength(1);
});

test('삭제 asks inline, calls DELETE for the conversation and clears it from 설명 and 기록', async () => {
  const saved = view();
  let deleted: string | null = null;
  let conversations = [{ ...saved.conversation, turns: 1, cost_krw: 3.4 }];
  const { root } = await ready((c) => {
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') return [200, { conversations }];
    if (c.method === 'DELETE' && c.path === '/explanations/' + saved.conversation.id) {
      deleted = saved.conversation.id;
      conversations = [];
      return [200, { conversation_id: saved.conversation.id, deleted: true }];
    }
    if (c.method === 'GET' && c.path === '/explanations/' + saved.conversation.id) return [200, saved];
    return [404, {}];
  });
  const tabs = $(root, '[role="tablist"]')!;
  button(tabs, '기록').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-history-entry"]')).toBeTruthy());
  $(root, '[data-feature="explanation-history-entry"]')!.click();
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  // First click only asks; nothing is deleted yet.
  button(root, '삭제').click();
  flushSync();
  expect(deleted).toBeNull();
  expect(text($(root, '.vto-confirm-text')!)).toBe('이 설명을 지울까요?');
  // 취소 keeps the conversation and does not call the backend.
  button(root, '취소').click();
  flushSync();
  expect($(root, '[data-feature="explanation-delete-confirm"]')).toBeNull();
  expect($(root, '#vto-follow-up')).toBeTruthy();
  expect(deleted).toBeNull();
  // Confirming sends DELETE once, closes the reader and reloads 기록 without the entry.
  button(root, '삭제').click();
  flushSync();
  $(root, '[data-feature="explanation-delete-confirm"]')!.click();
  await vi.waitFor(() => expect(deleted).toBe(saved.conversation.id));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  expect(calls.filter(c => c.method === 'DELETE')).toHaveLength(1);
  button(tabs, '기록').click();
  await vi.waitFor(() => expect(text(root)).toContain('이 영상에서 설명한 자막이 아직 없습니다'));
});

test('a failed delete keeps the conversation readable with its message and a retry', async () => {
  const saved = view();
  let attempts = 0;
  const { root } = await ready((c) => {
    if (c.method === 'GET' && c.path === '/explanations/' + saved.conversation.id) return [200, saved];
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') return [200, { conversations: [{ ...saved.conversation, turns: 1, cost_krw: 3.4 }] }];
    if (c.method === 'DELETE' && c.path === '/explanations/' + saved.conversation.id) {
      attempts++;
      return attempts === 1
        ? [500, { error: 'internal', message: '설명을 삭제하지 못했습니다. 잠시 뒤에 다시 시도해 주세요.' }]
        : [200, { conversation_id: saved.conversation.id, deleted: true }];
    }
    return [404, {}];
  });
  const tabs = $(root, '[role="tablist"]')!;
  button(tabs, '기록').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-history-entry"]')).toBeTruthy());
  $(root, '[data-feature="explanation-history-entry"]')!.click();
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  button(root, '삭제').click();
  flushSync();
  $(root, '[data-feature="explanation-delete-confirm"]')!.click();
  // The failure shows beside the answer, which stays on screen with its follow-up form.
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-delete-error"]')).not.toBeNull());
  expect(text($(root, '[data-feature="explanation-delete-error"]')!)).toContain('설명을 삭제하지 못했습니다');
  expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.');
  expect($(root, '#vto-follow-up')).not.toBeNull();
  expect(attempts).toBe(1);
  // 다시 시도 repeats the delete; the success then clears the reader.
  button($(root, '[data-feature="explanation-delete-error"]')!, '다시 시도').click();
  await vi.waitFor(() => expect(attempts).toBe(2));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
});

test('a failed delete banner stays with its conversation and does not follow another one', async () => {
  const first = view();
  const second = view({
    conversation: { ...first.conversation, id: 'b'.repeat(32), selected_text: '다른 선택' },
    turns: [{ ...first.turns[0], blocks: { version: 1, blocks: [{ kind: 'prose', text: '다른 대화의 답변입니다.' }] } }],
  });
  const deletes: string[] = [];
  const { root } = await ready((c) => {
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') {
      return [200, { conversations: [
        { ...first.conversation, turns: 1, cost_krw: 3.4 },
        { ...second.conversation, turns: 1, cost_krw: 1.2 },
      ] }];
    }
    if (c.method === 'GET' && c.path === '/explanations/' + first.conversation.id) return [200, first];
    if (c.method === 'GET' && c.path === '/explanations/' + second.conversation.id) return [200, second];
    if (c.method === 'DELETE') {
      deletes.push(c.path);
      return [500, { error: 'internal', message: '설명을 삭제하지 못했습니다.' }];
    }
    return [404, {}];
  });
  const tabs = $(root, '[role="tablist"]')!;
  button(tabs, '기록').click();
  await vi.waitFor(() => expect($$(root, '[data-feature="explanation-history-entry"]')).toHaveLength(2));
  $$(root, '[data-feature="explanation-history-entry"]')[0].click();
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  // The delete of the first conversation fails; its banner stays with it.
  button(root, '삭제').click();
  flushSync();
  $(root, '[data-feature="explanation-delete-confirm"]')!.click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-delete-error"]')).not.toBeNull());
  expect(deletes).toEqual(['/explanations/' + first.conversation.id]);
  // Opening another conversation from 기록 leaves that banner and its retry behind.
  button(tabs, '기록').click();
  await vi.waitFor(() => expect($$(root, '[data-feature="explanation-history-entry"]')).toHaveLength(2));
  $$(root, '[data-feature="explanation-history-entry"]')[1].click();
  await vi.waitFor(() => expect(text(root)).toContain('다른 대화의 답변입니다.'));
  expect($(root, '[data-feature="explanation-delete-error"]')).toBeNull();
  expect($$(root, 'button').some(b => text(b) === '다시 시도')).toBe(false);
  expect(deletes).toEqual(['/explanations/' + first.conversation.id]);
});

test('a follow-up withdraws the delete question, and delete waits while an answer is out', async () => {
  const saved = view();
  let deleted = 0;
  let release!: () => void;
  const answered = view({
    turns: [...saved.turns, { ...saved.turns[0], seq: 1, question: '더 설명해 주세요.', attempt_id: 'reader-2' }],
  });
  const { root } = await ready((c) => {
    if (c.method === 'GET' && c.path === '/explanations/' + saved.conversation.id) return [200, saved];
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') return [200, { conversations: [{ ...saved.conversation, turns: 1, cost_krw: 3.4 }] }];
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [200, saved];
    if (c.method === 'POST' && c.path === '/explanations/' + saved.conversation.id + '/turns') {
      return new Promise((resolve) => { release = () => resolve([200, answered]); });
    }
    if (c.method === 'DELETE' && c.path === '/explanations/' + saved.conversation.id) {
      deleted++;
      return [200, { conversation_id: saved.conversation.id, deleted: true }];
    }
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  button(root, '삭제').click();
  flushSync();
  expect($(root, '[data-feature="explanation-delete-confirm"]')).not.toBeNull();
  // Sending a follow-up withdraws the pending delete question.
  typeInto($(root, '#vto-follow-up'), '더 설명해 주세요.');
  flushSync();
  button(root, '보내기').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-delete-confirm"]')).toBeNull());
  // The delete control is disabled while the answer is out, so nothing is removed mid-turn.
  expect((button(root, '삭제') as HTMLButtonElement).disabled).toBe(true);
  button(root, '삭제').click();
  flushSync();
  expect($(root, '[data-feature="explanation-delete-confirm"]')).toBeNull();
  expect(deleted).toBe(0);
  release();
  await vi.waitFor(() => expect(text(root)).toContain('더 설명해 주세요.'));
  expect(deleted).toBe(0);
});

test('a confirmed delete drops a visual state save that was still queued', async () => {
  const block = { kind: 'visual', id: 'v1', caption: '단계', fallback: '그림을 그리지 못했습니다.', program: PROCESS, initial_state: { step: 0 } };
  const saved = view({
    turns: [{ seq: 0, question: null, blocks: { version: 1, blocks: [{ kind: 'prose', text: '답변입니다.' }, block] }, attempt_id: 'reader-1', created_at: '2026-12-04T00:00:00Z' }],
  });
  const puts: string[] = [];
  const { root } = await ready((c) => {
    if (c.method === 'GET' && c.path === '/explanations/' + saved.conversation.id) return [200, saved];
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') return [200, { conversations: [{ ...saved.conversation, turns: 1, cost_krw: 3.4 }] }];
    if (c.method === 'PUT' && c.path === '/explanations/' + saved.conversation.id + '/visual-state') {
      puts.push(c.path);
      return [200, { conversation_id: saved.conversation.id, visual_state: c.body.state }];
    }
    if (c.method === 'DELETE' && c.path === '/explanations/' + saved.conversation.id) return [200, { conversation_id: saved.conversation.id, deleted: true }];
    return [404, {}];
  });
  const tabs = $(root, '[role="tablist"]')!;
  button(tabs, '기록').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-history-entry"]')).toBeTruthy());
  $(root, '[data-feature="explanation-history-entry"]')!.click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-answer"]')).not.toBeNull());
  const answer = () => $(root, '[data-feature="explanation-answer"]')!;
  const visualButton = (label: string) => [...answer().querySelectorAll('button')].find(b => text(b) === label);
  await vi.waitFor(() => expect(visualButton('그림 보기') ?? visualButton('다음')).toBeTruthy(), { timeout: 10_000 });
  visualButton('그림 보기')?.click();
  await vi.waitFor(() => expect(visualButton('다음')).toBeTruthy(), { timeout: 10_000 });
  visualButton('다음')!.click();
  // Confirm the delete inside the 500 ms save debounce window.
  button(root, '삭제').click();
  flushSync();
  $(root, '[data-feature="explanation-delete-confirm"]')!.click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(puts).toEqual([]);
});

test('the companion is told the reader blocks only while a gesture, a stream or 확대 does', async () => {
  await page.viewport(1280, 720);
  const modes: boolean[] = [];
  let finish: (() => void) | undefined;
  const job = { job_id: 'j', video_key: 'vk', stage: 'ready', percent: 100, cost_krw: 0.4, failure_reason: null };
  const account = 3;
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args: any) => {
    if (command === 'get_google_account') return { generation: account };
    if (command === 'get_browser') return { url: FILE, job, account_generation: account };
    if (command === 'get_job') return job;
    if (command === 'get_subtitles') return { video_key: 'vk', duration_ms: 60_000, subtitle_version_digest: DIGEST, cues: [CUE] };
    if (command === 'tokenize_subtitle') return { tokens: TOKENS };
    if (command === 'video_explanations') {
      if (args.explanation_action !== 'create') return { conversations: [] };
      return new Promise((resolve) => { finish = () => resolve(view()); });
    }
    if (command === 'stage_bounds') { bounds.push(args.bounds); return {}; }
    if (command === 'companion_action') {
      if (args.action?.action === 'mode') modes.push(!!args.action.reader_open);
      return {};
    }
    throw { status: 404 };
  } });
  const bounds: (number[] | null)[] = [];
  const root = open('/');
  const ownership = { stage: FILE, account, document: 1, session: 0 };
  const report = (extra = {}) => window.dispatchEvent(new CustomEvent('vto-study', { detail: {
    active: true, ownership, video_key: 'vk', subtitle_version_digest: DIGEST, player: 'one', navigation: 0,
    playing: true, position_ms: 12_500, duration_ms: 60_000, clock: 4, cue_seq: 0, ...extra,
  } }));
  // Bounds published means the stage and its Overlay are mounted and listening for reports.
  await vi.waitFor(() => expect(bounds.length).toBeGreaterThan(0), { timeout: 5_000 });
  report({ playing: false });
  await vi.waitFor(() => expect(modes.length).toBeGreaterThan(0), { timeout: 3_000 });
  report({ action: 'open_select', playing: false });
  await vi.waitFor(() => expect($(root, '#vto-keyboard-cue button')?.textContent).toBe('어텐션'));
  // An idle reader in the rail does not block the companion's band.
  await vi.waitFor(() => expect(modes.at(-1)).toBe(false));
  button(root, '자막 전체 설명').click();
  // While the paid answer streams the companion cannot start a new selection.
  await vi.waitFor(() => expect(modes.at(-1)).toBe(true), { timeout: 5_000 });
  finish!();
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  // The finished conversation leaves the band usable again.
  await vi.waitFor(() => expect(modes.at(-1)).toBe(false));
  expect(modes).toContain(true);
});

test('switching tabs mid-stream keeps the streamed answer, its title and the reader state', async () => {
  const answer = sseAnswer();
  let listReads = 0;
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return answer.response;
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') { listReads++; return [200, { conversations: [] }]; }
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  answer.send({ type: 'title', title: '어텐션의 가중합' });
  answer.send({ type: 'prose_delta', block: 0, text: '먼저 선택한 표현을 풀어 봅니다.' });
  await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-title"]')!)).toBe('어텐션의 가중합'));
  const tabs = $(root, '[role="tablist"]')!;
  // 요약 hides the reader without dropping the answer in flight.
  button(tabs, '요약').click();
  flushSync();
  expect($(root, '[data-feature="explanation-reader"]')).toBeNull();
  answer.send({ type: 'prose_delta', block: 0, text: ' 이어지는 문장입니다.' });
  // 기록 loads its list and keeps the stream too.
  button(tabs, '기록').click();
  await vi.waitFor(() => expect(listReads).toBe(1));
  await vi.waitFor(() => expect($(root, '[role="dialog"][aria-label="설명 기록"]')).toBeTruthy());
  // 설명 shows everything streamed so far, under the streamed title.
  button(tabs, '설명').click();
  await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-stream"]')!)).toContain('먼저 선택한 표현을 풀어 봅니다. 이어지는 문장입니다.'));
  expect(text($(root, '[data-feature="explanation-title"]')!)).toBe('어텐션의 가중합');
  expect(creates()).toHaveLength(1);
  answer.send({ type: 'result', status: 200, body: view({ conversation: { ...view().conversation, topic_title: '어텐션의 가중합' } }) });
  answer.close();
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'));
  expect($(root, '[data-feature="explanation-stream"]')).toBeNull();
  expect(text($(root, '[data-feature="explanation-title"]')!)).toBe('어텐션의 가중합');
  expect(text($(root, '[data-feature="explanation-original"]')!)).toBe('0:12 · 원문');
  expect(creates()).toHaveLength(1);
});

test('Escape on 요약 leaves the preserved or streaming explanation alone', async () => {
  const answer = sseAnswer();
  const { root } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return answer.response;
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') return [200, { conversations: [] }];
    return [404, {}];
  });
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  answer.send({ type: 'prose_delta', block: 0, text: '요약 탭에서도 살아 있어야 합니다.' });
  await vi.waitFor(() => expect(text(root)).toContain('요약 탭에서도 살아 있어야 합니다.'));
  const tabs = $(root, '[role="tablist"]')!;
  button(tabs, '요약').click();
  flushSync();
  expect($(root, '[data-feature="explanation-reader"]')).toBeNull();
  // Escape there belongs to the video, not to the reader hidden behind the tab.
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  flushSync();
  answer.send({ type: 'prose_delta', block: 0, text: ' 이어서 도착한 문장입니다.' });
  button(tabs, '설명').click();
  await vi.waitFor(() => expect(text($(root, '[data-feature="explanation-stream"]')!)).toContain('요약 탭에서도 살아 있어야 합니다. 이어서 도착한 문장입니다.'));
  answer.send({ type: 'result', status: 200, body: view() });
  answer.close();
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'));
  // On 설명 itself Escape still closes the reader.
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-reader"]')).toBeNull());
});

test.each(['history', 'saved conversation'])('a desktop drag starts a new conversation while the previous one stays in 기록 (%s)', async mode => {
  const saved = view();
  const fresh = view({
    conversation: { ...saved.conversation, id: 'b'.repeat(32), selected_text: '다음 선택' },
    turns: [{ ...saved.turns[0], blocks: { version: 1, blocks: [{ kind: 'prose', text: '새 설명입니다.' }] } }],
  });
  const { root, video } = await ready(c => {
    if (c.method === 'GET' && c.path === '/videos/vk/explanations') return [200, { conversations: [{ ...saved.conversation, turns: 1, cost_krw: saved.cost_krw }] }];
    if (c.method === 'GET' && c.path === '/explanations/' + saved.conversation.id) return [200, saved];
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return [200, fresh];
    return [404, {}];
  }, 1920, 1080, [CUE, NEXT]);
  const { pause, play } = playback(video);
  const tools = $(root, '[role="tablist"]')!;
  button(tools, '기록').click();
  await vi.waitFor(() => expect($(root, '.vto-history-item')).toBeTruthy());
  if (mode === 'saved conversation') {
    $(root, '.vto-history-item')!.click();
    await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  }
  // The band stays usable while the finished conversation is on screen.
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  expect(pause).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-title"]')?.textContent).toBe('다음 선택'));
  expect(text(root)).toContain('새 설명입니다.');
  // The earlier conversation is still the video's history entry.
  button(tools, '기록').click();
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-history-entry"]')!.textContent).toContain(SELECTED));
  button(tools, '설명').click();
  await vi.waitFor(() => expect(text(root)).toContain('새 설명입니다.'));
  expect(play).not.toHaveBeenCalled();
});

test('an answer in flight or an expanded reading view refuses a new drag', async () => {
  const answer = sseAnswer();
  const { root, video } = await ready((c) => {
    if (c.method === 'POST' && c.path === '/videos/vk/explanations') return answer.response;
    return [200, { conversations: [] }];
  }, 1920, 1080, [CUE, NEXT]);
  const { pause } = playback(video);
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  await vi.waitFor(() => expect(creates()).toHaveLength(1));
  answer.send({ type: 'prose_delta', block: 0, text: '답을 만드는 중입니다.' });
  await vi.waitFor(() => expect($(root, '[data-feature="explanation-stream"]')).not.toBeNull());
  // While the paid answer streams a new gesture neither pauses nor submits.
  const line = $(root, '[data-feature="watch-subtitles"]')!;
  const at = pointAt(line, 2, 'start');
  window.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: at.x, clientY: at.y, pointerId: 21, bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { button: 2, clientX: at.x, clientY: at.y, pointerId: 21, bubbles: true }));
  flushSync();
  expect(pause).toHaveBeenCalledTimes(1);
  expect(creates()).toHaveLength(1);
  answer.send({ type: 'result', status: 200, body: view() });
  answer.close();
  await vi.waitFor(() => expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.'));
  // A gesture already in flight takes one release: a second press is refused.
  const second = pointAt(line, 2, 'start');
  const third = pointAt(line, 5, 'end');
  window.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: second.x, clientY: second.y, pointerId: 22, bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: third.x, clientY: third.y, pointerId: 22, bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointermove', { button: 2, buttons: 2, clientX: third.x, clientY: third.y, pointerId: 22, bubbles: true }));
  window.dispatchEvent(new PointerEvent('pointerup', { button: 2, clientX: third.x, clientY: third.y, pointerId: 22, bubbles: true }));
  await vi.waitFor(() => expect(creates()).toHaveLength(2));
  expect(pause).toHaveBeenCalledTimes(2);
});

test('a phone reader blocks a drag while its drawer is open', async () => {
  const { root, video } = await ready(() => [200, view()], 384, 854, [CUE, NEXT]);
  const { pause } = playback(video);
  button(root, '설명').click();
  await vi.waitFor(() => expect($(root, '#vto-keyboard-cue')).toBeTruthy());
  rightDrag($(root, '[data-feature="watch-subtitles"]')!, 2, 6);
  flushSync();
  // The drawer covers the stage on a phone: the gesture neither pauses nor submits.
  expect(pause).toHaveBeenCalledTimes(1);
  expect(creates()).toHaveLength(0);
});

test.each(['rail', 'drag', 'embed'])('resuming playback releases the band and script but keeps the reader selection via %s', async source => {
  const fixture = source === 'embed' ? await readyEmbed(false) : await ready(() => [200, view()], 1920, 1080, [CUE, NEXT]);
  const { root } = fixture;
  const player = 'video' in fixture ? playback(fixture.video) : null;
  const band = () => $(root, '[data-feature="watch-subtitles"]');
  if (source === 'drag') {
    rightDrag(band()!, 2, 6);
    await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  } else {
    button($(root, '[role="tablist"]')!, '설명').click();
    await vi.waitFor(() => expect($(root, '#vto-keyboard-cue button')).toBeTruthy());
    button(root, '있으면').click();
  }
  if ('report' in fixture) fixture.report(2);
  expect(text($(root, '.cue-card.active')!)).toContain('선택된 자막');

  if ('video' in fixture) {
    player!.setPlaying(true);
    fixture.video.dispatchEvent(new Event('play'));
    fixture.video.currentTime = 18.5;
    fixture.video.dispatchEvent(new Event('timeupdate'));
  } else fixture.report(1, 18.5);
  await vi.waitFor(() => expect(band()?.textContent).toBe(NEXT.text_ko));
  expect(text($(root, '.cue-card.active')!)).toContain('현재 자막');
  expect(text($(root, '.cue-card-text')!)).toBe(NEXT.text_ko);

  if ('video' in fixture) {
    fixture.video.currentTime = 24;
    fixture.video.dispatchEvent(new Event('timeupdate'));
  } else fixture.report(1, 24);
  await vi.waitFor(() => expect(band()).toBeNull());
  expect($(root, '.cue-card.active')).toBeNull();
  expect(text($(root, '.cue-card-text')!)).toBe(NEXT.text_ko);
  // The reader keeps the selection it holds after playback resumed.
  if (source === 'drag') {
    expect(text($(root, '[data-feature="explanation-title"]')!)).toBe(SELECTED);
    expect(text(root)).toContain('선택한 표현은 어텐션의 동작을 가리킵니다.');
  } else {
    expect($(root, '.vto-quote')?.textContent?.slice(1,-1)).toBe(CUE.text_ko);
    expect(text($(root, '.vto-selection-preview')!)).toContain('“있으면”');
  }
  expect(creates()).toHaveLength(source === 'drag' ? 1 : 0);
});

test('after a script seek, 새 대화 opens the picker on the new cue and its request agrees', async () => {
  const { root, video } = await ready(c => c.method === 'POST' ? [200, view()] : [200, { conversations: [] }], 1920, 1080, [CUE, NEXT]);
  const { pause } = playback(video);
  const band = () => $(root, '[data-feature="watch-subtitles"]')!;
  rightDrag(band(), 2, 6);
  await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  $$(root, 'button.cue-card').find(card => text(card).includes(NEXT.text_ko))!.click();
  expect(video.currentTime).toBe(18);
  // + 새 대화 starts the selection step at the cue under the player now.
  button(root, '+ 새 대화').click();
  await vi.waitFor(() => expect($(root, '.vto-quote')?.textContent?.slice(1,-1)).toBe(NEXT.text_ko));
  // A later clock update must not move the band or script out from under the selector.
  video.currentTime = 12.5;
  video.dispatchEvent(new Event('timeupdate'));
  flushSync();
  expect(text(band())).toBe(NEXT.text_ko);
  expect(text($(root, '.cue-card.active .cue-card-text')!)).toBe(NEXT.text_ko);
  button(root, '자막 전체 설명').click();
  await vi.waitFor(() => expect(creates()).toHaveLength(2));
  expect(creates()[1].body).toMatchObject({ cue_seq: NEXT.seq, start_utf16: 0, end_utf16: NEXT.text_ko.length, subtitle_version_digest: DIGEST });
  expect(pause).toHaveBeenCalledTimes(1);
});

test.each([
  { playing: true, answered: false, change: 'none' },
  { playing: true, answered: true, change: 'none' },
  { playing: false, answered: false, change: 'none' },
  { playing: true, answered: false, change: 'play' },
  { playing: false, answered: true, change: 'play' },
  { playing: true, answered: true, change: 'play then pause' },
])('Return after history resumes only an uninterrupted pause (playing=$playing, answered=$answered, $change)', async ({ playing, answered, change }) => {
  const { root, video } = await ready(c => c.method === 'POST' ? [200, view()] : [200, { conversations: [] }], 384, 854);
  const { pause, play, setPlaying } = playback(video);
  setPlaying(playing);
  const tools = $(root, '[role="tablist"]')!;
  button(tools, '설명').click();
  await vi.waitFor(() => expect($(root, '#vto-keyboard-cue')).toBeTruthy());
  if (answered) {
    button(root, '자막 전체 설명').click();
    await vi.waitFor(() => expect($(root, '#vto-follow-up')).toBeTruthy());
  }
  button(tools, '기록').click();
  await vi.waitFor(() => expect($(root, '[role="dialog"][aria-label="설명 기록"]')).toBeTruthy());
  if (change !== 'none') {
    // Playback restarted from the player controls: a new capture would be needed.
    setPlaying(true);
    video.dispatchEvent(new Event('play'));
  }
  if (change === 'play then pause') {
    setPlaying(false);
    video.dispatchEvent(new Event('pause'));
    flushSync();
  }
  button(tools, '설명').click();
  // The reader keeps what it showed: the picker or the conversation.
  await vi.waitFor(() => expect(answered ? $(root, '#vto-follow-up') : $(root, '.vto-selection-preview')).toBeTruthy());
  // A play restarted from the player is left alone; nothing pauses it again.
  expect(video.paused).toBe(change !== 'play');
  expect(play).not.toHaveBeenCalled();
  button(root, '영상으로 돌아가기').click();
  const shouldResume = change === 'none' && playing;
  expect(play).toHaveBeenCalledTimes(shouldResume ? 1 : 0);
  expect(pause).toHaveBeenCalledTimes(1);
});
