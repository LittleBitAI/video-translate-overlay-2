// The focused Windows acceptance for the round-7 load-finished ordering: the
// overlay starts at DOMContentLoaded, so a ready video can open its reader
// while a slow image still holds the page's load. The later Finished event may
// retire the previous document's companion, but not the reader the finished
// document opened during its own load.
//
// The fixture serves the page with one held image response; the script opens
// the reader over the band, releases the image, waits for the load to finish,
// and requires the reader to still be there with the app's log naming it.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { release } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [fixtureArg, cdpArg, outArg] = process.argv.slice(2);
if (!fixtureArg || !cdpArg || !outArg) throw new Error('usage: load-finished.mjs <fixture-port> <cdp-port> <out-dir>');
const fixture = Number(fixtureArg);
const cdp = Number(cdpArg);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const pageUrl = `http://127.0.0.1:${fixture}/saved.mp4`;
const profile = join(out, 'profile');
const exe = 'C:/vt/debug/video-translate-overlay.exe';
const key = 'AIza' + 'v'.repeat(35);
const cueText = '저장된 어텐션 자막입니다.';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const receipt = {
  fixture: 'loopback Gemini stand-in, one held image',
  page_url: pageUrl,
  os: release(),
  at: new Date().toISOString(),
  source: {
    head: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    dirty: git('status', '--porcelain', '--', 'src', 'src-tauri', 'tests', 'docs', 'scripts', 'package.json', 'package-lock.json', 'Cargo.toml', 'Cargo.lock', 'DESIGN.md', 'README.md').split('\n').filter(Boolean),
  },
  app: { path: exe, sha256: sha(readFileSync(exe)), bytes: readFileSync(exe).length },
  steps: {},
};
const save = () => writeFileSync(join(out, 'load-finished.json'), JSON.stringify(receipt, null, 2) + '\n');

if (!existsSync(join(profile, 'data', 'app.sqlite3'))) {
  execFileSync('python', ['docs/evidence/subtitle-explainer-reader/scripts/prepare.py', profile, String(fixture)], { stdio: 'inherit' });
}
const server = spawn(process.execPath, ['docs/evidence/subtitle-explainer-reader/scripts/server.mjs', String(fixture)], { stdio: ['ignore', 'inherit', 'inherit'] });
const env = {
  ...process.env,
  WIKI_NATIVE_PROFILE: join(profile, 'data'),
  WEBVIEW2_USER_DATA_FOLDER: join(profile, 'webview'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdp}`,
};
let app = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let appLog = '';
app.stderr.on('data', (chunk) => { appLog += chunk.toString(); });

async function up() {
  for (let i = 0; i < 150; i++) {
    try { await fetch(`http://127.0.0.1:${cdp}/json/version`); return; } catch { await sleep(200); }
  }
  throw new Error('WebView2 debugging listener did not start');
}
async function until(read, ok, label, ms = 30_000) {
  const end = Date.now() + ms;
  let last;
  do {
    try { last = await read(); if (ok(last)) return last; } catch (e) { last = e.message; }
    await sleep(250);
  } while (Date.now() < end);
  throw new Error(`${label}: last=${JSON.stringify(last)?.slice(0, 300)}`);
}
const shadow = (page, selector) => page.evaluate((selector) => {
  const host = document.querySelector('[data-vto="overlay"]');
  return host?.shadowRoot?.querySelector(selector) ? true : false;
}, selector);
const bodyText = (page) => page.evaluate(() => document.body.innerText);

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

let browser;
try {
  const slow = await until(() => fetch(`http://127.0.0.1:${fixture}/slow-mode`).then((r) => r.json()).catch(() => null), (v) => v?.slow === true, 'the fixture to hold an image');
  receipt.steps.slow = slow;
  await up();
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`, { noDefaults: true });
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const main = await until(() => pages().find((p) => /tauri\.localhost/.test(p.url()) && !p.url().includes('companion.html')), (p) => !!p, 'main page');
  const build = await main.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__ ?? null);
  receipt.build = build;
  if (build !== receipt.source.head) throw new Error(`binary build head ${build} is not source ${receipt.source.head}`);
  const invoke = (page, command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
  await invoke(main, 'put_api_key', { api_key: key });
  const status = await invoke(main, 'get_google_account');
  await invoke(main, 'browser_open', { url: pageUrl, account_generation: status.generation });
  const site = await until(() => pages().find((p) => p.url() === pageUrl), (p) => !!p, 'site page');
  receipt.steps.overlay = await until(() => shadow(site, '[data-vto="explain"]'), (v) => v, 'site overlay after DOMContentLoaded', 30_000);

  // The media runs while the image holds the load: the overlay can report a
  // cue and the reader can open before the page finishes.
  await site.evaluate(() => { const v = document.querySelector('video'); v.muted = true; v.playbackRate = 0.0625; v.currentTime = 0.2; return v.play(); });
  await until(() => site.evaluate(() => {
    const host = document.querySelector('[data-vto="overlay"]');
    const b = host?.shadowRoot?.querySelector('[data-vto="explain"]');
    return !!b && !b.disabled;
  }), (v) => v, 'cue under the clock');
  const companion = await until(() => pages().find((p) => p.url().includes('companion.html')), (p) => !!p, 'companion webview', 60_000);
  await until(() => bodyText(companion), (t) => t.includes(cueText), 'companion band text');
  receipt.steps.before_reader = {
    ready: await site.evaluate(() => document.readyState),
    pending: await fetch(`http://127.0.0.1:${fixture}/pending-slow`).then((r) => r.json()),
  };
  if (receipt.steps.before_reader.ready === 'complete' || receipt.steps.before_reader.pending.pending !== 1) {
    throw new Error(`the load was not held open while the reader opened: ${JSON.stringify(receipt.steps.before_reader)}`);
  }

  await drag(companion, 0, 4);
  await until(() => companion.evaluate(() => !!document.querySelector('[data-feature="explanation-reader"]')), (v) => v, 'reader opened during the load');
  receipt.steps.reader_opened = {
    ready: await site.evaluate(() => document.readyState),
    reader: true,
  };
  await companion.screenshot({ path: join(out, 'before-load-finished.png') });
  save();

  // Release the image: the load finishes and the app runs its Finished cleanup.
  receipt.steps.release = await fetch(`http://127.0.0.1:${fixture}/release-slow`).then((r) => r.json());
  await until(() => site.evaluate(() => document.readyState), (s) => s === 'complete', 'page load complete', 20_000);
  await sleep(1200);
  receipt.steps.after_load_finished = {
    ready: await site.evaluate(() => document.readyState),
    reader: await companion.evaluate(() => !!document.querySelector('[data-feature="explanation-reader"]')),
    text: (await bodyText(companion)).slice(0, 160),
  };
  if (!receipt.steps.after_load_finished.reader) throw new Error('the finished load dismissed the current document\'s reader');

  await until(() => appLog, (log) => log.includes('companion kept: the finished load belongs to the document that owns the reader'), 'the app to keep the finished load\'s reader', 10_000);
  receipt.steps.app_log = appLog.split('\n').filter((line) => line.includes('companion kept') || line.includes('companion retired') || line.includes('companion load')).slice(-4);
  await companion.screenshot({ path: join(out, 'after-load-finished.png') });
  save();
  console.log('PASS', JSON.stringify({ steps: Object.keys(receipt.steps) }));
} catch (error) {
  receipt.error = String(error?.stack ?? error);
  receipt.steps.app_log = appLog.split('\n').filter((line) => line.includes('companion kept') || line.includes('companion retired')).slice(-4);
  save();
  console.error('FAIL', error);
  process.exitCode = 1;
} finally {
  try { await browser?.close(); } catch { /* already gone */ }
  app.kill();
  server.kill();
}
