// The isolated Windows acceptance run for the shared subtitle reader.
//
// Starts the loopback fixture and Gemini stand-in, seeds a disposable profile,
// launches the built app, and drives the site window and its app-owned
// companion over WebView2's debugging protocol. It never reaches the network,
// uses no credential of the user, and writes its captures and receipt under
// the output directory.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [fixtureArg, cdpArg, outArg] = process.argv.slice(2);
const fixture = Number(fixtureArg);
const cdp = Number(cdpArg);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const pageUrl = `http://127.0.0.1:${fixture}/saved.mp4`;
const profile = join(out, 'profile');
const exe = 'C:/vt/debug/video-translate-overlay.exe';
const key = 'AIza' + 'v'.repeat(35);
const receipt = { fixture: 'loopback Gemini stand-in', page_url: pageUrl, os: (await import('node:os')).release(), at: new Date().toISOString(), steps: {} };
const sha = (data) => createHash('sha256').update(data).digest('hex');

if (!existsSync(join(profile, 'data', 'app.sqlite3'))) {
  execFileSync('python', ['docs/evidence/subtitle-explainer-reader/scripts/prepare.py', profile, String(fixture)], { stdio: 'inherit' });
}
receipt.profile = sha(profile);
const counts = async () => (await fetch(`http://127.0.0.1:${fixture}/counts`)).json();
const server = spawn(process.execPath, ['docs/evidence/subtitle-explainer-reader/scripts/server.mjs', String(fixture)], { stdio: ['ignore', 'inherit', 'inherit'] });
const env = {
  ...process.env,
  WIKI_NATIVE_PROFILE: join(profile, 'data'),
  WEBVIEW2_USER_DATA_FOLDER: join(profile, 'webview'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdp}`,
};
let app = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
app.stdout.pipe(createWriteStream(join(out, 'app.log')));
app.stderr.pipe(createWriteStream(join(out, 'app.err.log')));
receipt.app = { exe: sha(readFileSync(exe)), pid: app.pid };

async function up() {
  for (let i = 0; i < 150; i++) {
    try { await fetch(`http://127.0.0.1:${cdp}/json/version`); return; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  throw new Error('WebView2 debugging listener did not start');
}
async function until(read, ok, label, ms = 30_000) {
  const end = Date.now() + ms;
  let last;
  do {
    try { last = await read(); if (ok(last)) return last; } catch (e) { last = e.message; }
    await new Promise((r) => setTimeout(r, 200));
  } while (Date.now() < end);
  throw new Error(`${label}: last=${JSON.stringify(last)?.slice(0, 300)}`);
}
const invoke = (page, command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
async function attach() {
  await up();
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`, { noDefaults: true });
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const main = await until(() => pages().find((p) => /tauri\.localhost/.test(p.url()) && !p.url().includes('companion.html')), (p) => !!p, 'main page');
  return { browser, pages, main };
}
async function sitePage(pages) {
  return until(() => pages().find((p) => p.url() === pageUrl), (p) => !!p, 'site page');
}
async function companionPage(pages) {
  return until(() => pages().find((p) => p.url().includes('companion.html')), (p) => !!p, 'companion webview', 60_000);
}
const shadow = (page, selector) => page.evaluate((selector) => {
  const host = document.querySelector('[data-vto="overlay"]');
  return host?.shadowRoot?.querySelector(selector) ? true : false;
}, selector);
const shadowClick = (page, selector) => page.evaluate((selector) => {
  const host = document.querySelector('[data-vto="overlay"]');
  host?.shadowRoot?.querySelector(selector)?.click();
}, selector);
const cueText = '저장된 어텐션 자막입니다.';

/** A right-drag over the companion band's text, using the same browser caret API the reader uses. */
async function drag(companion, start, end) {
  await companion.evaluate(({ start, end }) => {
    const line = document.querySelector('[data-feature="companion-subtitle"]');
    const node = line.firstChild;
    const point = (offset, side) => {
      const r = document.createRange();
      const a = side === 'start' ? offset : offset - 1;
      r.setStart(node, a);
      r.setEnd(node, a + 1);
      const rect = r.getBoundingClientRect();
      return { x: side === 'start' ? rect.left + 1 : rect.right - 1, y: rect.top + rect.height / 2 };
    };
    const from = point(start, 'start');
    const to = point(end, 'end');
    window.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: from.x, clientY: from.y, pointerId: 7, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointermove', { button: 2, buttons: 2, clientX: to.x, clientY: to.y, pointerId: 7, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { button: 2, clientX: to.x, clientY: to.y, pointerId: 7, bubbles: true }));
  }, { start, end });
}
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const shot = async (page, name) => { await page.screenshot({ path: join(out, name) }); receipt.steps[name] = sha(readFileSync(join(out, name))); };

try {
  const { browser, pages, main } = await attach();
  receipt.steps.build = await main.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__ ?? null);
  await invoke(main, 'put_api_key', { api_key: key });
  receipt.steps.key_set = true;
  const status = await invoke(main, 'get_google_account');
  receipt.steps.account = { state: status.state, generation: status.generation };
  const as = (command, args = {}) => invoke(main, command, { account_generation: status.generation, ...args });
  const opened = await as('browser_open', { url: pageUrl });
  receipt.steps.opened = opened;
  const site = await sitePage(pages);
  await site.evaluate(() => {
    window.__vtoSeen = [];
    window.addEventListener('message', (e) => { if (e.data?.__vtoPlayback) window.__vtoSeen.push(e.data.__vtoPlayback); });
  });
  await until(() => shadow(site, '[data-vto="explain"]'), (v) => v, 'site overlay controls');
  await site.evaluate(() => { const v = document.querySelector('video'); v.muted = true; v.playbackRate = 0.0625; v.currentTime = 0.2; return v.play(); });
  await until(() => shadow(site, '[data-vto="explain"]:not([hidden])'), (v) => v, 'ready explanation control');
  await until(() => site.evaluate(() => {
    const host = document.querySelector('[data-vto="overlay"]');
    const b = host?.shadowRoot?.querySelector('[data-vto="explain"]');
    return !!b && !b.disabled;
  }), (v) => v, 'cue under the clock');
  const companion = await companionPage(pages);
  receipt.steps.companion = companion.url();
  const errors = [];
  companion.on('pageerror', (e) => errors.push(String(e)));
  companion.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await companion.reload();
  await new Promise((r) => setTimeout(r, 800));
  receipt.steps.companion_errors = errors;
  receipt.steps.companion_debug = await companion.evaluate(() => ({ href: location.href, type: document.contentType, ready: document.readyState, text: document.body.innerText.slice(0, 160), internals: !!window.__TAURI_INTERNALS__, report: typeof window.vtoReport }));
  receipt.steps.companion_ready = await companion.evaluate(async () => {
    const seen = [];
    const orig = window.vtoReport;
    window.vtoReport = (p) => { seen.push(p); return orig(p); };
    let r;
    try { r = await window.__TAURI_INTERNALS__.invoke('companion_action', { action: { action: 'ready' } }); }
    catch (e) { r = { error: String(e?.message ?? e?.error ?? e) }; }
    await new Promise((res) => setTimeout(res, 400));
    window.vtoReport = orig;
    return { r, seen };
  });
  const playerId = receipt.steps.companion_ready.seen[0]?.player;
  receipt.steps.p28_pause = await companion.evaluate(async (player) => {
    try { return await window.__TAURI_INTERNALS__.invoke('companion_action', { action: { action: 'pause', player, navigation: 0 } }); }
    catch (e) { return { error: String(e?.message ?? e?.error ?? e) }; }
  }, playerId);
  await new Promise((r) => setTimeout(r, 500));
  receipt.steps.p28_pause_result = {
    seen: await site.evaluate(() => window.__vtoSeen.slice(-3)),
    paused: await site.evaluate(() => document.querySelector('video').paused),
  };
  receipt.steps.p28_play = await companion.evaluate(async (player) => {
    try { return await window.__TAURI_INTERNALS__.invoke('companion_action', { action: { action: 'play', player, navigation: 0 } }); }
    catch (e) { return { error: String(e?.message ?? e?.error ?? e) }; }
  }, playerId);
  await new Promise((r) => setTimeout(r, 500));
  receipt.steps.p28_play_result = {
    seen: await site.evaluate(() => window.__vtoSeen.slice(-3)),
    paused: await site.evaluate(() => document.querySelector('video').paused),
  };
  await new Promise((r) => setTimeout(r, 600));
  receipt.steps.report_wrap = await companion.evaluate(() => {
    window.__reports = [];
    const orig = window.vtoReport;
    window.vtoReport = (p) => { window.__reports.push(p); return orig(p); };
    return true;
  });
  receipt.steps.companion_after_ready = await companion.evaluate(() => ({ text: document.body.innerText.slice(0, 160), band: !!document.querySelector('[data-feature="companion-subtitle"]') }));
  await until(() => bodyText(companion), (t) => t.includes(cueText), 'companion band text');
  await shot(companion, 'after-band-narrow.png');
  await shot(site, 'site-band.png');

  // The site page gets the narrow report only: no explanation submission.
  receipt.steps.page_explain_capability = await site.evaluate(async () => {
    try {
      await window.__TAURI_INTERNALS__.invoke('video_explanations', { video_key: 'x', explanation_action: 'list' });
      return 'allowed';
    } catch (e) {
      return String(e?.message ?? e?.error ?? e);
    }
  });
  if (receipt.steps.page_explain_capability === 'allowed') throw new Error('site page could reach explanations');

  // A right-drag on the companion band: one paid request, paused player, reader.
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; return v.play(); });
  await new Promise((r) => setTimeout(r, 300));
  await drag(companion, 0, 4);
  await until(() => companion.evaluate(() => !!document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader opened');
  await until(() => site.evaluate(() => document.querySelector('video').paused), (v) => v, 'player paused by the selection');
  receipt.steps.seen_after_pause = await site.evaluate(() => window.__vtoSeen.slice(-5));
  await until(() => bodyText(companion), (t) => t.includes('선택한 표현은 어텐션의 가중합을 가리킵니다.'), 'answer shown');
  const first = await counts();
  if (first.calls !== 1) throw new Error(`expected one model call, got ${JSON.stringify(first)}`);
  receipt.steps.first_call = first;
  await shot(companion, 'after-reader.png');

  // A generated control updates and its visual state is stored.
  await companion.evaluate(() => {
    const buttons = [...document.querySelectorAll('[data-feature="explanation-answer"] button')];
    buttons.find((b) => b.textContent === '다음')?.click();
  });
  await until(() => bodyText(companion), (t) => t.includes('단계 2'), 'generated control');
  await new Promise((r) => setTimeout(r, 900));
  let saved;
  try {
    const fresh = await invoke(main, 'get_google_account');
    const listed = await invoke(main, 'video_explanations', { video_key: sha(pageUrl), explanation_action: 'get', account_generation: fresh.generation });
    saved = await invoke(main, 'get_explanation', { conversation_id: listed.conversations[0].id, account_generation: fresh.generation });
  } catch (e) {
    receipt.steps.visual_ipc_error = String(e?.message ?? e?.error ?? JSON.stringify(e));
    throw e;
  }
  receipt.steps.visual_state = saved.visual_state;
  if (saved.visual_state?.v1?.step !== 2) throw new Error(`visual state not stored: ${JSON.stringify(saved.visual_state)}`);
  await shot(companion, 'after-visual.png');

  // Return resumes only the captured player.
  await site.evaluate(() => { window.__vtoSeen = []; window.addEventListener('message', (e) => { if (e.data?.__vtoPlayback) window.__vtoSeen.push(e.data.__vtoPlayback); }); });
  await companion.evaluate(() => document.querySelector('[data-feature="explanation-return"]')?.click());
  await new Promise((r) => setTimeout(r, 1200));
  receipt.steps.return_debug = {
    seen: await site.evaluate(() => window.__vtoSeen),
    paused: await site.evaluate(() => document.querySelector('video').paused),
    readerOpen: await companion.evaluate(() => !!document.querySelector('[data-feature="explanation-reader"]')),
    reports: await companion.evaluate(() => window.__reports.map((p) => ({ active: p.active, playing: p.playing, player: p.player, navigation: p.navigation, ad: p.ad, action: p.action }))),
    errors,
  };
  await until(() => site.evaluate(() => !document.querySelector('video').paused), (v) => v, 'player resumed by Return');
  receipt.steps.return_resumed = true;

  // History reopens the stored conversation without a model call.
  await new Promise((r) => setTimeout(r, 600));
  await shadowClick(site, '[data-vto="history"]');
  await until(() => bodyText(companion), (t) => t.includes('최근 설명'), 'history list');
  await companion.locator('[data-feature="explanation-history-entry"]').first().click();
  await until(() => bodyText(companion), (t) => t.includes('선택한 표현은 어텐션의 가중합을 가리킵니다.'), 'stored answer reopened');
  await until(() => bodyText(companion), (t) => t.includes('단계 2'), 'saved visual state restored');
  const afterHistory = await counts();
  if (afterHistory.calls !== 1) throw new Error(`history made a model call: ${JSON.stringify(afterHistory)}`);
  receipt.steps.history_reused = afterHistory;

  // A follow-up uses the stored conversation and adds a turn.
  await companion.locator('[data-feature="explanation-follow-up"]').fill('왜 그런가요?');
  await companion.locator('[data-feature="explanation-send"]').click();
  await until(() => bodyText(companion), (t) => t.includes('가중치의 합이기 때문입니다.'), 'follow-up answer');
  const afterFollow = await counts();
  if (afterFollow.calls !== 2 || afterFollow.kinds.at(-1)?.kind !== 'followup') throw new Error(`follow-up call wrong: ${JSON.stringify(afterFollow)}`);
  receipt.steps.follow_up = afterFollow;
  await shot(companion, 'after-follow-up.png');

  // Close leaves the player paused: the keyboard action pauses a playing player.
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; return v.play(); });
  await new Promise((r) => setTimeout(r, 300));
  await site.locator('[data-vto="explain"]').click();
  await until(() => companion.evaluate(() => !!document.querySelector('[data-feature="explanation-keyboard-selection"]')), (v) => v, 'keyboard selection for Close');
  await companion.getByRole('button', { name: '설명 닫기' }).click();
  await until(() => companion.evaluate(() => !document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader closed');
  await new Promise((r) => setTimeout(r, 400));
  receipt.steps.close_left_paused = await site.evaluate(() => document.querySelector('video').paused);
  if (!receipt.steps.close_left_paused) throw new Error('Close resumed the player');

  // The keyboard path from the site overlay opens the same selection controls.
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; v.play(); });
  await new Promise((r) => setTimeout(r, 300));
  await site.locator('[data-vto="explain"]').click();
  await until(() => companion.evaluate(() => !!document.querySelector('[data-feature="explanation-keyboard-selection"]')), (v) => v, 'keyboard selection');
  await companion.evaluate(() => {
    const cue = document.querySelector('[data-feature="explanation-keyboard-selection"]');
    cue.focus();
    cue.selectionStart = 0;
    cue.selectionEnd = 4;
  });
  await companion.getByRole('button', { name: '선택한 부분 설명' }).click();
  await until(() => bodyText(companion), (t) => t.includes('선택한 표현은 어텐션의 가중합을 가리킵니다.'), 'keyboard answer');
  const afterKeyboard = await counts();
  if (afterKeyboard.calls !== 3) throw new Error(`keyboard call wrong: ${JSON.stringify(afterKeyboard)}`);
  receipt.steps.keyboard = afterKeyboard;
  await companion.keyboard.press('Escape');
  await until(() => companion.evaluate(() => !document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'Escape closed');
  await new Promise((r) => setTimeout(r, 400));
  receipt.steps.escape_left_paused = await site.evaluate(() => document.querySelector('video').paused);
  if (!receipt.steps.escape_left_paused) throw new Error('Escape resumed the player');

  // A cancelled drag sends nothing and resumes the player it paused.
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; return v.play(); });
  await new Promise((r) => setTimeout(r, 500));
  receipt.steps.cancel_press = await companion.evaluate(() => {
    const line = document.querySelector('[data-feature="companion-subtitle"]');
    const node = line?.firstChild;
    if (!node) return false;
    const r = document.createRange();
    r.setStart(node, 0);
    r.setEnd(node, 1);
    const rect = r.getBoundingClientRect();
    window.dispatchEvent(new PointerEvent('pointerdown', { button: 2, clientX: rect.left + 1, clientY: rect.top + rect.height / 2, pointerId: 11, bubbles: true }));
    return true;
  });
  await new Promise((r) => setTimeout(r, 400));
  await companion.keyboard.press('Escape');
  await new Promise((r) => setTimeout(r, 700));
  const afterCancel = await counts();
  receipt.steps.cancel = {
    calls: afterCancel.calls,
    reader: await companion.evaluate(() => !!document.querySelector('[data-feature="explanation-reader"]')),
    paused: await site.evaluate(() => document.querySelector('video').paused),
  };
  if (afterCancel.calls !== 3) throw new Error(`a cancelled drag made a model call: ${JSON.stringify(afterCancel)}`);
  if (receipt.steps.cancel.reader) throw new Error('a cancelled drag opened the reader');
  if (receipt.steps.cancel.paused) throw new Error('a cancelled drag left the player paused');

  // Fullscreen: the overlay enters the player container fullscreen.
  await site.locator('[data-vto="fullscreen"]').click();
  await until(() => site.evaluate(() => !!document.fullscreenElement), (v) => v, 'fullscreen');
  await new Promise((r) => setTimeout(r, 800));
  receipt.steps.fullscreen = await site.evaluate(() => ({ width: innerWidth, height: innerHeight, video: document.querySelector('video').getBoundingClientRect().toJSON() }));
  receipt.steps.fullscreen_companion = await companion.evaluate(() => ({ width: innerWidth, height: innerHeight, band: document.querySelector('[data-feature="companion-subtitle"]')?.getBoundingClientRect().toJSON() }));
  await shot(companion, 'after-fullscreen-band.png');
  await site.locator('[data-vto="fullscreen"]').click();
  await until(() => site.evaluate(() => !document.fullscreenElement), (v) => v, 'fullscreen exit');

  // A device pixel ratio change keeps the band over the video.
  const session = await site.context().newCDPSession(site);
  await session.send('Emulation.setDeviceMetricsOverride', { width: 960, height: 540, deviceScaleFactor: 1.5, mobile: false });
  await new Promise((r) => setTimeout(r, 900));
  receipt.steps.dpr = await companion.evaluate(() => ({ width: innerWidth, height: innerHeight, band: document.querySelector('[data-feature="companion-subtitle"]')?.getBoundingClientRect().toJSON() }));
  await shot(companion, 'after-dpr-band.png');
  await session.send('Emulation.clearDeviceMetricsOverride');

  // Account retirement closes the reader and leaves the player paused.
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; v.play(); });
  await site.locator('[data-vto="explain"]').click();
  await until(() => companion.evaluate(() => !!document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader before account change');
  const account = await invoke(main, 'get_google_account');
  receipt.steps.account_before = { state: account.state, generation: account.generation };
  try {
    await invoke(main, 'google_sign_out', { generation: account.generation });
  } catch (e) {
    receipt.steps.sign_out_error = String(e?.message ?? e?.error ?? e);
  }
  await until(() => companion.evaluate(() => !document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader closed by account change');
  await new Promise((r) => setTimeout(r, 400));
  receipt.steps.account_left_paused = await site.evaluate(() => document.querySelector('video').paused);

  // Restart: the stored answer and visual state reopen with no model call.
  await browser.close();
  app.kill();
  await new Promise((r) => setTimeout(r, 1200));
  app = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  app.stdout.pipe(createWriteStream(join(out, 'app2.log')));
  app.stderr.pipe(createWriteStream(join(out, 'app2.err.log')));
  const second = await attach();
  const status2 = await invoke(second.main, 'get_google_account');
  await invoke(second.main, 'browser_open', { url: pageUrl, account_generation: status2.generation });
  const site2 = await sitePage(second.pages);
  await until(() => site2.evaluate(() => !!document.querySelector('video')), (v) => v, 'restarted video');
  // Hold a cue under the clock so the companion is shown without waiting for
  // the short fixture to end.
  await site2.evaluate(() => { const v = document.querySelector('video'); v.muted = true; v.playbackRate = 0.0625; v.currentTime = 0.6; return v.play(); });
  await until(() => shadow(site2, '[data-vto="history"]:not([hidden])'), (v) => v, 'restarted site controls');
  const companion2 = await companionPage(second.pages);
  await shadowClick(site2, '[data-vto="history"]');
  await until(() => bodyText(companion2), (t) => t.includes('최근 설명'), 'restarted history');
  // The keyboard selection made the newer conversation; the follow-up one is
  // the older entry and carries the saved visual state.
  await companion2.locator('[data-feature="explanation-history-entry"]').filter({ hasText: '질문 2개' }).click();
  await until(() => bodyText(companion2), (t) => t.includes('가중치의 합이기 때문입니다.'), 'restarted conversation');
  await until(() => bodyText(companion2), (t) => t.includes('단계 2'), 'restarted visual state');
  const afterRestart = await counts();
  if (afterRestart.calls !== 3) throw new Error(`restart made a model call: ${JSON.stringify(afterRestart)}`);
  receipt.steps.restart = afterRestart;
  await shot(companion2, 'after-restart.png');
  await second.browser.close();
  writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log('PASS', JSON.stringify({ steps: Object.keys(receipt.steps) }));
} catch (error) {
  receipt.error = String(error?.stack ?? error);
  writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.error('FAIL', error);
  process.exitCode = 1;
} finally {
  app.kill();
  server.kill();
}
