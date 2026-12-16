// Browser evidence against the real loopback API and its own stand-in services.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import { createServer } from 'node:net';
import { resolve, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright';
import seed from '../../e2e/seed.json' with { type: 'json' };
import { assertCleanApplication, assertSameInputs, digest, sourceSnapshot } from './sync-evidence.mjs';

const git = args => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
const revision = git(['rev-parse', 'HEAD']);
const captureRoot = 'docs/evidence/playlist-recommendations/shots';
if (process.argv[2] === '--audit') {
  const receipt = JSON.parse(await readFile(process.argv[3] ?? 'docs/evidence/playlist-recommendations/receipts/browser.json', 'utf8'));
  assertSameInputs(receipt.application, sourceSnapshot(revision));
  assertSameInputs(receipt.collector, sourceSnapshot(revision, receipt.collector.files.map(([name]) => name)));
  assert.equal(receipt.build.head, receipt.revision);
  assert.equal(receipt.environment.provider, 'isolated loopback stand-ins');
  assert(receipt.observations.length > 0);
  for (const row of receipt.observations) assert.deepEqual(row.actual, row.expected, row.name);
  for (const view of receipt.measurements) {
    assert.match(view.file, /^(1280x720|384x854)-(button|running|result-cards|fewer-than-ten|missing-key)\.png$/);
    assert.equal(digest(await readFile(join(captureRoot, view.file))), view.sha256);
  }
  assert.equal(receipt.measurements.length, 10);
  console.log(`Recommendation API/browser receipt matches ${revision}: ${receipt.observations.length} assertions and 10 captures.`);
  process.exit(0);
}

assertCleanApplication();
const collectorPaths = git(['ls-files', '-z', '--', 'scripts', 'tests', 'contract-tests', 'e2e', '*vitest*', 'docs/design/api.yaml']).split('\0').filter(Boolean);
assert.equal(git(['diff', '--name-only', 'HEAD', '--', ...collectorPaths]), '', 'Collector inputs must be committed');
const application = sourceSnapshot(revision);
const collector = sourceSnapshot(revision, collectorPaths);
const environment = {
  observed_at: new Date().toISOString(), platform: os.platform(), os: os.version(), release: os.release(), arch: os.arch(),
  node: process.version, playwright: createRequire(import.meta.url)('playwright/package.json').version,
  provider: 'isolated loopback stand-ins',
};
const observations = [];
const requests = [];
const servedAssets = [];
const reads = [];
const observe = (name, actual, expected) => {
  assert.deepEqual(actual, expected, name);
  observations.push({ name, expected, actual });
};

const output = resolve(process.argv[2] ?? 'artifacts/playlist-recommendations/browser');
await mkdir(output, { recursive: true });
const scratch = await mkdtemp(join(output, 'profile-'));
const bind = createServer().listen(0, '127.0.0.1');
await once(bind, 'listening');
const port = bind.address().port;
await new Promise((resolve, reject) => bind.close(err => err ? reject(err) : resolve()));
const base = 'http://127.0.0.1:' + port;
const bin = process.platform === 'win32' ? 'vto-web.exe' : 'vto-web';
const app = spawn(join('target', 'debug', bin), ['--stand-ins'], {
  env: { ...process.env, PORT: String(port), APP_DATA_DIR: scratch }, stdio: 'inherit', windowsHide: true,
});
const stopped = once(app, 'exit');
let browser;
const measurements = [];
try {
  const request = async (path, method = 'GET', body, expectedStatus = 200) => {
    const response = await fetch(base + path, {
      method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    });
    requests.push({ method, path, expected_status: expectedStatus, actual_status: response.status });
    assert.equal(response.status, expectedStatus, method + ' ' + path);
    return response.json();
  };
  for (let i = 0; ; i++) {
    try { await request('/build'); break; }
    catch (error) { if (i === 30) throw error; await wait(200); }
  }

  const build = await request('/build');
  observe('server build identity', build.head, revision);
  for (const entry of seed) await request(entry.path, entry.method, entry.body);
  const sourceUrl = seed.at(-1).body.page_url;
  const source = new URL(sourceUrl).searchParams.get('v');
  for (let i = 0; ; i++) {
    const job = await request('/jobs?page_url=' + encodeURIComponent(sourceUrl));
    if (job.stage === 'ready') break;
    assert.ok(i < 80 && job.stage !== 'failed', JSON.stringify(job));
    await wait(200);
  }
  await request('/videos/' + source + '/summary', 'POST', {});
  await request('/library/data', 'POST', { action: 'create_playlist', name: '어텐션 강의' });
  const library = await request('/library/data');
  const playlist = library.playlists[0].id;
  const generation = (await request('/account')).generation;
  for (const [url, title] of [[sourceUrl, 'Attention, explained'], ['https://www.youtube.com/watch?v=unSumm_0001', 'Transformer study group']]) {
    await request('/library/data', 'POST', { action: 'add_entry', playlist_id: playlist, page_url: url, title });
  }

  browser = await chromium.launch();
  environment.chromium = browser.version();
  const views = await Promise.all([[1280, 720], [384, 854]].map(async ([width, height]) => {
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('response', response => {
      const url = new URL(response.url());
      const kind = response.request().resourceType();
      if (url.origin !== base || response.status() !== 200 || !['document', 'script', 'stylesheet'].includes(kind)) return;
      reads.push((async () => {
        const bytes = await response.body();
        const local = await readFile(kind === 'document' ? 'dist/index.html' : join('dist', url.pathname.slice(1)));
        assert.equal(digest(bytes), digest(local), 'Served asset must match the built bytes');
        if (kind === 'document') {
          observe(`${width} document build`, bytes.toString('utf8').match(/name="wiki-build-head" content="([^"]+)"/)?.[1], revision);
        }
        servedAssets.push({ kind, path: url.pathname, sha256: digest(bytes), width });
      })());
    });
    await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    return { page, width, height };
  }));
  const panel = page => page.getByRole('region', { name: '재생목록 추천' });
  const openPlaylist = async ({ page }) => {
    await page.goto(base + '/library');
    await page.getByRole('button', { name: '어텐션 강의 영상 2개' }).click();
    await panel(page).waitFor();
  };
  const screenshot = async ({ page, width, height }, state, label) => {
    const button = panel(page).getByRole('button', { name: label, exact: true });
    await button.waitFor();
    const bounds = await button.boundingBox();
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(bounds && bounds.height >= 44 && bounds.x >= 0 && bounds.x + bounds.width <= width);
    assert.ok(scrollWidth <= width, 'recommendations overflow at ' + width);
    observe(`${width} ${state} layout`, { touch_target: bounds.height >= 44, button_visible: bounds.x >= 0 && bounds.x + bounds.width <= width, no_overflow: scrollWidth <= width },
      { touch_target: true, button_visible: true, no_overflow: true });
    const file = width + 'x' + height + '-' + state + '.png';
    const bytes = await page.screenshot({ path: join(output, file) });
    measurements.push({ width, height, state, button: bounds, scrollWidth, file, sha256: digest(bytes) });
  };
  const capture = (state, label) => Promise.all(views.map(view => screenshot(view, state, label)));
  const geminiKey = seed.find(entry => entry.path === '/settings/api-key').body.api_key;
  await request('/settings/api-key', 'DELETE');
  await Promise.all(views.map(openPlaylist));
  await Promise.all(views.map(async ({ page }) => {
    await panel(page).getByText(/Gemini API 키를/).waitFor();
    observe(`${page.viewportSize().width} missing-key button disabled`, await panel(page).getByRole('button', { name: '추천', exact: true }).isDisabled(), true);
  }));
  await capture('missing-key', '추천');

  await request('/settings/api-key', 'PUT', { api_key: geminiKey });
  await Promise.all(views.map(openPlaylist));
  const enabled = async ({ page }) => {
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-feature="playlist-recommendations"] button');
      return button && !button.disabled;
    });
  };
  await Promise.all(views.map(enabled));
  await capture('button', '추천');

  await panel(views[0].page).getByRole('button', { name: '추천', exact: true }).click();
  await openPlaylist(views[1]);
  await capture('running', '추천하는 중');
  await Promise.all(views.map(({ page }) => panel(page).getByRole('heading', { name: '추천 영상 10개' }).waitFor()));
  const query = '/library/recommendations?playlist_id=' + encodeURIComponent(playlist);
  const read = () => request(query + '&account_generation=' + generation);
  const stale = await request(query + '&account_generation=' + (generation + 1), 'GET', undefined, 409);
  observe('stale recommendation read denied', { error: stale.error, has_result: Object.hasOwn(stale, 'last') }, { error: 'account_changed', has_result: false });
  const invalid = await request(query + '&account_generation=invalid', 'GET', undefined, 400);
  observe('invalid recommendation generation denied', invalid.error, 'bad_account_generation');
  const { last } = await read();
  observe('first API stages', last.stages, { found: 10, verified: 10, judged: 10, shown: 10, grounded: true });
  observe('summaries used and skipped', { used: last.summarized, skipped: last.left_out }, { used: 1, skipped: 1 });
  for (const {page, width} of views) observe(`${width} result card count`, await panel(page).locator('li').count(), 10);
  await capture('result-cards', '추천');

  for (const card of last.cards.slice(2)) {
    await request('/library/recommendations', 'POST', { playlist_id: playlist, recommendation_action: 'dismiss', video_id: card.video_id });
  }
  await Promise.all(views.map(openPlaylist));
  await panel(views[0].page).getByRole('button', { name: '추천', exact: true }).click();
  await panel(views[0].page).getByRole('button', { name: '추천하는 중' }).waitFor();
  await openPlaylist(views[1]);
  await Promise.all(views.map(({ page }) => panel(page).getByRole('heading', { name: '추천 영상 2개' }).waitFor()));
  const fewer = (await read()).last;
  observe('API stages after dismissals', fewer.stages, { found: 10, verified: 2, judged: 2, shown: 2, grounded: true });
  for (const {page, width} of views) observe(`${width} fewer result card count`, await panel(page).locator('li').count(), 2);
  await capture('fewer-than-ten', '추천');

  await Promise.all(reads);
  const report = {
    revision, application, collector, environment, build,
    binary: { name: bin, sha256: digest(await readFile(join('target', 'debug', bin))) },
    observations, requests, servedAssets, measurements, stages: [last.stages, fewer.stages], captured: measurements.length,
  };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('Captured ' + measurements.length + ' playlist states with the isolated stand-in API.');
} finally {
  await browser?.close();
  if (app.exitCode === null) app.kill();
  await stopped;
}
