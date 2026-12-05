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
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
// The source under test and the tree the run starts in. The binary reports the
// head it was built from; it must equal this one.
receipt.source = {
  head: git('rev-parse', 'HEAD'),
  tree: git('rev-parse', 'HEAD^{tree}'),
  // Only the repository's source, test and document paths: the task host keeps
  // its own wiki notes in .wiki/, which are not part of this build.
  dirty: git('status', '--porcelain', '--', 'src', 'src-tauri', 'tests', 'docs', 'scripts', 'package.json', 'package-lock.json', 'Cargo.toml', 'Cargo.lock', 'DESIGN.md', 'README.md').split('\n').filter(Boolean),
};
receipt.app = { path: exe, sha256: sha(readFileSync(exe)), bytes: readFileSync(exe).length };
receipt.display_script = 'docs/evidence/subtitle-explainer-reader/scripts/display.ps1';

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
receipt.app.pid = app.pid;

async function up() {
  for (let i = 0; i < 150; i++) {
    try { await fetch(`http://127.0.0.1:${cdp}/json/version`); return; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  throw new Error('WebView2 debugging listener did not start');
}
async function until(read, ok, label, ms = 30_000) {
  const end = Date.now() + ms;
  let last;
  console.error(`[wait] ${label}`);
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
  try {
    return await until(() => pages().find((p) => p.url().includes('companion.html')), (p) => !!p, 'companion webview', 60_000);
  } catch (e) {
    // What the page list and the browser's own target list held instead.
    const targets = await fetch(`http://127.0.0.1:${cdp}/json/list`).then((r) => r.json()).catch(() => null);
    throw new Error(`${e.message}; pages=${JSON.stringify(pages().map((p) => p.url()))}; targets=${JSON.stringify((targets ?? []).map((t) => t.url))}`);
  }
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

/** A right-drag over the companion band's text, using the same browser caret API the reader uses.
 *  `holdMs` keeps the button down past the asynchronous native press claim: a focus change
 *  triggered by that claim would blur the companion and cancel the gesture before the release. */
async function drag(companion, start, end, holdMs = 0) {
  const points = await companion.evaluate(({ start, end }) => {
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
    return { from, to };
  }, { start, end });
  if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
  await companion.evaluate(({ from, to }) => {
    window.dispatchEvent(new PointerEvent('pointermove', { button: 2, buttons: 2, clientX: to.x, clientY: to.y, pointerId: 7, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { button: 2, clientX: to.x, clientY: to.y, pointerId: 7, bubbles: true }));
  }, points);
}
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const shot = async (page, name) => { await page.screenshot({ path: join(out, name) }); receipt.steps[name] = sha(readFileSync(join(out, name))); };
/** A compositor capture is only evidence of this app when its window was in
 *  front: raise through the transport where it can, and refuse the image if the
 *  native check did not see the app's window as the foreground root. */
const foregroundCapture = async (site, name) => {
  try { await site.bringToFront(); } catch {}
  const capture = display('-Action', 'capture', '-Title', '영상', '-Out', join(out, name));
  if (capture.window.foreground !== true) throw new Error(`${name} was not captured from the foreground app: ${JSON.stringify(capture.window)}`);
  return capture;
};
/** The native window from outside the app: OS DPI, bounds, child webviews, or a compositor capture. */
const display = (...args) => JSON.parse(execFileSync('pwsh', ['-NoProfile', '-File', receipt.display_script, ...args], { encoding: 'utf8' }));

try {
  const { browser, pages, main } = await attach();
  receipt.steps.build = await main.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__ ?? null);
  // The executable names the revision it was compiled from; it must be the
  // source this receipt hashes, not an earlier build.
  if (receipt.steps.build !== receipt.source.head) throw new Error(`binary build head ${receipt.steps.build} is not source ${receipt.source.head}`);
  await invoke(main, 'put_api_key', { api_key: key });
  receipt.steps.key_set = true;
  const status = await invoke(main, 'get_google_account');
  receipt.steps.account = { state: status.state, generation: status.generation };
  const as = (command, args = {}) => invoke(main, command, { account_generation: status.generation, ...args });
  const opened = await as('browser_open', { url: pageUrl });
  receipt.steps.opened = opened;
  const site = await sitePage(pages);

  // F11: with a job running, closing the site window only hides it; opening
  // the video again must show the window, not just its loaded page. The row
  // goes in right before the close: the job worker polls, and a row that waits
  // through the overlay check can be resolved (and failed) before the close
  // looks for an active job.
  await until(() => shadow(site, '[data-vto="detect"]'), (v) => v, 'site overlay before close');
  const beforeClose = display('-Action', 'info', '-Title', '영상');
  if (beforeClose.found === false) throw new Error('the site window was not found');
  receipt.steps.window_before_close = { visible: beforeClose.visible, dpi: beforeClose.dpi, bounds: beforeClose.bounds };
  if (!beforeClose.visible) throw new Error('the site window started hidden');
  // Let the worker finish any wake the page's own report left pending and go
  // back to its wait, so the seeded row cannot be resolved in the millisecond
  // between the insert and the window's close.
  await new Promise((r) => setTimeout(r, 2000));
  // The row and the window's own WM_CLOSE go in from one process: the worker
  // reads a direct database write only when its own wait expires, and a
  // second helper's startup could stretch the seed-to-close gap past it.
  execFileSync('python', ['docs/evidence/subtitle-explainer-reader/scripts/active_job.py', join(profile, 'data', 'app.sqlite3'), String(fixture), '--close'], { stdio: 'inherit' });
  await until(async () => display('-Action', 'info', '-Title', '영상'), (w) => w.found !== false && !w.visible, 'site window hidden by Close', 15_000);
  receipt.steps.window_hidden_by_close = true;
  await invoke(main, 'browser_open', { url: pageUrl, account_generation: status.generation });
  await until(async () => display('-Action', 'info', '-Title', '영상'), (w) => w.found !== false && w.visible, 'site window shown by reopening the video', 20_000);
  receipt.steps.window_reopened = await (async () => { const w = display('-Action', 'info', '-Title', '영상'); return { visible: w.visible, dpi: w.dpi, bounds: w.bounds }; })();
  await until(() => shadow(site, '[data-vto="detect"]'), (v) => v, 'site overlay after reopen', 30_000);
  // The close test is over. Leaving the row for the restart would resume it at
  // once, and its first library access interleaves with the site's P27.
  execFileSync('python', ['docs/evidence/subtitle-explainer-reader/scripts/active_job.py', join(profile, 'data', 'app.sqlite3'), String(fixture), '--clear'], { stdio: 'inherit' });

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
  // P28 playback names the reading session its gesture started; this direct
  // check uses session 1. The companion is reloaded after it, so its own
  // counter (and the app's record of the direct session) starts fresh before
  // the page's first real press names its own session 1.
  receipt.steps.p28_pause = await companion.evaluate(async (player) => {
    try { return await window.__TAURI_INTERNALS__.invoke('companion_action', { action: { action: 'pause', player, navigation: 0, reading: 1 } }); }
    catch (e) { return { error: String(e?.message ?? e?.error ?? e) }; }
  }, playerId);
  await new Promise((r) => setTimeout(r, 500));
  receipt.steps.p28_pause_result = {
    seen: await site.evaluate(() => window.__vtoSeen.slice(-3)),
    paused: await site.evaluate(() => document.querySelector('video').paused),
  };
  receipt.steps.p28_play = await companion.evaluate(async (player) => {
    try { return await window.__TAURI_INTERNALS__.invoke('companion_action', { action: { action: 'play', player, navigation: 0, reading: 1 } }); }
    catch (e) { return { error: String(e?.message ?? e?.error ?? e) }; }
  }, playerId);
  await new Promise((r) => setTimeout(r, 500));
  receipt.steps.p28_play_result = {
    seen: await site.evaluate(() => window.__vtoSeen.slice(-3)),
    paused: await site.evaluate(() => document.querySelector('video').paused),
  };
  await new Promise((r) => setTimeout(r, 600));
  // A reloaded companion page is a new document: its counter restarts, and
  // the app clears the departed page's reading sessions. The direct P28
  // check's session may therefore not keep the page's own first press out.
  await companion.reload();
  await until(() => bodyText(companion), (t) => t.includes(cueText), 'companion band after the direct playback check');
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

  // P27 is bound to the page that invokes it: a report naming another page's
  // video — including a retire — is refused before the companion changes. (A
  // lecture page naming a YouTube player is the embedded form, which has its
  // own test in `src-tauri/src/companion.rs` because it needs no window here.)
  receipt.steps.foreign_report = await site.evaluate(async (generation) => {
    const attempt = async (action) => {
      try {
        await window.__TAURI_INTERNALS__.invoke('player_report', {
          report: {
            page_url: 'https://lectures.example.org/another-lecture', navigation: 0, player: 'forged01',
            playing: true, ad: false, cue_seq: 0, subtitle_version_digest: 'a'.repeat(64), ...(action ? { action } : {}),
          },
          account_generation: generation,
        });
        return 'allowed';
      } catch (e) {
        return { status: e?.status, error: e?.error };
      }
    };
    return { report: await attempt(null), retire: await attempt('retire') };
  }, status.generation);
  for (const [form, result] of Object.entries(receipt.steps.foreign_report)) {
    if (result === 'allowed' || result?.status !== 403) throw new Error(`a foreign ${form} was not refused: ${JSON.stringify(result)}`);
  }

  // A right-drag on the companion band: one paid request, paused player, reader.
  // The press is held while the native press claim completes, so a focus move
  // from that claim would cancel the drag here instead of after the release.
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; return v.play(); });
  await new Promise((r) => setTimeout(r, 300));
  receipt.steps.press_hold_ms = 1000;
  await drag(companion, 0, 4, 1000);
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
  // The reader stores a visual under its turn and block id: a later turn's
  // `v1` cannot overwrite this one.
  if (saved.visual_state?.['0:v1']?.step !== 2) throw new Error(`visual state not stored: ${JSON.stringify(saved.visual_state)}`);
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

  // Reloading the companion after its first reader is a new page document:
  // the replacement page's first drag must pause the player and open the
  // reader in the whole window, not in the band-sized webview the departed
  // page left. Its token and sequence are new; the native slot hands the mode
  // identity to the replacement and the unit suites reject the departed
  // page's delayed commands.
  await companion.reload();
  await until(() => bodyText(companion), (t) => t.includes(cueText), 'companion band after the reload');
  const reloadBand = {
    companion: await companion.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    site: await site.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    window: display('-Action', 'info', '-Title', '영상'),
  };
  receipt.steps.reload_band = reloadBand;
  if (reloadBand.companion.width >= reloadBand.site.width - 1) {
    throw new Error(`the reloaded companion was not in a band-sized webview: ${JSON.stringify(reloadBand)}`);
  }
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; return v.play(); });
  await new Promise((r) => setTimeout(r, 300));
  receipt.steps.reload_press_hold_ms = 1000;
  await drag(companion, 0, 4, 1000);
  await until(() => companion.evaluate(() => !!document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader opened by the reloaded page');
  await until(() => site.evaluate(() => document.querySelector('video').paused), (v) => v, 'player paused by the reloaded page');
  await until(() => bodyText(companion), (t) => t.includes('선택한 표현은 어텐션의 가중합을 가리킵니다.'), 'answer from the reloaded page');
  const afterReloadDrag = await counts();
  if (afterReloadDrag.calls !== 4) throw new Error(`the reloaded page's selection made the wrong number of calls: ${JSON.stringify(afterReloadDrag)}`);
  const reloadReader = {
    calls: afterReloadDrag,
    companion: await companion.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    site: await site.evaluate(() => ({ width: innerWidth, height: innerHeight })),
    window: display('-Action', 'info', '-Title', '영상'),
  };
  // The reader webview is placed over the whole site window: the companion
  // page now has the page's own viewport, and the OS shows two full-size
  // webview children instead of the site's page and the band.
  const fullWebviews = (info) => {
    const views = info.children.filter((c) => c.visible && c.class === 'WRY_WEBVIEW');
    return views.filter((c) => c.width >= Math.max(...views.map((v) => v.width)) - 3 && c.height >= Math.max(...views.map((v) => v.height)) - 3).length;
  };
  reloadBand.full_children = fullWebviews(reloadBand.window);
  reloadReader.full_children = fullWebviews(reloadReader.window);
  receipt.steps.reload_reader = reloadReader;
  if (Math.abs(reloadReader.companion.width - reloadReader.site.width) > 1 || Math.abs(reloadReader.companion.height - reloadReader.site.height) > 1) {
    throw new Error(`the reloaded page's reader stayed in a band-sized webview: ${JSON.stringify(reloadReader)}`);
  }
  if (reloadBand.full_children !== 1) throw new Error(`the reloaded band webview was not alone beside the page: ${JSON.stringify(reloadBand.window.children)}`);
  if (reloadReader.full_children < 2) throw new Error(`the reader webview did not take the whole window: ${JSON.stringify(reloadReader.window.children)}`);
  await shot(companion, 'after-companion-reload.png');
  await companion.getByRole('button', { name: '설명 닫기' }).click();
  await until(() => companion.evaluate(() => !document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader closed after the reload check');
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; return v.play(); });

  // Fullscreen: the overlay enters the player container fullscreen.
  await site.locator('[data-vto="fullscreen"]').click();
  await until(() => site.evaluate(() => !!document.fullscreenElement), (v) => v, 'fullscreen');
  await new Promise((r) => setTimeout(r, 800));
  receipt.steps.fullscreen = await site.evaluate(() => ({ width: innerWidth, height: innerHeight, video: document.querySelector('video').getBoundingClientRect().toJSON() }));
  receipt.steps.fullscreen_companion = await companion.evaluate(() => ({ width: innerWidth, height: innerHeight, band: document.querySelector('[data-feature="companion-subtitle"]')?.getBoundingClientRect().toJSON() }));
  await shot(companion, 'after-fullscreen-band.png');
  // The OS compositor's own image of the site window: the lecture and the
  // app-owned band together, not the companion webview's surface alone.
  receipt.steps.fullscreen_composite = await foregroundCapture(site, 'after-fullscreen-composite.png');
  // The image is the fullscreen player's window, not a cropped one: the OS
  // window contains the page area the fullscreen element fills.
  const full = receipt.steps.fullscreen_composite.window.bounds;
  if (full.width < receipt.steps.fullscreen.width - 1 || full.height < receipt.steps.fullscreen.height - 1) {
    throw new Error(`the fullscreen capture window ${JSON.stringify(full)} does not contain the fullscreen page ${JSON.stringify(receipt.steps.fullscreen)}`);
  }
  await site.locator('[data-vto="fullscreen"]').click();
  await until(() => site.evaluate(() => !document.fullscreenElement), (v) => v, 'fullscreen exit');

  // A device pixel ratio change keeps the band over the video.
  const session = await site.context().newCDPSession(site);
  await session.send('Emulation.setDeviceMetricsOverride', { width: 960, height: 540, deviceScaleFactor: 1.5, mobile: false });
  await new Promise((r) => setTimeout(r, 900));
  receipt.steps.dpr = await companion.evaluate(() => ({ width: innerWidth, height: innerHeight, band: document.querySelector('[data-feature="companion-subtitle"]')?.getBoundingClientRect().toJSON() }));
  await shot(companion, 'after-dpr-band.png');
  await session.send('Emulation.clearDeviceMetricsOverride');

  // Actual OS DPI, not a page emulation: raise the second monitor's real
  // per-monitor scale to 125%, then move the site window there. The window,
  // WebView2 and the companion all take the OS DPI; the desktop is restored.
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; return v.play(); });
  await new Promise((r) => setTimeout(r, 500));
  receipt.steps.dpi_probe_before = display('-Action', 'probe', '-Device', 'DISPLAY2');
  if (receipt.steps.dpi_probe_before.window_dpi !== 96 || receipt.steps.dpi_probe_before.scale_rel !== 0) {
    throw new Error(`DISPLAY2 was not at 100%: ${JSON.stringify(receipt.steps.dpi_probe_before)}`);
  }
  receipt.steps.dpi_scale = display('-Action', 'scale', '-Device', 'DISPLAY2', '-Rel', '1');
  await new Promise((r) => setTimeout(r, 1500));
  receipt.steps.dpi_probe_after = display('-Action', 'probe', '-Device', 'DISPLAY2');
  // The OS's own scale is the precondition; the site window's DPI and both
  // pages' devicePixelRatio below are the acceptance that the app followed it.
  if (receipt.steps.dpi_probe_after.scale_rel !== 1) throw new Error(`the OS scale did not change: ${JSON.stringify(receipt.steps.dpi_probe_after)}`);
  receipt.steps.dpi_move = display('-Action', 'move', '-Title', '영상', '-X', '2000', '-Y', '50');
  await until(() => site.evaluate(() => devicePixelRatio), (d) => Math.abs(d - 1.25) < 0.001, 'site devicePixelRatio 1.25 from the OS', 20_000);
  await new Promise((r) => setTimeout(r, 900));
  receipt.steps.dpi_site = await site.evaluate(() => ({
    dpr: devicePixelRatio, width: innerWidth, height: innerHeight,
    subtitle: document.querySelector('[data-vto="overlay"]')?.shadowRoot?.querySelector('[data-vto="subtitle"]')?.getBoundingClientRect().toJSON(),
  }));
  receipt.steps.dpi_companion = await companion.evaluate(() => ({
    dpr: devicePixelRatio, width: innerWidth, height: innerHeight,
    band: document.querySelector('[data-feature="companion-subtitle"]')?.getBoundingClientRect().toJSON(),
  }));
  const dpiWindow = display('-Action', 'info', '-Title', '영상');
  receipt.steps.dpi_window = { dpi: dpiWindow.dpi, bounds: dpiWindow.bounds, monitor: dpiWindow.monitor, children: dpiWindow.children };
  if (dpiWindow.dpi !== 120) throw new Error(`the site window did not take the OS DPI: ${dpiWindow.dpi}`);
  if (Math.abs(receipt.steps.dpi_companion.dpr - 1.25) > 0.001) throw new Error(`the companion did not take the OS DPI: ${receipt.steps.dpi_companion.dpr}`);
  const bandCss = receipt.steps.dpi_companion.band;
  const subtitleCss = receipt.steps.dpi_site.subtitle;
  if (!bandCss || !subtitleCss) throw new Error('no subtitle band at the OS DPI');
  // The companion band covers exactly the page's subtitle, in CSS pixels; the
  // OS renders both at 1.25 device pixels per CSS pixel.
  if (Math.abs(bandCss.width - subtitleCss.width) > 1 || Math.abs(bandCss.height - subtitleCss.height) > 1) {
    throw new Error(`band ${JSON.stringify(bandCss)} does not cover subtitle ${JSON.stringify(subtitleCss)}`);
  }
  const want = { width: Math.round(bandCss.width * 1.25), height: Math.round(bandCss.height * 1.25) };
  const child = dpiWindow.children.find((c) => Math.abs(c.width - want.width) <= 2 && Math.abs(c.height - want.height) <= 2);
  receipt.steps.dpi_band_physical = { want, child: child ?? null };
  receipt.steps.dpi_capture = await foregroundCapture(site, 'after-dpi-native.png');
  // Put the desktop back immediately, before later steps can fail.
  display('-Action', 'move', '-Title', '영상', '-X', '20', '-Y', '20');
  await until(() => site.evaluate(() => devicePixelRatio), (d) => Math.abs(d - 1) < 0.001, 'site DPR back to 1', 20_000);
  receipt.steps.dpi_scale_restore = display('-Action', 'scale', '-Device', 'DISPLAY2', '-Rel', '0');
  await new Promise((r) => setTimeout(r, 1200));
  receipt.steps.dpi_probe_restored = display('-Action', 'probe', '-Device', 'DISPLAY2');

  // Saved subtitles but no key: the settings recovery opens the app's screens
  // window and the companion keeps its reader document loaded for P27.
  await invoke(main, 'delete_api_key');
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; return v.play(); });
  await until(() => bodyText(companion), (t) => t.includes(cueText), 'companion band before the settings check');
  await drag(companion, 0, 4);
  await until(() => companion.evaluate(() => !!document.querySelector('[data-feature="explanation-settings"]')), (v) => v, 'settings recovery action');
  await companion.locator('[data-feature="explanation-settings"]').click();
  await until(() => main.evaluate(() => location.pathname), (p) => p === '/preferences', 'settings screen in the screens window', 10_000);
  receipt.steps.settings_recovery = {
    path: await main.evaluate(() => location.pathname),
    heading: await main.evaluate(() => document.body.innerText.includes('Gemini 개인키')),
    companion: await companion.evaluate(() => ({
      reader: !!document.querySelector('[data-feature="explanation-reader"]'),
      report: typeof window.vtoReport,
    })),
  };
  if (receipt.steps.settings_recovery.companion.reader !== true || receipt.steps.settings_recovery.companion.report !== 'function') {
    throw new Error(`the settings recovery unloaded the companion: ${JSON.stringify(receipt.steps.settings_recovery)}`);
  }
  await companion.getByRole('button', { name: '설명 닫기' }).click();
  await until(() => companion.evaluate(() => !document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader closed after the settings check');

  // An embedded player's grant is the person's answer in the app's own dialog,
  // not the page's request: the lecture page asks to show a stored YouTube
  // video. Declined, the report is refused; confirmed, the companion follows
  // that stored cue. The stored ready job makes the request free.
  const YT = 'https://www.youtube.com/watch?v=kCc8FmEb1nY';
  const YK = 'kCc8FmEb1nY';
  const EMBED_PROMPT = '자막 표시 확인'; // app.rs EMBED_PROMPT_TITLE
  const embedDigest = (await invoke(main, 'get_subtitles', { video_key: YK, account_generation: status.generation })).subtitle_version_digest;
  if (!embedDigest) throw new Error('the stored YouTube video has no served subtitles');
  await companion.evaluate(() => {
    window.__reports = [];
    const orig = window.vtoReport;
    window.vtoReport = (p) => { window.__reports.push(p); return orig(p); };
  });
  const askEmbed = () => site.evaluate(({ url, generation }) => {
    window.__vtoPrompt = null;
    window.__TAURI_INTERNALS__.invoke('create_job', { page_url: url, duration_ms: 3000, title: 'Attention (embedded)', account_generation: generation })
      .then((reply) => { window.__vtoPrompt = { reply }; })
      .catch((error) => { window.__vtoPrompt = { status: error?.status, error: error?.error }; });
  }, { url: YT, generation: status.generation });
  const answerPrompt = async (button, capture) => {
    const dialog = await until(() => display('-Action', 'dialog', '-Title', EMBED_PROMPT), (d) => d.found === true, 'embedded confirmation dialog', 20_000);
    const png = capture ? display('-Action', 'capture', '-Title', EMBED_PROMPT, '-Out', join(out, capture)) : null;
    return { dialog, png, click: display('-Action', 'dialog', '-Title', EMBED_PROMPT, '-Button', String(button)) };
  };
  const embedReport = () => site.evaluate(async ({ url, generation, digest }) => {
    try {
      const reply = await window.__TAURI_INTERNALS__.invoke('player_report', { report: {
        page_url: url, navigation: 9, player: 'embed01', playing: true, ad: false,
        cue_seq: 0, subtitle_version_digest: digest,
        video_rect: { left: 0, top: 0, width: innerWidth, height: innerHeight },
        subtitle_rect: { left: 0, top: innerHeight - 120, width: innerWidth, height: 60 },
        viewport: { width: innerWidth, height: innerHeight }, dpr: devicePixelRatio, font_px: 32,
      }, account_generation: generation });
      return { reply };
    } catch (error) { return { status: error?.status, error: error?.error }; }
  }, { url: YT, generation: status.generation, digest: embedDigest });

  await askEmbed();
  const declined = await answerPrompt(7, 'embedded-confirmation.png'); // IDNO
  receipt.steps.embedded_prompt_png = declined.png;
  const declinedJob = await until(() => site.evaluate(() => window.__vtoPrompt), (p) => !!p, 'declined create_job answer', 20_000);
  if (declinedJob.reply?.reused !== true) throw new Error(`the stored job was not reused: ${JSON.stringify(declinedJob)}`);
  const refused = await embedReport();
  if (refused?.status !== 403) throw new Error(`a declined prompt still allowed the report: ${JSON.stringify(refused)}`);
  await askEmbed();
  const confirmed = await answerPrompt(6); // IDYES
  const confirmedJob = await until(() => site.evaluate(() => window.__vtoPrompt), (p) => !!p, 'confirmed create_job answer', 20_000);
  if (confirmedJob.reply?.reused !== true) throw new Error(`the stored job was not reused: ${JSON.stringify(confirmedJob)}`);
  const followed = await embedReport();
  if (followed?.reply?.active !== true) throw new Error(`the confirmed report was refused: ${JSON.stringify(followed)}`);
  await until(() => companion.evaluate((key) => window.__reports.some((p) => p.video_key === key && p.cue_text === '어텐션만 있으면 됩니다.'), YK), (v) => v, 'confirmed embedded cue followed');
  receipt.steps.embedded_confirmation = {
    dialog: { declined: declined.dialog, confirmed: confirmed.dialog },
    reused: [declinedJob.reply.reused, confirmedJob.reply.reused],
    refused,
    followed,
    cues: await companion.evaluate((key) => window.__reports.filter((p) => p.video_key === key).map((p) => p.cue_text), YK),
  };

  // A reload is a new site document: the confirmation belonged to the old one.
  // The first cross-page report after it must be refused with no dialog, and
  // the reader's own history control is what asks the person again — no
  // create_job and no new translation behind it.
  await site.reload();
  await until(() => site.evaluate(() => document.readyState), (s) => s === 'complete', 'reloaded site document');
  const afterReload = await embedReport();
  if (afterReload?.status !== 403 || afterReload?.error !== 'wrong_page') {
    throw new Error(`a reloaded site document kept the confirmation: ${JSON.stringify(afterReload)}`);
  }
  await site.evaluate(({ url, generation, digest }) => {
    window.__vtoAction = null;
    window.__TAURI_INTERNALS__.invoke('player_report', { report: {
      page_url: url, navigation: 10, player: 'embed01', playing: true, ad: false,
      cue_seq: 0, subtitle_version_digest: digest,
      video_rect: { left: 0, top: 0, width: innerWidth, height: innerHeight },
      subtitle_rect: { left: 0, top: innerHeight - 120, width: innerWidth, height: 60 },
      viewport: { width: innerWidth, height: innerHeight }, dpr: devicePixelRatio, font_px: 32,
      action: 'open_history',
    }, account_generation: generation })
      .then((reply) => { window.__vtoAction = { reply }; })
      .catch((error) => { window.__vtoAction = { status: error?.status, error: error?.error }; });
  }, { url: YT, generation: status.generation, digest: embedDigest });
  const reopenDialog = await answerPrompt(6, 'embedded-reopen.png');
  const reopened = await until(() => site.evaluate(() => window.__vtoAction), (p) => !!p, 'history control answer', 20_000);
  if (reopened?.reply?.active !== true) throw new Error(`the history control did not reopen the reader: ${JSON.stringify(reopened)}`);
  const reopenedPayload = await until(() => companion.evaluate((key) => window.__reports.find((p) => p.video_key === key && p.action === 'open_history' && p.cue_text), YK), (v) => !!v, 'reopened reader in the companion');
  receipt.steps.embedded_reload = {
    after_reload: afterReload,
    reopen: {
      dialog: reopenDialog.dialog,
      png: reopenDialog.png,
      answer: reopened,
      payload: { action: reopenedPayload.action, cue_text: reopenedPayload.cue_text, cue_start_ms: reopenedPayload.cue_start_ms },
    },
  };

  // The create_job path asks again after another replacement, and Yes is
  // accepted; the stored ready job is reused, so the second answer is free too.
  await site.reload();
  await until(() => site.evaluate(() => document.readyState), (s) => s === 'complete', 'second reloaded site document');
  await askEmbed();
  const reasked = await answerPrompt(6, 'embedded-reconfirm.png');
  const reaskedJob = await until(() => site.evaluate(() => window.__vtoPrompt), (p) => !!p, 'create_job answer after reload', 20_000);
  if (reaskedJob.reply?.reused !== true) throw new Error(`the stored job was not reused after reload: ${JSON.stringify(reaskedJob)}`);
  const reaskedReport = await embedReport();
  if (reaskedReport?.reply?.active !== true) throw new Error(`the confirmed report after reload was refused: ${JSON.stringify(reaskedReport)}`);
  receipt.steps.embedded_reload.reasked = { dialog: reasked.dialog, png: reasked.png, reused: reaskedJob.reply.reused, report: reaskedReport };

  // The dialog-open-across-a-reload ordering has its own focused run:
  // late-confirmation.mjs, so this long flow never leaves a modal prompt behind.

  // Account retirement closes the reader and leaves the player paused. The
  // embedded flow left its history reader open; close it first, so the page's
  // opener starts the site player's own reading session instead of being
  // ignored as another player's report while the reader covers the video.
  if (await companion.evaluate(() => !!document.querySelector('[data-feature="explanation-reader"]'))) {
    await companion.getByRole('button', { name: '설명 닫기' }).click();
    await until(() => companion.evaluate(() => !document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader closed before the account check');
  }
  await site.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 0.2; v.play(); });
  await site.locator('[data-vto="explain"]').click();
  await until(() => companion.evaluate(() => !!document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader before account change');
  const signOutPlayer = await companion.evaluate((key) => {
    const report = window.__reports.filter((p) => p.video_key === key && p.player).at(-1);
    return report ? { player: report.player, navigation: report.navigation } : null;
  }, sha(pageUrl));
  if (!signOutPlayer) throw new Error('no accepted report to hold a Return for');
  // The reader's own press named the reading session this player is in; the
  // app logs every accepted playback with that session, and the controls below
  // repeat it, so the captured identity is the slot's own and the refusal
  // below can only be the retirement.
  const acceptedPause = () => {
    const path = join(out, 'app.err.log');
    if (!existsSync(path)) return null;
    const lines = readFileSync(path, 'utf8').split('\n').filter((line) => line.includes('companion playback '));
    for (let i = lines.length - 1; i >= 0; i--) {
      const found = /companion playback pause:([^:]+):(\d+) reading (\d+)/.exec(lines[i]);
      if (found && found[1] === signOutPlayer.player && Number(found[2]) === signOutPlayer.navigation && Number(found[3]) > 0) {
        return { player: found[1], navigation: Number(found[2]), reading: Number(found[3]) };
      }
    }
    return null;
  };
  const sessionPause = await until(acceptedPause, (v) => !!v, 'reader press pause accepted');
  receipt.steps.account_pause_session = sessionPause;
  // A pause for that player is delivered while the account is current. The
  // site document was reloaded, so the listener goes in again.
  await site.evaluate(() => {
    window.__vtoSeen = [];
    window.addEventListener('message', (e) => { if (e.data?.__vtoPlayback) window.__vtoSeen.push(e.data.__vtoPlayback); });
  });
  await companion.evaluate(async ({ player, navigation, reading }) => {
    try { return await window.__TAURI_INTERNALS__.invoke('companion_action', { action: { action: 'pause', player, navigation, reading } }); }
    catch (e) { return { error: String(e?.message ?? e?.error ?? e) }; }
  }, { ...signOutPlayer, reading: sessionPause.reading });
  await new Promise((r) => setTimeout(r, 600));
  receipt.steps.account_pause_control = await site.evaluate(() => window.__vtoSeen);
  if (!receipt.steps.account_pause_control.some((m) => m.action === 'pause' && m.player === signOutPlayer.player)) {
    throw new Error(`the captured player was not the slot's own: ${JSON.stringify({ signOutPlayer, seen: receipt.steps.account_pause_control })}`);
  }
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

  // The cached companion report belonged to the retired account: a ready
  // replay must not restore its cue, band or reader.
  receipt.steps.account_ready_replay = await companion.evaluate(async () => {
    const before = {
      reader: !!document.querySelector('[data-feature="explanation-reader"]'),
      band: !!document.querySelector('[data-feature="companion-subtitle"]'),
    };
    let reply;
    try {
      reply = await window.__TAURI_INTERNALS__.invoke('companion_action', { action: { action: 'ready' } });
    } catch (e) {
      reply = { error: String(e?.message ?? e?.error ?? e) };
    }
    await new Promise((r) => setTimeout(r, 800));
    return {
      before,
      reply,
      reader: !!document.querySelector('[data-feature="explanation-reader"]'),
      band: !!document.querySelector('[data-feature="companion-subtitle"]'),
      text: document.body.innerText.slice(0, 120),
    };
  });
  if (receipt.steps.account_ready_replay.reader || receipt.steps.account_ready_replay.band) {
    throw new Error(`the ready replay restored the retired account's state: ${JSON.stringify(receipt.steps.account_ready_replay)}`);
  }

  // A Return that was queued under the retired account must not start
  // playback: the P28 playback carries the account and companion document of
  // the reading session it belonged to, and the slot discards it after the
  // retirement. (The held-worker ordering is the focused companion test.)
  await site.evaluate(() => {
    window.__vtoSeen = [];
    window.addEventListener('message', (e) => { if (e.data?.__vtoPlayback) window.__vtoSeen.push(e.data.__vtoPlayback); });
  });
  const heldReply = await companion.evaluate(async ({ player, navigation, reading }) => {
    try {
      return await window.__TAURI_INTERNALS__.invoke('companion_action', { action: { action: 'play', player, navigation, reading } });
    } catch (e) {
      return { error: String(e?.message ?? e?.error ?? e) };
    }
  }, { ...signOutPlayer, reading: sessionPause.reading });
  await new Promise((r) => setTimeout(r, 900));
  receipt.steps.account_held_play = {
    sign_out_player: signOutPlayer,
    reply: heldReply,
    seen: await site.evaluate(() => window.__vtoSeen),
    paused: await site.evaluate(() => document.querySelector('video').paused),
  };
  if (!receipt.steps.account_held_play.paused) throw new Error(`a held Return resumed playback after the account retired: ${JSON.stringify(receipt.steps.account_held_play)}`);
  if (receipt.steps.account_held_play.seen.length) throw new Error(`a held Return reached the page: ${JSON.stringify(receipt.steps.account_held_play)}`);

  // Restart: the stored answer and visual state reopen with no model call.
  await browser.close();
  app.kill();
  // The killed instance's WebView2 browser serves the debugging endpoint for a
  // moment after its window is gone. Wait for it to go away, so the next
  // instance starts its own browser and this run attaches to that one.
  for (let i = 0; i < 75; i++) {
    try { await fetch(`http://127.0.0.1:${cdp}/json/version`); await new Promise((r) => setTimeout(r, 200)); } catch { break; }
  }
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
  if (afterRestart.calls !== 4) throw new Error(`restart made a model call: ${JSON.stringify(afterRestart)}`);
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
  // Never leave the user's second display on the acceptance scale.
  try { display('-Action', 'scale', '-Device', 'DISPLAY2', '-Rel', '0'); } catch { /* the display script may not be there */ }
  app.kill();
  server.kill();
}
