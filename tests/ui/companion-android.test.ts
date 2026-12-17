// Android renders subtitles on the site and opens the Watch drawer without a paid call.
import { expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { $, $$, button, open, text } from './fake';
import '../../src/ui/app.css';

test.each([384, 1280, 1920])('native reports drive one Watch reader and a guarded Return at %i', async width => {
  await page.viewport(width, width === 384 ? 854 : width === 1280 ? 720 : 1080);
  expect([innerWidth, innerHeight]).toEqual([width, width === 384 ? 854 : width === 1280 ? 720 : 1080]);
  if (import.meta.env.VITE_WATCH_HEAD) {
    const html = await (await fetch('/index.html')).text();
    const head = new DOMParser().parseFromString(html, 'text/html').querySelector<HTMLMetaElement>('meta[name=wiki-build-head]')?.content;
    expect(head).toBe(import.meta.env.VITE_WATCH_HEAD);
    console.log('Watch viewport', JSON.stringify({head, width:innerWidth, height:innerHeight, browser:navigator.userAgent}));
  }
  const url = 'https://example.org/video.mp4';
  const job = { job_id: 'j', video_key: 'vk', stage: 'ready', cost_krw: 0 };
  const digest = 'a'.repeat(64);
  const cues = [0, 1, 2].map(seq => ({seq, start_ms: seq * 1000, end_ms: seq * 1000 + 1000, text_ko: '단어 선택 ' + seq}));
  const actions: any[] = [];
  const paid: any[] = [];
  const tokenRequests: any[] = [];
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke: async (cmd: string, args: any) => {
    if (cmd === 'get_google_account') return {generation: 3};
    if (cmd === 'get_browser') return {url, job, account_generation: 3};
    if (cmd === 'get_job') return job;
    if (cmd === 'get_subtitles') return {cues, subtitle_version_digest: digest, duration_ms: 3000};
    if (cmd === 'tokenize_subtitle') {
      tokenRequests.push(args);
      return { tokens: [{ text: '단어', start_utf16: 0, end_utf16: 2 }] };
    }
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
  await vi.waitFor(() => expect($(root, '.study-rail #vto-keyboard-cue button')?.textContent).toBe('단어'));
  expect(tokenRequests).toEqual([{ text: cues[0].text_ko, account_generation: 3 }]);
  expect(root.querySelectorAll('[role=dialog]')).toHaveLength(1);
  expect(paid).toHaveLength(0);
  expect(actions.find(a => a.action === 'pause')?.reading).toBe(5);
  report({playing:false});
  if (width < 768) {
    // The phone sheet's Return resumes the native player it paused.
    button(root, '영상으로 돌아가기').click();
    await vi.waitFor(() => expect(actions.filter(a => a.action === 'play')).toHaveLength(1));
  } else {
    // The desktop rail keeps the reader open beside the stage: no Return, no 닫기.
    expect($$(root, 'button').some(b => text(b) === '영상으로 돌아가기')).toBe(false);
    expect($$(root, 'button').some(b => text(b) === '닫기')).toBe(false);
    expect(root.querySelectorAll('.script-grid button')).toHaveLength(3);
    root.querySelectorAll<HTMLButtonElement>('.script-grid button')[1].click();
    await vi.waitFor(() => expect(actions.at(-1)).toMatchObject({action:'seek', position_ms:1000}));
  }
  report({playing:false, position_ms:1000, cue_seq:1});
  if (width < 768) button(root, '설명').click();
  // On the desktop the Android double tap asks for the current cue's selection step again.
  else report({action:'open_select', playing:false, position_ms:1000, cue_seq:1});
  await vi.waitFor(() => expect($(root, '.vto-quote')?.textContent).toContain('선택 1'));
  if (width < 768) {
    button(root, '영상으로 돌아가기').click();
    await vi.waitFor(() => expect(actions.filter(a => a.action === 'pause')).toHaveLength(2));
    expect(actions.filter(a => a.action === 'play')).toHaveLength(1);
  } else {
    // The seek invalidated the earlier capture; the double tap pauses the new cue once, and nothing resumes it.
    expect(actions.filter(a => a.action === 'pause')).toHaveLength(2);
    expect(actions.filter(a => a.action === 'play')).toHaveLength(0);
  }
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
  expect(actions.filter(a => a.action === 'play')).toHaveLength(width < 768 ? 1 : 0);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
});


test('confirmed embedded player supplies the job, live cues and pending opener without polling the outer page', async () => {
  // The Android phone window: the reader drawer covers the stage while it is open.
  await page.viewport(384, 854);
  const url = 'https://lecture.example.org/week1';
  const video_key = 'abcdefghijk';
  const job = {video_key, stage:'ready', cost_krw:0};
  const digest = 'a'.repeat(64);
  const actions: any[] = [];
  const reads: string[] = [];
  const creates: any[] = [];
  const history: string[] = [];
  let bounds = false;
  let jobs = 0;
  let rejectMode = true;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('__TAURI_INTERNALS__', {invoke: async (cmd: string, args: any) => {
    if (cmd === 'get_google_account') return {generation:3};
    if (cmd === 'get_browser') return {url, job:null, account_generation:3};
    if (cmd === 'get_job') { jobs++; throw {status:404}; }
    if (cmd === 'stage_bounds') { bounds = !!args.bounds; return {}; }
    if (cmd === 'get_subtitles') {
      reads.push(args.video_key);
      await waiting;
      return {subtitle_version_digest:digest, duration_ms:4000, cues:[0,1,2,3].map(seq =>
        ({seq, start_ms:seq*1000, end_ms:(seq+1)*1000, text_ko:'표현 '+seq}))};
    }
    if (cmd === 'companion_action') {
      actions.push(args.action);
      if (args.action.reader_open && rejectMode) {
        rejectMode = false;
        throw {status:409};
      }
      return {};
    }
    if (cmd === 'video_explanations') {
      if (args.explanation_action === 'create') creates.push(args);
      else history.push(args.video_key);
    }
    throw {status:404};
  }});
  const root = open('/');
  await vi.waitFor(() => expect(bounds).toBe(true));
  const event = (extra = {}) => window.dispatchEvent(new CustomEvent('vto-study', {detail:{
    active:true, ownership:{stage:url,account:3,document:1,session:0}, video_key, job,
    subtitle_version_digest:digest, player:'frame', navigation:0, clock:1, playing:true,
    duration_ms:4000, position_ms:1000, cue_seq:1, ...extra,
  }}));
  const baseline = jobs;
  event({action:'open_select'});
  for (let n=0; n<12; n++) event();
  await vi.waitFor(() => expect(reads).toEqual([video_key]));
  release();
  await vi.waitFor(() => expect($(root, '.vto-quote')?.textContent).toContain('표현 1'));
  expect(creates).toHaveLength(0);
  await vi.waitFor(() => expect(rejectMode).toBe(false));
  event({clock:3, playing:false});
  await vi.waitFor(() => expect(actions.at(-1)).toMatchObject({action:'mode', reader_open:true, reading:3}));
  button(root, '영상으로 돌아가기').click();
  await vi.waitFor(() => expect(root.querySelectorAll('.script-grid button')).toHaveLength(3));
  root.querySelectorAll<HTMLButtonElement>('.script-grid button')[1].click();
  await vi.waitFor(() => expect(actions.at(-1)).toMatchObject({action:'seek', position_ms:2000}));
  button(root, '기록').click();
  await vi.waitFor(() => expect(history).toContain(video_key));
  event({action:'select', page:'band', receiver:actions[0].page, reading:4, was_playing:true,
    cue_text:'표현 1', cue_start_ms:1000, cue_end_ms:2000, start_utf16:0, end_utf16:2});
  await vi.waitFor(() => expect(creates.map(c => c.video_key)).toEqual([video_key]));
  expect(reads).toEqual([video_key]);
  expect(jobs).toBe(baseline);
});
