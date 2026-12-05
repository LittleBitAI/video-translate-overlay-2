// The Android acceptance run for the shared subtitle reader.
//
// Drives the installed debug app on one adb device (the emulator or an actual
// Galaxy) through the app's own WebView debugging protocol, with a loopback
// fixture and Gemini stand-in: double-tap and phrase selection, the shared
// reader, the sandboxed demonstrations and their forced timeout, Back and
// Return, rotation, fullscreen, restart without model calls, a missing key
// and provider errors, and the site/companion isolation checks. Everything is
// loopback: no personal credential, no network host, no model call.
//
//   node docs/evidence/subtitle-explainer-reader/scripts/android.mjs \
//     <serial> <fixturePort> <cdpPort> <outDir> <apk> [label]
//
// The receipt distinguishes the actual device (model, release, build) from an
// emulator, and names the source head and the APK it installed.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [serial, fixtureArg, cdpArg, outArg, apkArg, labelArg] = process.argv.slice(2);
if (!serial || !fixtureArg || !cdpArg || !outArg || !apkArg) {
  console.error('usage: android.mjs <serial> <fixturePort> <cdpPort> <outDir> <apk> [label]');
  process.exit(2);
}
const fixture = Number(fixtureArg);
const cdp = Number(cdpArg);
const out = resolve(outArg);
const apk = resolve(apkArg);
const label = labelArg ?? 'android';
const pageUrl = `http://127.0.0.1:${fixture}/saved.mp4`;
const packageName = 'dev.vto.overlay';
const profileDir = join(out, 'profile');
mkdirSync(out, { recursive: true });
const sha = (data) => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
const adbRaw = (...args) => execFileSync('adb', ['-s', serial, ...args], { maxBuffer: 64 << 20 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const receipt = {
  kind: label,
  fixture: 'loopback lecture and Gemini stand-in',
  page_url: pageUrl,
  at: new Date().toISOString(),
  source: {
    head: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    dirty: git('status', '--porcelain', '--', 'src', 'src-tauri', 'tests', 'docs', 'scripts', 'package.json', 'package-lock.json', 'Cargo.toml', 'Cargo.lock', 'DESIGN.md', 'README.md')
      .split('\n').filter(Boolean),
  },
  apk: { path: apk, sha256: sha(readFileSync(apk)), bytes: readFileSync(apk).length },
  steps: {},
  captures: [],
};
const save = () => writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2));
const record = (name, detail) => { receipt.steps[name] = detail; save(); console.log(`[ok] ${name}: ${JSON.stringify(detail).slice(0, 300)}`); };
function fail(name, error) {
  restoreProfile();
  receipt.steps[name] = { ...(receipt.steps[name] ?? {}), error: String(error?.message ?? error).slice(0, 1200) };
  save();
  console.error(`[fail] ${name}: ${error?.message ?? error}`);
  process.exit(1);
}

// ---- device facts ---------------------------------------------------------
const prop = (name) => adb('shell', 'getprop', name).trim();
const device = {
  serial,
  model: prop('ro.product.model'),
  release: prop('ro.build.version.release'),
  sdk: Number(prop('ro.build.version.sdk')),
  abi: prop('ro.product.cpu.abi'),
  qemu: prop('ro.kernel.qemu') === '1' || serial.startsWith('emulator-'),
  screen: adb('shell', 'wm', 'size').trim(),
  density: adb('shell', 'wm', 'density').trim(),
};
device.kind = device.qemu ? 'emulator' : 'device';
receipt.device = device;

// ---- fixture and app data -------------------------------------------------
const state = () => fetch(`http://127.0.0.1:${fixture}/counts`).then((r) => r.json());
const setAnswers = (set) => fetch(`http://127.0.0.1:${fixture}/answers?set=${set}`).then((r) => r.json());
const nextError = (status) => fetch(`http://127.0.0.1:${fixture}/next-error?status=${status}`).then((r) => r.json());
const down = (on) => fetch(`http://127.0.0.1:${fixture}/down?on=${on ? 1 : 0}`).then((r) => r.json());

const server = spawn(process.execPath, ['docs/evidence/subtitle-explainer-reader/scripts/android-server.mjs', String(fixture)], { stdio: ['ignore', 'inherit', 'inherit'] });
const ready = async () => {
  for (let i = 0; i < 100; i++) {
    try { await state(); return; } catch { await sleep(100); }
  }
  throw new Error('fixture did not start');
};

function seedProfile() {
  if (!existsSync(join(profileDir, 'data', 'app.sqlite3'))) {
    execFileSync('python', ['docs/evidence/subtitle-explainer-reader/scripts/prepare.py', profileDir, String(fixture)], { stdio: 'inherit' });
  }
}

function installAndSeed() {
  adb('install', '-r', apk);
  // An actual phone keeps the person's own library, key and sign-in: only the
  // isolated verification profile is replaced. The runtime notice grant is
  // re-granted explicitly instead of clearing the package's data.
  adb('shell', `run-as ${packageName} sh -c 'rm -rf native-verification && mkdir -p native-verification && touch native-verification.enabled'`);
  if (device.sdk >= 33) adb('shell', 'pm', 'grant', packageName, 'android.permission.POST_NOTIFICATIONS');
  execFileSync('adb', ['-s', serial, 'push', join(profileDir, 'data', 'app.sqlite3'), '/data/local/tmp/vto-app.sqlite3']);
  execFileSync('adb', ['-s', serial, 'push', join(profileDir, 'data', 'gemini_base_url.txt'), '/data/local/tmp/vto-gemini.txt']);
  adb('shell', `run-as ${packageName} sh -c 'cp /data/local/tmp/vto-app.sqlite3 native-verification/app.sqlite3; cp /data/local/tmp/vto-gemini.txt native-verification/gemini_base_url.txt'`);
}

/** Leaves the phone on its normal profile: the next launch shows the person's
 *  own library and key again, not the fixture. */
function restoreProfile() {
  if (receipt.restored) return;
  try {
    adb('shell', `run-as ${packageName} sh -c 'rm -f native-verification.enabled'`);
    adb('shell', 'am', 'force-stop', packageName);
    receipt.restored = true;
    save();
  } catch { /* the device may already be gone */ }
}

function startApp() {
  adb('shell', 'am', 'force-stop', packageName);
  adb('shell', 'am', 'start', '-n', `${packageName}/.MainActivity`);
}

async function attach() {
  const pid = adb('shell', 'pidof', packageName).trim();
  if (!pid) throw new Error('app has no process');
  adb('forward', `tcp:${cdp}`, `localabstract:webview_devtools_remote_${pid}`);
  for (let i = 0; i < 100; i++) {
    try { await fetch(`http://127.0.0.1:${cdp}/json/version`); break; } catch { await sleep(150); }
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`, { noDefaults: true });
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  return { browser, pages, pid };
}

async function until(read, ok, name, ms = 20_000) {
  const end = Date.now() + ms;
  let last;
  do {
    try { last = await read(); if (ok(last)) return last; } catch (e) { last = `error: ${e.message}`; }
    await sleep(150);
  } while (Date.now() < end);
  throw new Error(`${name}: last=${JSON.stringify(last)?.slice(0, 500)}`);
}

const shot = async (name, target) => {
  const base = join(out, `${name}.png`);
  if (target) await target.screenshot({ path: base });
  const deviceShot = join(out, `${name}-device.png`);
  writeFileSync(deviceShot, adbRaw('exec-out', 'screencap', '-p'));
  receipt.captures.push(`${name}.png`, `${name}-device.png`);
  return { page: `${name}.png`, device: `${name}-device.png` };
};

let ctx;
const pages = () => ctx.pages();
const mainPage = () => until(() => pages().find((p) => /tauri\.localhost/.test(p.url())), (p) => !!p, 'main page');
const companionPage = () => until(() => pages().find((p) => p.url().includes('companion.html')), (p) => !!p, 'companion page', 30_000);
const sitePage = () => until(() => pages().find((p) => p.url() === pageUrl), (p) => !!p, 'site page');
const reader = (companion) => companion.evaluate(() => ({
  open: !!document.querySelector('[data-feature="explanation-reader"]'),
  terms: [...document.querySelectorAll('[data-feature="explanation-term"]')].map((t) => t.textContent),
  selection: document.querySelector('[data-feature="explanation-selection"]')?.textContent ?? null,
  sheet: document.querySelector('.vto-reader')?.classList.contains('sheet') ?? null,
  panel: document.querySelector('.vto-companion')?.classList.contains('panel') ?? false,
}));
const invoke = (page, command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });

/** Asks the app's own screen to open the fixture page. The command navigates
 *  the one window away, so the reply can be lost with the old document; the
 *  caller waits for the new site page instead. */
async function openPage(app) {
  const account = await invoke(app, 'get_google_account');
  await app.evaluate(({ url, generation }) => {
    try { window.__TAURI_INTERNALS__.invoke('browser_open', { url, account_generation: generation }).catch(() => {}); } catch { /* navigating */ }
  }, { url: pageUrl, generation: account.generation }).catch(() => {});
  return account.generation;
}

async function browserOpen() {
  const main = await mainPage();
  const generation = await openPage(main);
  const site = await sitePage();
  await until(() => site.evaluate(() => {
    const sub = document.querySelector('[data-vto="overlay"]')?.shadowRoot?.querySelector('[data-vto="subtitle"]');
    return sub?.textContent ?? null;
  }), (t) => !!t, 'overlay subtitle', 30_000);
  return { site, generation };
}

/** Android has one window: the app's own screen is reached through the
 *  companion's settings request, and main-only commands are invoked there. */
async function appScreens() {
  const companion = pages().find((p) => p.url().includes('companion.html'));
  if (!companion) throw new Error('no companion page to ask for the app screen');
  await companion.evaluate(() => window.__TAURI_INTERNALS__.invoke('open_preferences', {}));
  return until(async () => (await pages()).find((p) => /tauri\.localhost/.test(p.url()) && !p.url().includes('companion.html')), (p) => !!p, 'app screens', 20_000);
}

/** The device's own point for a page's CSS point. The app's window is the
 *  screen edge to edge; a landscape page swaps the physical size it maps
 *  into (the display is rotated, `wm size` still reports the physical one). */
function screenPoint(box) {
  const [, w, h] = /(\d+)x(\d+)/.exec(adb('shell', 'wm', 'size'));
  const [pw, ph] = [Number(w), Number(h)];
  const landscape = box.w > box.h;
  const screenW = landscape ? Math.max(pw, ph) : Math.min(pw, ph);
  const screenH = landscape ? Math.min(pw, ph) : Math.max(pw, ph);
  return [Math.round(box.x * screenW / box.w), Math.round(box.y * screenH / box.h)];
}

/** One touch on the device's own screen: Android delivers it, the page's own
 *  hit testing finds the target, and the player's gesture handling sees it. */
function touchTap(box) {
  const [x, y] = screenPoint(box);
  adb('shell', 'input', 'tap', String(x), String(y));
}

/** One page element's centre, after scrolling it into view, with the viewport
 *  it was measured in. */
function elementBox(page, selector, index = 0) {
  return page.evaluate(({ selector, index }) => {
    const el = document.querySelectorAll(selector)[index];
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: innerWidth, h: innerHeight };
  }, { selector, index });
}

/** The person's touch on one page control, through the device's input. */
async function tapElement(page, selector, index = 0, label = selector) {
  const box = await elementBox(page, selector, index);
  if (!box) throw new Error(`no ${label} to tap`);
  touchTap(box);
}

async function doubleTap(site) {
  // The person taps a displayed line: wait until the page shows one (a fresh
  // page may still be resolving its saved job when the step starts). An
  // earlier step may have played the 3-second fixture to its end, where no
  // cue is on screen; the person rewinds and looks again.
  const cueShown = () => site.evaluate(() => document.querySelector('[data-vto="overlay"]')?.shadowRoot?.querySelector('[data-vto="subtitle"]')?.textContent ?? '');
  const ensureCue = async () => {
    if (await cueShown()) return;
    await site.evaluate(() => {
      const v = document.querySelector('video');
      if (!v) return;
      v.muted = true;
      v.currentTime = 0.2;
      v.play().catch(() => {});
    });
    await until(cueShown, (t) => !!t, 'subtitle to tap', 30_000);
  };
  await ensureCue();
  const box = await site.evaluate(() => {
    const sub = document.querySelector('[data-vto="overlay"]')?.shadowRoot?.querySelector('[data-vto="subtitle"]');
    const r = sub.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: innerWidth, h: innerHeight };
  });
  // What the page's own window received, for the receipt: the device touches
  // must arrive as primary touch pointerdowns on the subtitle, close together.
  await site.evaluate(() => {
    window.__vtoTaps = [];
    if (window.__vtoTapHook) return;
    window.__vtoTapHook = true;
    window.__vtoTapToken = String(Math.round(performance.now()));
    const log = (kind) => (e) => window.__vtoTaps.push({
      t: Math.round(performance.now()), kind, type: e.pointerType ?? e.type, primary: e.isPrimary ?? null,
      x: Math.round(e.clientX), y: Math.round(e.clientY),
      path: e.composedPath().slice(0, 5).map((n) => n?.dataset?.vto ?? n?.tagName ?? String(n)),
    });
    addEventListener('pointerdown', log('pointerdown'), true);
    addEventListener('touchstart', log('touchstart'), true);
    addEventListener('click', log('click'), true);
  });
  const hit = await site.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el ? { tag: el.tagName, vto: el.dataset?.vto ?? null, cls: el.className?.toString?.().slice(0, 40) ?? null } : null;
  }, { x: box.x, y: box.y });
  const [x, y] = screenPoint(box);
  // One device touch first, so the receipt can tell "the page never saw the
  // touch" from "the two touches were too far apart for the reader's window".
  adb('shell', `input tap ${x} ${y}`);
  await sleep(600);
  const probe = await site.evaluate(() => ({
    token: window.__vtoTapToken ?? null, hook: !!window.__vtoTapHook,
    taps: window.__vtoTaps ?? null, now: Math.round(performance.now()),
  }));
  // Two device touches from one shell command: they stay inside the reader's
  // 320 ms window, and they are Android input, not DOM events. This exercises
  // input delivery, hit testing, pointer release and the player's gesture.
  const pair = async () => {
    // A running 3-second fixture can reach its end between the probe and the
    // pair; the line then leaves the place the two taps were aimed at, and the
    // page correctly drops the gesture. Rewind a running player so the cue
    // stays under the person's taps; a paused player is left alone, and one
    // that ran to its end gets its cue back before the taps.
    const playing = await site.evaluate(() => {
      const v = document.querySelector('video');
      return !!v && !v.paused;
    });
    if (playing) await site.evaluate(() => {
      const v = document.querySelector('video');
      if (v) v.currentTime = 0.2;
    });
    await ensureCue();
    await site.evaluate(() => { window.__vtoTaps = []; });
    adb('shell', `input tap ${x} ${y}; input tap ${x} ${y}`);
    await sleep(1_000);
    return site.evaluate(() => window.__vtoTaps ?? []);
  };
  const attempts = [];
  let taps = [];
  let opened = false;
  let companion = null;
  for (let attempt = 0; attempt < 3 && !opened; attempt++) {
    // A slow injection can start the second tap after the 320 ms window; the
    // person taps again. Stop as soon as the reader is up, before a further
    // tap could land on the reader's own surface.
    if (companion && await reader(companion).then((r) => r.open).catch(() => false)) { opened = true; break; }
    taps = await pair();
    attempts.push(taps);
    // The app makes the companion WebView when the open request first shows
    // it, so the page is looked for after the taps, never before them.
    try { companion = await companionPage(); } catch { companion = null; }
    if (!companion) continue;
    try {
      await until(() => reader(companion), (r) => r.open, 'reader open', 8_000);
      opened = true;
    } catch { /* tap again while the line is still there */ }
  }
  record('double-tap-input', { box, point: { x, y }, hit, probe, taps, attempts });
  if (!opened) {
    companion = await companionPage();
    await until(() => reader(companion), (r) => r.open, 'reader open', 10_000);
  }
  // The reader opened locally; let its pause and layout claim reach the app
  // before a Back press, which is the person's own pace in the real flow.
  await sleep(400);
  return companion;
}

async function closeByBack() {
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  const companion = pages().find((p) => p.url().includes('companion.html'));
  if (companion) await until(() => reader(companion), (r) => !r.open, 'reader closed by Back');
}

async function play(site) {
  await site.evaluate(() => { const v = document.querySelector('video'); v.muted = true; return v.play(); });
  await until(() => site.evaluate(() => !document.querySelector('video').paused), (v) => v === true, 'playing');
}

async function rotate(rotation) {
  adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0');
  adb('shell', 'settings', 'put', 'system', 'user_rotation', String(rotation));
}

const visual = (companion, id) => companion.evaluate((id) => {
  const root = document.querySelector(`[data-visual-id="${id}"]`);
  return root ? { text: root.textContent?.replace(/\s+/g, ' ').trim().slice(0, 200), activate: !!root.querySelector('button.vto-visual-activate') } : null;
}, id);

// ---- the run --------------------------------------------------------------
try {
  await ready();
  // The device reaches the host's fixture through adb's reverse tunnel: the
  // page and the stand-in are the same 127.0.0.1 address on both ends.
  adb('reverse', `tcp:${fixture}`, `tcp:${fixture}`);
  record('environment', { device: device.kind, model: device.model, release: device.release, sdk: device.sdk, reverse: `tcp:${fixture}` });
  seedProfile();
  installAndSeed();
  startApp();
  await sleep(5_000);
  ctx = await attach();
  let main = await mainPage();
  const buildHead = await main.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__);
  receipt.build_head = buildHead;
  record('build', { build_head: buildHead, source_head: receipt.source.head, agrees: buildHead === receipt.source.head });

  const account = await invoke(main, 'get_google_account');
  await invoke(main, 'put_api_key', { api_key: 'AIza' + 'v'.repeat(35) });
  record('account', { state: account.state, generation: account.generation, key_set: (await invoke(main, 'get_settings')).key_set });
} catch (e) {
  fail('setup', e);
}

try {
  // The key is removed on the app's own screen, before the site page replaces
  // it. The reader then meets P23's 428 and asks for the settings screen,
  // which navigates the one window while its own companion stays loaded.
  const app = await mainPage();
  await invoke(app, 'delete_api_key');
  const { site } = await browserOpen();
  const c = await doubleTap(site);
  await c.locator('[data-feature="explanation-term"]').first().click();
  const error = await until(() => c.evaluate(() => document.querySelector('[role="alert"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null), (t) => !!t, 'missing key error', 20_000);
  const settingsButton = c.locator('[data-feature="explanation-settings"]');
  if (!(await settingsButton.count())) throw new Error('no settings recovery button');
  await settingsButton.first().click();
  const settings = await until(async () => {
    const page = (await pages()).find((p) => /tauri\.localhost/.test(p.url()) && !p.url().includes('companion.html'));
    return page ? page.evaluate(() => ({ url: location.href, settings: document.body?.dataset?.vtoSettings === '1' })) : null;
  }, (s) => s?.settings === true, 'settings screen', 20_000);
  const stillLoaded = await c.evaluate(() => typeof window.vtoReport === 'function' && !!document.querySelector('[data-feature="explanation-reader"]'));
  if (!stillLoaded) throw new Error('the companion did not stay loaded while settings opened');
  record('missing-key', { error, recovery: true, settings, companion_loaded: stillLoaded });
  await shot('00-settings-over-reader', await mainPage());
  const app2 = await mainPage();
  await invoke(app2, 'put_api_key', { api_key: 'AIza' + 'v'.repeat(35) });
  await c.evaluate(() => window.vtoCompanionBack());
  await openPage(app2);
  await sitePage();
} catch (e) {
  fail('missing-key', e);
}

try {
  const site = await sitePage();
  await shot('01-before', site);
  record('page', { url: pageUrl, viewport: await site.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio })) });
} catch (e) {
  fail('page', e);
}

try {
  const site = await sitePage();
  // The companion page stays loaded for the activity's lifetime once the
  // missing-key step made it; a single tap must not open its reader or spend.
  const companion = pages().find((p) => p.url().includes('companion.html'));
  const calls = (await state()).calls;
  const box = await site.evaluate(() => {
    const sub = document.querySelector('[data-vto="overlay"]')?.shadowRoot?.querySelector('[data-vto="subtitle"]');
    const r = sub.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: innerWidth, h: innerHeight };
  });
  // One device touch on the line: the player may take it, the reader must not.
  touchTap(box);
  await sleep(800);
  const open = companion ? (await reader(companion)).open : false;
  const spent = (await state()).calls - calls;
  if (open) throw new Error('a single tap opened the reader');
  if (spent) throw new Error('a single tap spent');
  record('single-tap', { reader_after_single_tap: false, calls_after_single_tap: spent });
} catch (e) {
  fail('single-tap', e);
}

let companion;
try {
  const site = await sitePage();
  companion = await doubleTap(site);
  const r = await reader(companion);
  const paused = await until(() => site.evaluate(() => document.querySelector('video').paused), (v) => v === true, 'paused');
  if (!r.terms.length) throw new Error('the frozen cue has no term targets');
  record('double-tap', { ...r, paused });
  await shot('02-reader-portrait', companion);
} catch (e) {
  fail('double-tap', e);
}

try {
  const site = await sitePage();
  let count = (await state()).calls;
  // A device touch on the frozen term: the reader's own target, not a DOM click.
  await tapElement(companion, '[data-feature="explanation-term"]', 0, 'explanation term');
  await until(async () => (await state()).calls, (n) => n === count + 1, 'one paid term call');
  const c = await companionPage();
  const demos = {};
  // One visual runs at a time (its state survives the switch): activate and
  // drive each demonstration in turn, through its own trusted controls.
  const activateDemo = async (id, control) => {
    await until(() => visual(c, id), (v) => !!v, `${id} visual`);
    const activate = c.locator(`[data-visual-id="${id}"] button.vto-visual-activate`);
    if (await activate.count()) await activate.first().click();
    // The program runs in its worker; its own control appears with its view.
    await until(() => c.evaluate(({ id, control }) => !!document.querySelector(`[data-visual-id="${id}"] ${control}`), { id, control }), (v) => v === true, `${id} running`);
    const running = await visual(c, id);
    demos[id] = running;
    return running.text;
  };
  const processBefore = await activateDemo('process', 'button[aria-label="다음 단계"]');
  await c.locator('[data-visual-id="process"] button[aria-label="다음 단계"]').first().click();
  const processAfter = await until(() => visual(c, 'process'), (v) => v.text !== processBefore, 'process step');
  const softmaxBefore = await activateDemo('softmax', 'input[type="range"]');
  await c.evaluate(() => {
    const range = document.querySelector('[data-visual-id="softmax"] input[type="range"]');
    range.value = '5';
    range.dispatchEvent(new Event('input', { bubbles: true }));
    range.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const softmaxAfter = await until(() => visual(c, 'softmax'), (v) => v.text !== softmaxBefore, 'softmax state');
  const gradientBefore = await activateDemo('gradient', 'button[aria-label="한 걸음"]');
  await c.locator('[data-visual-id="gradient"] button[aria-label="한 걸음"]').first().click();
  const gradientAfter = await until(() => visual(c, 'gradient'), (v) => v.text !== gradientBefore, 'gradient step');
  record('three-demonstrations', { calls: (await state()).calls, demos, process_after: processAfter.text, softmax_before: softmaxBefore, softmax_after: softmaxAfter, gradient_after: gradientAfter.text });
  await shot('03-reader-three-demos', c);
} catch (e) {
  fail('three-demonstrations', e);
}

try {
  // The follow-up field: a real touch on the screen raises the system
  // keyboard over the sheet, typing reaches the focused field, and the send
  // control stays reachable (adjustResize) and spends exactly once.
  const c = companion;
  const before = (await state()).calls;
  const field = c.locator('[data-feature="explanation-follow-up"]');
  if (!(await field.count())) throw new Error('no follow-up field');
  await field.scrollIntoViewIfNeeded();
  const box = await c.evaluate(() => {
    const el = document.querySelector('[data-feature="explanation-follow-up"]');
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: innerWidth, h: innerHeight };
  });
  const screen = /(\d+)x(\d+)/.exec(adb('shell', 'wm', 'size'));
  adb('shell', 'input', 'tap', String(Math.round(box.x * Number(screen[1]) / box.w)), String(Math.round(box.y * Number(screen[2]) / box.h)));
  await sleep(800);
  const ime = adb('shell', 'dumpsys', 'input_method').includes('mInputShown=true');
  adb('shell', 'input', 'text', 'why');
  const typed = await until(() => c.evaluate(() => document.querySelector('[data-feature="explanation-follow-up"]')?.value ?? ''), (v) => v.length > 0, 'typing in the follow-up', 10_000);
  const layout = await c.evaluate(() => {
    const b = document.querySelector('[data-feature="explanation-send"]').getBoundingClientRect();
    return { inner_h: innerHeight, visual_h: window.visualViewport?.height ?? null, send_top: Math.round(b.top), send_bottom: Math.round(b.bottom) };
  });
  await shot('03b-reader-keyboard', c);
  const sendVisible = await c.locator('[data-feature="explanation-send"]').isVisible();
  if (!sendVisible) throw new Error('the keyboard hid the send control');
  await c.locator('[data-feature="explanation-send"]').click();
  await until(async () => (await state()).calls, (n) => n === before + 1, 'one follow-up call');
  const answer = await until(() => c.evaluate(() => [...document.querySelectorAll('[data-feature="explanation-answer"]')].map((n) => n.textContent).join(' ')), (t) => t.includes('가중치의 합'), 'follow-up answer', 20_000);
  record('follow-up', { ime_shown: ime, typed, send_visible: sendVisible, layout, calls: (await state()).calls });
  await shot('03b-reader-follow-up', c);
} catch (e) {
  fail('follow-up', e);
}

try {
  const site = await sitePage();
  const before = (await state()).calls;
  await closeByBack();
  const paused = await site.evaluate(() => document.querySelector('video').paused);
  const c = await doubleTap(site);
  await c.locator('[data-feature="explanation-phrase-mode"]').click();
  // The range endpoints are picked with two device touches on the frozen
  // terms: the person's own gesture, through Android's input delivery.
  await tapElement(c, '[data-feature="explanation-term"]', 0, 'first phrase term');
  await tapElement(c, '[data-feature="explanation-term"]', 2, 'last phrase term');
  if ((await state()).calls !== before) throw new Error('picking a phrase spent');
  await c.locator('[data-feature="explanation-explain-phrase"]').click();
  await until(async () => (await state()).calls, (n) => n === before + 1, 'one phrase call');
  const r = await reader(c);
  record('phrase', { paused_after_back: paused, selection: r.selection, calls: (await state()).calls });
  await shot('04-reader-phrase', c);
} catch (e) {
  fail('phrase', e);
}

try {
  await setAnswers('timeout');
  await closeByBack();
  const site = await sitePage();
  const c = await doubleTap(site);
  const start = Date.now();
  await tapElement(c, '[data-feature="explanation-term"]', 0, 'timeout explanation term');
  await until(() => c.evaluate(() => [...document.querySelectorAll('[role="alert"], p, figcaption')].map((n) => n.textContent).join(' ').includes('시각 자료를 표시하지 못했습니다')), (v) => v === true, 'visual fallback', 15_000);
  const elapsed = Date.now() - start;
  // The reader's trusted control still responds after the forced timeout.
  await c.locator('[aria-label="설명 닫기"]').click();
  await until(() => reader(c), (r) => !r.open, 'trusted close after timeout', 5_000);
  record('visual-timeout', { fallback: true, elapsed_ms: elapsed, trusted_close: true });
  await shot('05-timeout-closed', site);
} catch (e) {
  fail('visual-timeout', e);
}

try {
  await setAnswers('plain');
  const site = await sitePage();
  await play(site);
  const c = await doubleTap(site);
  await tapElement(c, '[data-feature="explanation-return"]', 0, 'return control');
  const resumed = await until(() => site.evaluate(() => !document.querySelector('video').paused), (v) => v === true, 'resume after Return');
  await doubleTap(site);
  await closeByBack();
  await sleep(800);
  const paused = await site.evaluate(() => document.querySelector('video').paused);
  record('return-and-back', { resumed, paused_after_back: paused });
} catch (e) {
  fail('return-and-back', e);
}

try {
  // Backgrounding the app and returning to it keeps the same document, so the
  // open reader must still show its frozen cue and playback must stay paused.
  const site = await sitePage();
  await play(site);
  const c = await doubleTap(site);
  const before = await reader(c);
  adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
  await sleep(1500);
  adb('shell', 'am', 'start', '-n', `${packageName}/.MainActivity`);
  await sleep(2500);
  const after = await reader(c);
  const paused = await site.evaluate(() => document.querySelector('video').paused);
  if (!after.open) throw new Error('the reader did not survive background/foreground');
  if (!paused) throw new Error('playback resumed across background/foreground');
  await closeByBack();
  record('background', { open_before: before.open, open_after: after.open, paused_after_resume: paused });
} catch (e) {
  fail('background', e);
}

try {
  // The page swaps its <video> for a new element while the reader is open.
  // The old overlay retires with its player, and the app accepts that
  // retirement only for the player the slot shows, so the reader bound to the
  // replaced player is stale UI and closes; the replacement cannot inherit
  // its pause or Return. The replacement then takes the slot while the reader
  // is closed, and a fresh selection pauses and resumes it.
  const site = await sitePage();
  const c = await doubleTap(site);
  const before = await reader(c);
  if (!before.open) throw new Error('the reader did not open on the player to replace');
  await site.evaluate(() => {
    const old = document.querySelector('video');
    old.replaceWith(old.cloneNode(false));
  });
  const retired = await until(() => reader(c), (r) => !r.open, 'the replaced player\'s reader retired');
  await play(site);
  const c2 = await doubleTap(site);
  const paused = await until(() => site.evaluate(() => document.querySelector('video').paused), (v) => v === true, 'paused on the replacement');
  await c2.locator('[data-feature="explanation-return"]').click();
  const resumed = await until(() => site.evaluate(() => !document.querySelector('video').paused), (v) => v === true, 'resume of the replacement player');
  record('player-replacement', { old_reader_retired: !retired.open, paused, resumed });
} catch (e) {
  fail('player-replacement', e);
}

try {
  const site = await sitePage();
  await site.evaluate(() => document.querySelector('video').pause());
  const c = await doubleTap(site);
  const portrait = await reader(c);
  await rotate(1);
  const landscape = await until(() => reader(c), (r) => !r.sheet, 'side panel after rotation');
  const sameSelection = landscape.selection === portrait.selection;
  await rotate(0);
  const back = await until(() => reader(c), (r) => r.sheet === true, 'sheet after rotation back');
  const stillOpen = back.open;
  if (!sameSelection) throw new Error('the frozen selection changed across rotation');
  record('rotation', { portrait_sheet: portrait.sheet, landscape_sheet: landscape.sheet, selection_kept: sameSelection, open_after: stillOpen });
  await shot('06-reader-landscape', c);
  await closeByBack();
} catch (e) {
  fail('rotation', e);
}

try {
  const site = await sitePage();
  await site.locator('[data-vto="fullscreen"]').click();
  await until(() => site.evaluate(() => !!document.fullscreenElement), (v) => v === true, 'fullscreen');
  await until(() => site.evaluate(() => innerWidth > innerHeight), (v) => v === true, 'landscape fullscreen');
  const c = await doubleTap(site);
  const layout = await until(() => reader(c), (r) => r.open, 'reader over fullscreen');
  const paused = await until(() => site.evaluate(() => document.querySelector('video').paused), (v) => v === true, 'paused in fullscreen');
  await shot('07-reader-fullscreen', c);
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await until(() => reader(c), (r) => !r.open, 'reader closed by Back over fullscreen');
  const stillFull = await site.evaluate(() => !!document.fullscreenElement);
  const pausedAfter = await site.evaluate(() => document.querySelector('video').paused);
  if (!stillFull) throw new Error('the first Back left fullscreen');
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await until(() => site.evaluate(() => !document.fullscreenElement), (v) => v === true, 'fullscreen exited by second Back');
  record('fullscreen', { side_panel: layout.sheet === false, paused, reader_closed_first: true, still_fullscreen: stillFull, paused_after_back: pausedAfter });
} catch (e) {
  fail('fullscreen', e);
}

try {
  // The person restarts the app with the model unreachable. The conversation
  // they explained before the restart — its follow-up and the demonstration
  // state they left — must reopen from this device without a call. Its title
  // shows two turns (the explanation and the follow-up); the later steps made
  // one-turn conversations.
  const followedUp = '질문 2개';
  const historyOf = async (site) => {
    const shown = await site.evaluate(() => {
      const button = document.querySelector('[data-vto="overlay"]')?.shadowRoot?.querySelector('[data-vto="history"]');
      button?.click();
      return !!button;
    });
    if (!shown) throw new Error('no history control');
    const c = await companionPage();
    await until(() => c.evaluate(() => document.querySelectorAll('[data-feature="explanation-history-entry"]').length), (n) => n > 0, 'history entries');
    const entries = await c.evaluate(() => [...document.querySelectorAll('[data-feature="explanation-history-entry"]')].map((e) => e.textContent?.replace(/\s+/g, ' ').trim()));
    return { c, entries };
  };
  const site = await sitePage();
  const first = await historyOf(site);
  const stored = first.entries.findIndex((t) => t.includes(followedUp));
  if (stored < 0) throw new Error(`no followed-up conversation before the restart: ${JSON.stringify(first.entries)}`);
  await closeByBack();
  const callsBefore = (await state()).calls;
  await down(true);
  startApp();
  await sleep(5_000);
  ctx = await attach();
  const site2 = await browserOpen();
  const second = await historyOf(site2.site);
  const index = second.entries.findIndex((t) => t.includes(followedUp));
  if (index < 0) throw new Error(`the followed-up conversation is gone after the restart: ${JSON.stringify(second.entries)}`);
  // A device touch on the stored conversation, through the history list.
  await tapElement(second.c, '[data-feature="explanation-history-entry"]', index, 'stored conversation');
  await until(() => second.c.evaluate(() => !!document.querySelector('[data-feature="explanation-answer"]')), (v) => v === true, 'pre-restart answer reopened');
  const answer = await second.c.evaluate(() => [...document.querySelectorAll('[data-feature="explanation-answer"]')].map((n) => n.textContent).join(' '));
  if (!answer.includes('가중치의 합')) throw new Error('the stored follow-up did not reopen');
  // The stored demonstration state is applied when the visual opens again.
  // This is the reader's own activation control, not one of the subtitle
  // gestures, so it is clicked through the page rather than a device touch.
  const activate = second.c.locator('[data-visual-id="softmax"] button.vto-visual-activate');
  await until(() => activate.count(), (n) => n > 0, 'stored softmax activation');
  const beforeActivate = await second.c.evaluate(() => {
    const sheet = document.querySelector('.vto-reader.sheet');
    const button = document.querySelector('[data-visual-id="softmax"] button.vto-visual-activate');
    const rect = button?.getBoundingClientRect();
    return {
      sheet_collapsed: !!sheet?.classList.contains('collapsed'),
      button: rect ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : null,
    };
  });
  await activate.first().click();
  const softmax = await until(() => visual(second.c, 'softmax'), (v) => !!v && v.text.includes('온도 5.0'), 'saved softmax state');
  if ((await state()).calls !== callsBefore) throw new Error('reopening the stored conversation called the model');
  await down(false);
  record('restart-and-history', { calls: callsBefore, entries_before: first.entries.length, entries_after: second.entries.length, history_spent: false, followed_up: true, before_activate: beforeActivate, softmax: softmax.text.slice(0, 120) });
  await shot('08-history-after-restart', second.c);
  await closeByBack();
} catch (e) {
  down(false).catch(() => {});
  fail('restart-and-history', e);
}

try {
  await nextError(500);
  const site = await sitePage();
  const c = await doubleTap(site);
  await tapElement(c, '[data-feature="explanation-term"]', 0, 'provider-error term');
  const error = await until(() => c.evaluate(() => document.querySelector('[role="alert"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? null), (t) => !!t, 'provider error', 20_000);
  record('provider-error', { error });
  await shot('10-provider-error', c);
  await closeByBack();
} catch (e) {
  fail('provider-error', e);
}

try {
  const site = await sitePage();
  const isolation = await site.evaluate(async () => {
    const out = { bridge: typeof window.vtoBridge };
    try { await window.__TAURI_INTERNALS__.invoke('video_explanations', { video_key: 'x', explanation_action: 'get' }); out.site_spend = 'allowed'; }
    catch (e) { out.site_spend = String(e?.message ?? e).slice(0, 200); }
    const frame = document.createElement('iframe');
    frame.src = 'about:blank';
    document.body.append(frame);
    await new Promise((r) => setTimeout(r, 300));
    try { out.frame_bridge = typeof frame.contentWindow.vtoBridge; } catch { out.frame_bridge = 'cross-origin'; }
    try { out.frame_ipc = typeof frame.contentWindow.__TAURI_INTERNALS__; } catch { out.frame_ipc = 'cross-origin'; }
    frame.remove();
    return out;
  });
  const c = await doubleTap(site);
  const companionIsolation = await c.evaluate(async () => {
    const out = {};
    try { await window.__TAURI_INTERNALS__.invoke('put_api_key', { api_key: 'x' }); out.key_write = 'allowed'; }
    catch (e) { out.key_write = String(e?.message ?? e).slice(0, 200); }
    try { const r = await fetch('https://example.com/'); out.network = `status ${r.status}`; }
    catch (e) { out.network = `blocked: ${String(e?.message ?? e).slice(0, 120)}`; }
    return out;
  });
  record('isolation', { site: isolation, companion: companionIsolation });
  await closeByBack();
} catch (e) {
  fail('isolation', e);
}

try {
  const site = await sitePage();
  const c = await doubleTap(site);
  const app = await appScreens();
  const status = await invoke(app, 'google_sign_out', { generation: (await invoke(app, 'get_google_account')).generation });
  const closed = await until(() => reader(c), (r) => !r.open, 'reader retired by the account change', 10_000);
  record('account-change', { status, reader_closed: closed });
  // A fresh page for the account now in use.
  await openPage(app);
  await sitePage();
} catch (e) {
  fail('account-change', e);
}

try {
  const site = await sitePage();
  // The overlay learns the current account ticket from a 409 and retries once;
  // this direct call does the same after the account change above.
  const key = await site.evaluate(async () => {
    const call = (args) => window.__TAURI_INTERNALS__.invoke('get_job', args);
    try { return (await call({ page_url: location.href })).video_key; }
    catch (e) {
      if (e?.error === 'account_required' && Number.isSafeInteger(e.account_generation)) {
        return (await call({ page_url: location.href, account_generation: e.account_generation })).video_key;
      }
      throw e;
    }
  });
  const c = await doubleTap(site);
  const app = await appScreens();
  const generation = (await invoke(app, 'get_google_account')).generation;
  await invoke(app, 'library_action', { action: { action: 'delete_video', video_key: key, title: 'Saved attention', confirmed: true }, account_generation: generation });
  const closed = await until(() => reader(c), (r) => !r.open, 'reader retired by the deletion', 10_000);
  // Reopening the deleted video's page has no cue left to show. The overlay
  // must exist before its empty line means anything.
  await openPage(app);
  const site2 = await sitePage();
  await until(() => site2.evaluate(() => !!document.querySelector('[data-vto="overlay"]')?.shadowRoot?.querySelector('[data-vto="subtitle"]')), (v) => v === true, 'overlay after deletion', 15_000);
  const cue = await until(() => site2.evaluate(() => document.querySelector('[data-vto="overlay"]')?.shadowRoot?.querySelector('[data-vto="subtitle"]')?.textContent ?? ''), (t) => t === '', 'no cue after deletion', 15_000);
  record('video-deletion', { reader_closed: closed, cue_after_reopen: cue, video_key: key });
} catch (e) {
  fail('video-deletion', e);
}

restoreProfile();
receipt.finished = new Date().toISOString();
receipt.limits = [
  'The model replies, usage and costs are the loopback stand-in’s; they show the interface, not model quality or billing.',
  'CDP captures show one WebView’s surface; the -device.png captures are the device’s own screen.',
  'The physical device’s gestures were not transcribed; adb KEYCODE_BACK is the system Back event.',
];
save();
server.kill();
console.log(`receipt: ${join(out, 'receipt.json')}`);
process.exit(0);
