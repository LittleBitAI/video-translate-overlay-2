// Android renders subtitles on the site and opens the Watch drawer without a paid call.
import { expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { $, button, open } from './fake';
import '../../src/ui/app.css';

test.each([384, 1280, 1920])('native reports drive one Watch reader and a guarded Return at %i', async width => {
  await page.viewport(width, width === 384 ? 854 : width === 1280 ? 720 : 1080);
  const url = 'https://example.org/video.mp4';
  const job = { job_id: 'j', video_key: 'vk', stage: 'ready', cost_krw: 0 };
  const digest = 'a'.repeat(64);
  const cues = [0, 1, 2].map(seq => ({seq, start_ms: seq * 1000, end_ms: seq * 1000 + 1000, text_ko: '단어 선택 ' + seq}));
  const actions: any[] = [];
  const paid: any[] = [];
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke: async (cmd: string, args: any) => {
    if (cmd === 'get_google_account') return {generation: 3};
    if (cmd === 'get_browser') return {url, job, account_generation: 3};
    if (cmd === 'get_job') return job;
    if (cmd === 'get_subtitles') return {cues, subtitle_version_digest: digest, duration_ms: 3000};
    if (cmd === 'stage_bounds') return {};
    if (cmd === 'companion_action') { actions.push(args.action); return {}; }
    if (cmd === 'video_explanations' && args.explanation_action === 'create') paid.push(args);
    throw {status: 404};
  }});
  const root = open('/');
  await vi.waitFor(() => expect(root.textContent).toContain('저장 자막 있음'));
  const ownership = {stage:url, account:3, document:1, session:0};
  const report = (extra = {}) => window.dispatchEvent(new CustomEvent('vto-study', {detail:{
    active:true, ownership, video_key:'vk', subtitle_version_digest:digest, player:'one', navigation:0,
    playing:true, position_ms:0, duration_ms:3000, clock:4, cue_seq:0, ...extra,
  }}));
  report({action:'open_select', ownership:{...ownership, account:2}});
  expect(actions).toHaveLength(0);
  report({action:'open_select'});
  await vi.waitFor(() => expect($(root, '.study-rail #vto-keyboard-cue')).toBeTruthy());
  expect(root.querySelectorAll('[role=dialog]')).toHaveLength(1);
  expect(paid).toHaveLength(0);
  expect(actions.find(a => a.action === 'pause')?.reading).toBe(5);
  report({playing:false});
  button(root, '영상으로 돌아가기').click();
  await vi.waitFor(() => expect(actions.filter(a => a.action === 'play')).toHaveLength(1));
  if (width >= 768) {
    expect(root.querySelectorAll('.script-grid button')).toHaveLength(3);
    root.querySelectorAll<HTMLButtonElement>('.script-grid button')[1].click();
    await vi.waitFor(() => expect(actions.at(-1)).toMatchObject({action:'seek', position_ms:1000}));
  }
  report({playing:false, position_ms:1000, cue_seq:1});
  button(root, '설명').click();
  await vi.waitFor(() => expect($(root, '.vto-quote')?.textContent).toContain('선택 1'));
  button(root, '영상으로 돌아가기').click();
  await vi.waitFor(() => expect(actions.filter(a => a.action === 'pause')).toHaveLength(2));
  expect(actions.filter(a => a.action === 'play')).toHaveLength(1);
  // The next handoff freezes an earlier version and transfers the band's pause.
  const receiver = actions[0].page;
  const frozen = {action:'select', receiver, page:'band', reading:7, was_playing:true,
    cue_seq:0, cue_text:cues[0].text_ko, cue_start_ms:0, cue_end_ms:1000,
    subtitle_version_digest:'b'.repeat(64), start_utf16:0, end_utf16:2};
  report({...frozen, ownership:{...ownership, document:2}});
  expect(paid).toHaveLength(0);
  report(frozen);
  await vi.waitFor(() => expect(paid).toHaveLength(1));
  expect(actions.filter(a => a.action === 'pause')).toHaveLength(2);
  report({playing:false, clock:7, active:false});
  await vi.waitFor(() => expect($(root, '[role=dialog]')).toBeNull());
  expect(actions.filter(a => a.action === 'play')).toHaveLength(1);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
});
