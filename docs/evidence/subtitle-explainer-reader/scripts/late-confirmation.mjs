// The focused Windows acceptance for the round-6 ordering: the site document
// is reloaded while its app-owned confirmation dialog is still open, the
// dialog is then answered Yes, and the replacement document must still be
// refused — no grant may be recorded by an answer that belongs to a document
// which no longer exists.
//
// It runs beside collect.mjs against the same isolated profile fixture and
// writes late-confirmation.json, including the app's own log lines.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { release } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [fixtureArg, cdpArg, outArg] = process.argv.slice(2);
if (!fixtureArg || !cdpArg || !outArg) throw new Error('usage: late-confirmation.mjs <fixture-port> <cdp-port> <out-dir>');
const fixture = Number(fixtureArg);
const cdp = Number(cdpArg);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const pageUrl = `http://127.0.0.1:${fixture}/saved.mp4`;
const profile = join(out, 'profile');
const exe = 'C:/vt/debug/video-translate-overlay.exe';
const YT = 'https://www.youtube.com/watch?v=kCc8FmEb1nY';
const EMBED_PROMPT = '자막 표시 확인';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const receipt = {
  fixture: 'loopback Gemini stand-in',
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
const save = () => writeFileSync(join(out, 'late-confirmation.json'), JSON.stringify(receipt, null, 2) + '\n');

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
const display = (...args) => JSON.parse(execFileSync('pwsh', ['-NoProfile', '-File', 'docs/evidence/subtitle-explainer-reader/scripts/display.ps1', ...args], { encoding: 'utf8' }));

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

let browser;
try {
  await up();
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`, { noDefaults: true });
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const main = await until(() => pages().find((p) => /tauri\.localhost/.test(p.url()) && !p.url().includes('companion.html')), (p) => !!p, 'main page');
  const build = await main.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__ ?? null);
  receipt.build = build;
  if (build !== receipt.source.head) throw new Error(`binary build head ${build} is not source ${receipt.source.head}`);
  const invoke = (page, command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
  const status = await invoke(main, 'get_google_account');
  await invoke(main, 'browser_open', { url: pageUrl, account_generation: status.generation });
  const site = await until(() => pages().find((p) => p.url() === pageUrl), (p) => !!p, 'site page');
  const subs = await invoke(main, 'get_subtitles', { video_key: 'kCc8FmEb1nY', account_generation: status.generation });
  const digest = subs?.subtitle_version_digest;
  if (!digest) throw new Error(`no served YouTube subtitles: ${JSON.stringify(subs)}`);

  // The stored ready job makes the request free; the dialog is the price of the
  // embedded pair, answered by the person outside the page.
  await site.evaluate(({ url, generation }) => {
    window.__vtoLate = undefined;
    window.__vtoOldDocument = true;
    window.__TAURI_INTERNALS__.invoke('create_job', { page_url: url, duration_ms: 3000, title: 'Attention (embedded)', account_generation: generation }).catch(() => {});
  }, { url: YT, generation: status.generation });
  const pending = await until(() => display('-Action', 'dialog', '-Title', EMBED_PROMPT), (d) => d.found === true, 'confirmation dialog', 20_000);
  receipt.steps.pending_dialog = pending;
  save();

  // The navigation is what advances the document generation (Started); it is
  // started here and not awaited, because Playwright's navigation promise can
  // stay open while the app-owned modal owns the window. The replacement
  // document is recognised by the old marker disappearing, not by a timer.
  site.reload({ timeout: 20_000 }).catch(() => {});
  await sleep(2000);
  receipt.steps.answer = display('-Action', 'dialog', '-Title', EMBED_PROMPT, '-Button', '6'); // IDYES
  save();
  await until(async () => {
    try { return await site.evaluate(() => ({ ready: document.readyState, fresh: window.__vtoOldDocument === undefined })); } catch { return { ready: 'navigating', fresh: false }; }
  }, (s) => s.ready === 'complete' && s.fresh, 'replacement document', 20_000);
  await sleep(1000);
  receipt.steps.reload = { url: site.url(), ready: await site.evaluate(() => document.readyState) };

  // A report from the replacement document must be refused, and the app must
  // have recorded that the answer was discarded for the replaced document.
  await site.evaluate(({ url, generation, digest }) => {
    window.__TAURI_INTERNALS__.invoke('player_report', { report: {
      page_url: url, navigation: 9, player: 'embed01', playing: true, ad: false,
      cue_seq: 0, subtitle_version_digest: digest,
      video_rect: { left: 0, top: 0, width: innerWidth, height: innerHeight },
      subtitle_rect: { left: 0, top: innerHeight - 120, width: innerWidth, height: 60 },
      viewport: { width: innerWidth, height: innerHeight }, dpr: devicePixelRatio, font_px: 32,
    }, account_generation: generation })
      .then((reply) => { window.__vtoLate = { reply }; })
      .catch((error) => { window.__vtoLate = { status: error?.status, error: error?.error }; });
  }, { url: YT, generation: status.generation, digest });
  receipt.steps.extra_dialogs = [];
  const report = await until(async () => {
    const extra = display('-Action', 'dialog', '-Title', EMBED_PROMPT);
    if (extra.found) {
      // The deferred navigation re-delivers the page's pending ask for the
      // replacement document; declining it grants nothing and cannot approve
      // the video, and it must not hold the report command.
      receipt.steps.extra_dialogs.push(display('-Action', 'dialog', '-Title', EMBED_PROMPT, '-Button', '7')); // IDNO
      return undefined;
    }
    return site.evaluate(() => window.__vtoLate);
  }, (v) => v !== undefined, 'report after the late answer', 30_000);
  if (report?.status !== 403 || report?.error !== 'wrong_page') {
    throw new Error(`the replacement document inherited the late answer: ${JSON.stringify(report)}`);
  }
  receipt.steps.after_answer = report;
  save();

  await until(() => appLog, (log) => log.includes('embedded confirmation discarded'), 'the app to record the discarded answer', 10_000);
  receipt.steps.app_log = appLog.split('\n').filter((line) => line.includes('embedded confirmation')).slice(-4);
  save();
  console.log('PASS', JSON.stringify({ steps: Object.keys(receipt.steps) }));
} catch (error) {
  receipt.error = String(error?.stack ?? error);
  receipt.steps.app_log = appLog.split('\n').filter((line) => line.includes('embedded confirmation')).slice(-4);
  save();
  console.error('FAIL', error);
  process.exitCode = 1;
} finally {
  // Never leave the app's modal prompt open behind a failed step.
  try {
    const open = display('-Action', 'dialog', '-Title', EMBED_PROMPT);
    if (open.found) display('-Action', 'dialog', '-Title', EMBED_PROMPT, '-Button', '7'); // IDNO
  } catch { /* the script may not find it */ }
  try { await browser?.close(); } catch { /* already gone */ }
  app.kill();
  server.kill();
}
