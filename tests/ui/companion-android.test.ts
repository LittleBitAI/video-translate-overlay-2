// The Android companion: the shared reader in the native app-owned WebView.
// The page speaks to Rust only through `window.vtoBridge`; a double-tap report
// opens the enlarged frozen cue, one term tap spends once, and phrase mode
// separates picking a range from submitting it.
import { expect, onTestFinished, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import '../../src/ui/app.css';

const DIGEST = 'a'.repeat(64);
const CUE = { seq: 0, start_ms: 0, end_ms: 4_000, text_ko: '어텐션만 있으면 됩니다.' };

function view(start: number, end: number, text: string) {
  return {
    conversation: {
      id: '0123456789abcdef0123456789abcdef', video_key: 'vk', subtitle_version_digest: DIGEST,
      cue_seq: 0, start_utf16: start, end_utf16: end, selected_text: text, title: 'Attention',
      source_sentence: 'Attention is all you need.', before: [], after: [], terms: [],
      created_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T00:00:00Z',
    },
    turns: [{ seq: 0, question: null, blocks: { version: 1, blocks: [{ kind: 'prose', text: '설명입니다.' }] }, attempt_id: 'reader-1', created_at: '2026-12-04T00:00:00Z' }],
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
    viewport: { left: 0, top: 0, width: 960, height: 540 }, dpr: 2, font_px: 48,
    ...overrides,
  };
}

type Sent = { id: number; cmd: string; args: any };

/** The Kotlin WebMessageListener stand-in: opaque strings in, opaque strings out. */
function installFakeBridge(handler: (sent: Sent) => { ok: true; body: unknown } | { ok: false; error: unknown } | 'hang') {
  const sent: Sent[] = [];
  const fake = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    postMessage(raw: string) {
      const m = JSON.parse(raw) as Sent;
      sent.push(m);
      const answer = handler(m);
      if (answer === 'hang') return;
      queueMicrotask(() => fake.onmessage?.({ data: JSON.stringify({ id: m.id, ...answer }) } as MessageEvent));
    },
  };
  (globalThis as any).vtoBridge = fake;
  return { fake, sent };
}

const creates = (sent: Sent[]) => sent.filter((s) => s.cmd === 'video_explanations' && s.args?.explanation_action === 'create');
const modes = (sent: Sent[]) => sent.filter((s) => s.cmd === 'companion_action' && s.args?.action?.action === 'mode');

test('a double-tap report opens the enlarged frozen cue and one term tap explains exactly it', async () => {
  const { sent } = installFakeBridge((m) => {
    if (m.cmd === 'get_google_account') return { ok: true, body: { state: 'signed_in', generation: 3 } };
    if (m.cmd === 'companion_action') return { ok: true, body: {} };
    if (m.cmd === 'get_subtitles') return { ok: true, body: { video_key: 'vk', subtitle_version_digest: DIGEST, cues: [CUE] } };
    if (m.cmd === 'video_explanations') {
      const b = m.args;
      return { ok: true, body: view(b.start_utf16, b.end_utf16, CUE.text_ko.slice(b.start_utf16, b.end_utf16)) };
    }
    return { ok: true, body: {} };
  });
  const { default: Companion } = await import('../../src/companion/Companion.svelte');
  const { installBridge } = await import('../../src/companion/transport');
  installBridge();
  const target = document.createElement('div');
  document.body.append(target);
  const app = mount(Companion, { target });
  flushSync();
  onTestFinished(() => {
    unmount(app);
    target.remove();
    delete (globalThis as any).vtoBridge;
    delete (globalThis as any).__TAURI_INTERNALS__;
    delete (globalThis as any).vtoReport;
  });
  await vi.waitFor(() => expect(typeof (globalThis as any).vtoReport).toBe('function'));
  // The page reports the keyboard-or-touch opener; the app replays the cue.
  (globalThis as any).vtoReport(report({ action: 'open_select' }));
  flushSync();
  const reader = () => target.querySelector('[data-feature="explanation-reader"]');
  await vi.waitFor(() => expect(reader()).not.toBeNull());
  // No band: the page keeps its own subtitle until the companion covers it.
  expect(target.querySelector('[data-feature="companion-subtitle"]')).toBeNull();
  // The frozen cue is enlarged and each term is its own target.
  const terms = [...target.querySelectorAll<HTMLButtonElement>('[data-feature="explanation-term"]')];
  expect(terms.map((t) => t.textContent)).toEqual(['어텐션만', '있으면', '됩니다.']);
  expect(terms.every((t) => t.getBoundingClientRect().height >= 44)).toBe(true);
  // The reader's own pause and layout claim name the player.
  await vi.waitFor(() => expect(sent.some((s) => s.cmd === 'companion_action' && s.args?.action?.action === 'pause' && s.args.action.player === 'player-1')).toBe(true));
  await vi.waitFor(() => expect(modes(sent).some((s) => s.args.action.panel === true && s.args.action.player === 'player-1')).toBe(true));

  terms[1].click();
  flushSync();
  await vi.waitFor(() => expect(creates(sent)).toHaveLength(1));
  expect(creates(sent)[0].args).toMatchObject({ cue_seq: 0, start_utf16: 5, end_utf16: 8, subtitle_version_digest: DIGEST });
  expect(creates(sent)[0].args.submission_id).toMatch(/^reader-/);
  // The answer is shown from the stored view, with its cost.
  await vi.waitFor(() => expect(target.querySelector('[data-feature="explanation-answer"]')?.textContent).toContain('설명입니다.'));
  expect(target.textContent).toContain('든 비용');
  // Closing the reader tells the app the panel is gone and never resumes:
  // Close is not Return.
  target.querySelector<HTMLButtonElement>('[aria-label="설명 닫기"]')!.click();
  flushSync();
  await vi.waitFor(() => expect(reader()).toBeNull());
  expect(sent.some((s) => s.cmd === 'companion_action' && s.args?.action?.action === 'play')).toBe(false);
  expect(modes(sent).at(-1)?.args.action.panel).toBe(false);
});

test('phrase mode picks an exact longer range and submits it once', async () => {
  const { sent } = installFakeBridge((m) => {
    if (m.cmd === 'get_google_account') return { ok: true, body: { state: 'signed_in', generation: 3 } };
    if (m.cmd === 'video_explanations') {
      const b = m.args;
      return { ok: true, body: view(b.start_utf16, b.end_utf16, CUE.text_ko.slice(b.start_utf16, b.end_utf16)) };
    }
    return { ok: true, body: {} };
  });
  const { default: Companion } = await import('../../src/companion/Companion.svelte');
  const { installBridge } = await import('../../src/companion/transport');
  installBridge();
  const target = document.createElement('div');
  document.body.append(target);
  const app = mount(Companion, { target });
  flushSync();
  onTestFinished(() => {
    unmount(app);
    target.remove();
    delete (globalThis as any).vtoBridge;
    delete (globalThis as any).__TAURI_INTERNALS__;
    delete (globalThis as any).vtoReport;
  });
  await vi.waitFor(() => expect(typeof (globalThis as any).vtoReport).toBe('function'));
  (globalThis as any).vtoReport(report({ action: 'open_select' }));
  flushSync();
  await vi.waitFor(() => expect(target.querySelector('[data-feature="explanation-reader"]')).not.toBeNull());
  const terms = () => [...target.querySelectorAll<HTMLButtonElement>('[data-feature="explanation-term"]')];

  target.querySelector<HTMLButtonElement>('[data-feature="explanation-phrase-mode"]')!.click();
  flushSync();
  terms()[0].click();
  flushSync();
  terms()[2].click();
  flushSync();
  // Picking a range spends nothing.
  expect(creates(sent)).toHaveLength(0);
  expect(target.querySelector('[data-feature="explanation-phrase"]')?.textContent).toContain('어텐션만 있으면 됩니다.');
  target.querySelector<HTMLButtonElement>('[data-feature="explanation-explain-phrase"]')!.click();
  flushSync();
  await vi.waitFor(() => expect(creates(sent)).toHaveLength(1));
  expect(creates(sent)[0].args).toMatchObject({ start_utf16: 0, end_utf16: CUE.text_ko.length });
});

test('Android Back closes the reader and leaves playback paused', async () => {
  const { sent } = installFakeBridge((m) => {
    if (m.cmd === 'get_google_account') return { ok: true, body: { state: 'signed_in', generation: 3 } };
    return { ok: true, body: {} };
  });
  const { default: Companion } = await import('../../src/companion/Companion.svelte');
  const { installBridge } = await import('../../src/companion/transport');
  installBridge();
  const target = document.createElement('div');
  document.body.append(target);
  const app = mount(Companion, { target });
  flushSync();
  onTestFinished(() => {
    unmount(app);
    target.remove();
    delete (globalThis as any).vtoBridge;
    delete (globalThis as any).__TAURI_INTERNALS__;
    delete (globalThis as any).vtoReport;
  });
  await vi.waitFor(() => expect(typeof (globalThis as any).vtoReport).toBe('function'));
  (globalThis as any).vtoReport(report({ action: 'open_select' }));
  flushSync();
  await vi.waitFor(() => expect(target.querySelector('[data-feature="explanation-reader"]')).not.toBeNull());
  (globalThis as any).vtoCompanionBack();
  flushSync();
  await vi.waitFor(() => expect(target.querySelector('[data-feature="explanation-reader"]')).toBeNull());
  expect(sent.some((s) => s.cmd === 'companion_action' && s.args?.action?.action === 'play')).toBe(false);
});
