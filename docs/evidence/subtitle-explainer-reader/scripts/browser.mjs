// Browser captures and offline API evidence for the shared reader. It starts
// the built vto-web host with the existing stand-ins on a fresh data folder,
// creates the stand-in YouTube lecture, and drives the production screens with
// Playwright. No network, key or user profile is touched.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [portArg, outArg] = process.argv.slice(2);
const port = Number(portArg);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const data = join(out, 'vto-web-data');
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });
const base = `http://127.0.0.1:${port}`;
const YT = 'https://www.youtube.com/watch?v=kCc8FmEb1nY';
const receipt = { at: new Date().toISOString(), base, youtube: YT, checks: {} };
const sha = (data) => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
// Which source the binary under test was built from, and which tree it ran in.
receipt.source = {
  head: git('rev-parse', 'HEAD'),
  tree: git('rev-parse', 'HEAD^{tree}'),
  // Only the repository's source, test and document paths: the task host keeps
  // its own wiki notes in .wiki/, which are not part of this build.
  dirty: git('status', '--porcelain', '--', 'src', 'src-tauri', 'tests', 'docs', 'scripts', 'package.json', 'package-lock.json', 'Cargo.toml', 'Cargo.lock', 'DESIGN.md', 'README.md').split('\n').filter(Boolean),
};
receipt.executable = { path: './target/debug/vto-web.exe', sha256: sha(readFileSync('./target/debug/vto-web.exe')) };
// The embed the watch screen would load from YouTube, answered locally with the
// same postMessage protocol, so the capture never reaches the network.
const EMBED_STUB = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#000}</style><script>
let at = 1, playing = true, timer;
function send() {
  parent.postMessage(JSON.stringify({ event: 'infoDelivery', info: {
    duration: 13, currentTime: at, playerState: playing ? 1 : 2, videoData: { title: 'Attention, explained' },
  } }), '*');
}
addEventListener('message', (e) => {
  let m;
  try { m = JSON.parse(e.data); } catch { return; }
  if (m.event === 'listening') send();
  if (m.event === 'command' && m.func === 'pauseVideo') { playing = false; send(); }
  if (m.event === 'command' && m.func === 'playVideo') { playing = true; send(); }
});
timer = setInterval(() => { if (playing) at += 0.1; send(); }, 100);
send();
`;

const host = spawn('./target/debug/vto-web.exe', ['--stand-ins'], {
  env: { ...process.env, PORT: String(port), APP_DATA_DIR: data },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
host.stdout.on('data', (b) => { output += b; });
host.stderr.on('data', (b) => { output += b; });

const waitFor = async (read, ok, label, ms = 30_000) => {
  const end = Date.now() + ms;
  let last;
  do {
    try { last = await read(); if (ok(last)) return last; } catch (e) { last = e.message; }
    await new Promise((r) => setTimeout(r, 200));
  } while (Date.now() < end);
  throw new Error(`${label}: ${JSON.stringify(last)?.slice(0, 300)}`);
};
const call = async (method, path, body) => {
  const r = await fetch(`${base}${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  let parsed = null;
  try { parsed = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: parsed };
};

try {
  await waitFor(() => fetch(`${base}/`).then((r) => r.status), (s) => s === 200, 'vto-web up');
  // The running binary names the git revision it was built from: it must be
  // the source tree this receipt also hashes.
  receipt.build = (await call('GET', '/build')).body;
  if (receipt.build?.head !== receipt.source.head) throw new Error(`binary build head ${receipt.build?.head} is not source ${receipt.source.head}`);
  const stand = /stand-ins: .* at (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
  if (!stand) throw new Error('no stand-in base in the host log');
  receipt.stand_in = stand;
  const key = await call('PUT', '/settings/api-key', { api_key: 'AIzaSyStandInKey0123456789abcdefWXYZ' });
  receipt.checks.key = key;
  // The first open shows Google's gate; the second is the lecture itself.
  const gate = await call('POST', '/browser/open', { url: YT });
  const opened = await call('POST', '/browser/open', { url: YT });
  receipt.checks.open = { gate: gate.body, opened: opened.body };
  const created = await call('POST', '/jobs', { page_url: YT, media_url: null, title: 'Attention, explained', duration_ms: 13_000 });
  receipt.checks.created = created;
  const job = await waitFor(() => call('GET', `/jobs?page_url=${encodeURIComponent(YT)}`), (r) => r.status === 200 && r.body.stage === 'ready', 'ready job');
  const videoKey = job.body.video_key;
  const subs = await call('GET', `/videos/${videoKey}/subtitles`);
  receipt.checks.subtitles = { status: subs.status, error: subs.body?.error ?? null, cues: subs.body.cues?.length, digest: !!subs.body.subtitle_version_digest };
  receipt.checks.job = { video_key: videoKey, title: job.body.title, stage: job.body.stage };
  const library = await call('GET', '/library/data');
  receipt.checks.library = { status: library.status, videos: library.body.videos?.map((v) => ({ key: v.video_key, saved: v.saved })), legacy: library.body.legacy_available };
  if (!library.body.videos?.some((v) => v.video_key === videoKey && v.saved)) {
    receipt.checks.import = await call('POST', '/library/data', { action: { action: 'import_legacy', confirmed: true } });
    const again = await call('GET', '/library/data');
    receipt.checks.library_after_import = again.body.videos?.map((v) => ({ key: v.video_key === videoKey, saved: v.saved }));
  }

  const created2 = await call('POST', `/videos/${videoKey}/explanations`, {
    subtitle_version_digest: subs.body.subtitle_version_digest, cue_seq: 0, start_utf16: 0, end_utf16: 3, submission_id: 'browser-evidence-1',
  });
  receipt.checks.explanation_api = { status: created2.status, error: created2.body?.error ?? null, has_conversation: !!created2.body?.conversation, cost_krw: created2.body?.cost_krw };
  if (created2.status !== 200) throw new Error(`explanation API refused: ${JSON.stringify(created2.body)}`);
  const list = await call('GET', `/videos/${videoKey}/explanations`);
  receipt.checks.list = { status: list.status, conversations: list.body.conversations?.length };
  const read = await call('GET', `/explanations/${created2.body.conversation.id}`);
  receipt.checks.read = { status: read.status, turns: read.body.turns?.length, cost_krw: read.body.cost_krw };
  receipt.checks.read_counted_once = read.status === 200 && read.body.attempts?.length === 1;

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.route('https://www.youtube-nocookie.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: EMBED_STUB }));
    await page.goto(`${base}/`);
    await new Promise((r) => setTimeout(r, 800));
    receipt.checks.home = { url: page.url(), text: (await page.textContent('body'))?.slice(0, 500) };
    await page.getByRole('button', { name: '▶ 유튜브 영상 재생' }).click();
    await page.waitForSelector('iframe');
    await page.waitForFunction(() => document.querySelector('[data-feature="watch-subtitles"]')?.textContent === '어텐션만 있으면 됩니다.');
    await page.screenshot({ path: join(out, 'browser-1280-before.png') });
    await page.setViewportSize({ width: 384, height: 854 });
    await new Promise((r) => setTimeout(r, 400));
    await page.screenshot({ path: join(out, 'browser-384-before.png') });
    await page.setViewportSize({ width: 1280, height: 720 });
    await new Promise((r) => setTimeout(r, 400));
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    await page.getByRole('button', { name: '자막 설명' }).click();
    await new Promise((r) => setTimeout(r, 1000));
    receipt.checks.after_explain = await page.evaluate(() => {
      const el = document.querySelector('[data-feature="explanation-keyboard-selection"]');
      const r = el?.getBoundingClientRect();
      const s = el ? getComputedStyle(el) : null;
      return {
        reader: !!document.querySelector('[data-feature="explanation-reader"]'),
        keyboard: !!el,
        box: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
        display: s?.display, visibility: s?.visibility, opacity: s?.opacity,
        disabled: document.querySelector('[data-feature="explain-selection"]')?.disabled ?? null,
      };
    });
    receipt.checks.after_explain.errors = pageErrors;
    await page.screenshot({ path: join(out, 'debug-after-explain.png') });
    await page.waitForSelector('[data-feature="explanation-keyboard-selection"]');
    await page.evaluate(() => {
      const cue = document.querySelector('[data-feature="explanation-keyboard-selection"]');
      cue.focus();
      cue.selectionStart = 0;
      cue.selectionEnd = 3;
    });
    await page.getByRole('button', { name: '선택한 부분 설명' }).click();
    await page.waitForFunction(() => document.body.innerText.includes('선택한 표현은 어텐션의 가중합을 가리킵니다.'), null, { timeout: 15_000 });
    const next = page.locator('[data-feature="explanation-answer"] button', { hasText: '다음' });
    await next.waitFor({ state: 'visible', timeout: 15_000 });
    await next.click();
    await page.waitForFunction(() => document.body.innerText.includes('단계 2'), null, { timeout: 15_000 });
    await page.screenshot({ path: join(out, 'browser-1280-after.png') });
    await page.setViewportSize({ width: 384, height: 854 });
    await new Promise((r) => setTimeout(r, 400));
    await page.screenshot({ path: join(out, 'browser-384-sheet.png') });
    const handle = page.locator('[data-feature="explanation-reader"] button[aria-expanded]');
    await handle.click();
    await page.waitForFunction(() => document.querySelector('[data-feature="explanation-reader"] button[aria-expanded]')?.getAttribute('aria-expanded') === 'false');
    await page.screenshot({ path: join(out, 'browser-384-collapsed.png') });
    receipt.checks.browser = await page.evaluate(() => ({
      reader: !!document.querySelector('[data-feature="explanation-reader"]'),
      sheet: !!document.querySelector('[data-feature="explanation-reader"] button[aria-expanded]'),
      width: innerWidth,
      overflow: document.documentElement.scrollWidth > innerWidth,
      followUp: !!document.querySelector('[data-feature="explanation-follow-up"]'),
      visual: document.querySelector('[data-feature="explanation-answer"]')?.textContent?.includes('단계 2'),
      cost: document.querySelector('[data-feature="explanation-cost"]')?.textContent,
    }));
  } finally {
    await browser.close();
  }
  receipt.captures = Object.fromEntries(['browser-1280-before.png', 'browser-384-before.png', 'browser-1280-after.png', 'browser-384-sheet.png', 'browser-384-collapsed.png'].map((n) => [n, sha(readFileSync(join(out, n)))]));
  writeFileSync(join(out, 'browser-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log('PASS browser evidence', JSON.stringify(receipt.checks.browser));
} catch (error) {
  receipt.error = String(error?.stack ?? error);
  writeFileSync(join(out, 'browser-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.error('FAIL', error);
  process.exitCode = 1;
} finally {
  host.kill();
}
