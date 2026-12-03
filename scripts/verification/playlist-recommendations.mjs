// Browser evidence against the real loopback API and its own stand-in services.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright';
import seed from '../../e2e/seed.json' with { type: 'json' };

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
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(base + path, {
      method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 200, method + ' ' + path);
    return response.json();
  };
  for (let i = 0; ; i++) {
    try { await request('/build'); break; }
    catch (error) { if (i === 30) throw error; await wait(200); }
  }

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
  const playlist = (await request('/library/data')).playlists[0].id;
  for (const [url, title] of [[sourceUrl, 'Attention, explained'], ['https://www.youtube.com/watch?v=unSumm_0001', 'Transformer study group']]) {
    await request('/library/data', 'POST', { action: 'add_entry', playlist_id: playlist, page_url: url, title });
  }

  browser = await chromium.launch();
  const views = await Promise.all([[1280, 720], [384, 854]].map(async ([width, height]) => {
    const page = await browser.newPage({ viewport: { width, height } });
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
    measurements.push({ width, height, state, button: bounds, scrollWidth });
    await page.screenshot({ path: join(output, width + 'x' + height + '-' + state + '.png') });
  };
  const capture = (state, label) => Promise.all(views.map(view => screenshot(view, state, label)));
  await Promise.all(views.map(openPlaylist));
  await Promise.all(views.map(async ({ page }) => {
    await panel(page).getByText(/YouTube Data API 키를/).waitFor();
    assert.ok(await panel(page).getByRole('button', { name: '추천', exact: true }).isDisabled());
  }));
  await capture('missing-key', '추천');

  await request('/settings/youtube-key', 'PUT', { api_key: 'AIzaSy-stand-in-youtube-key' });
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
  const read = () => request('/library/recommendations?playlist_id=' + encodeURIComponent(playlist));
  const { last } = await read();
  assert.deepEqual(last.stages, { found: 10, verified: 10, judged: 10, shown: 10, grounded: true });
  assert.equal(last.summarized, 1);
  assert.equal(last.left_out, 1);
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
  assert.deepEqual(fewer.stages, { found: 10, verified: 2, judged: 2, shown: 2, grounded: true });
  await capture('fewer-than-ten', '추천');

  const report = { build: await request('/build'), measurements, stages: [last.stages, fewer.stages], captured: measurements.length };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('Captured ' + measurements.length + ' playlist states with the isolated stand-in API.');
} finally {
  await browser?.close();
  if (app.exitCode === null) app.kill();
  await stopped;
}
