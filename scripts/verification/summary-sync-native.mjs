import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { release } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { assertCleanApplication, sourceSnapshot } from './sync-evidence.mjs';

const [fixturePort, windowsPort, androidPort, windowsExe, androidApk, output, adb] = process.argv.slice(2);
assert(adb && output, 'Supply fixture and WebView ports, binaries, the isolated output directory, and adb');
const revision = execFileSync('git', ['rev-parse','HEAD'], {encoding:'utf8'}).trim();
assertCleanApplication();
const base = `http://127.0.0.1:${fixturePort}`;
const url = `${base}/summary-sync-fixture.mp4`;
const sha256 = data => createHash('sha256').update(data).digest('hex');
const key = sha256(url);
const title = 'LAN summary fixture: Attention';
const gist = '어텐션은 입력의 가중합을 계산합니다.';
const scratch = pathToFileURL(resolve(output) + sep);
const browsers = [];
const result = { revision, windows_binary_sha256: sha256(readFileSync(windowsExe)), android_apk_sha256: sha256(readFileSync(androidApk)) };
const identity = property => execFileSync(adb, ['shell','getprop',property], {encoding:'utf8'}).trim();
result.environment = { windows: release(), galaxy: identity('ro.product.model'), android: identity('ro.build.version.release'), provider: 'loopback Gemini stand-in', transport: 'native LAN' };
result.application_sha256 = sourceSnapshot(revision).sha256;
result.producers = {};
for (const name of ['summary-sync-native.mjs', 'summary-sync-stand-in.mjs']) {
  const source = execFileSync('git', ['show',`${revision}:scripts/verification/${name}`]);
  const checkout = readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n','\n');
  assert.equal(sha256(checkout), sha256(source), 'The diagnostic source differs from the built revision');
  result.producers[name] = sha256(source);
}
result.observed_at_utc = new Date().toISOString();
result.pages = {};
const counts = async () => (await fetch(`${base}/counts`)).json();
async function invoke(page, command, body = {}) {
  const result = await page.evaluate(async ({ command, body }) => {
    try { return { value: await window.__TAURI_INTERNALS__.invoke(command, body) }; }
    catch (error) { return { error: error.error ?? 'unavailable' }; }
  }, { command, body });
  if (result.error) throw Object.assign(new Error(result.error), { error: result.error });
  return result.value;
}

async function until(read, matches, label) {
  const end = Date.now() + 30_000;
  do {
    const value = await read();
    if (matches(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 200));
  } while (Date.now() < end);
  throw new Error(label);
}

async function attach(port, device) {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  browsers.push(browser);
  const page = browser.contexts().flatMap(context => context.pages())
    .find(candidate => /^https?:\/\/tauri\.localhost/.test(candidate.url()));
  assert(page, 'Native library WebView');
  const native = await page.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__);
  const screen = await page.locator('meta[name=wiki-build-head]').getAttribute('content');
  assert.equal(native, revision);
  assert.equal(screen, revision);
  result.pages[device] = { native, screen };
  const profile = await page.evaluate(() => window.__WIKI_NATIVE_PROFILE__);
  if (device === 'windows') {
    const expected = fileURLToPath(new URL('windows-profile-isolated', scratch));
    assert.equal(profile, sha256(expected));
  } else {
    const paths = ['/data/user/0/dev.vto.overlay', '/data/data/dev.vto.overlay'];
    assert(paths.some(path => sha256(`${path}/native-verification`) === profile), 'Galaxy library profile is isolated');
  }
  const account = await until(
    () => invoke(page, 'get_google_account'),
    state => state.state === 'signed_in' && state.connection?.state === 'connected',
    'Signed-in devices did not connect via LAN',
  );
  const command = (name, body) => invoke(page, name, { account_generation: account.generation, ...body });
  const library = () => command('get_library');
  const summary = () => command('video_summary', { video_key: key, summary_action: 'get' });
  const job = () => command('get_job', { page_url: url });
  async function open() {
    await page.getByRole('link', { name: '보관함', exact: true }).click();
    const all = page.getByRole('button', { name: /^전체 영상/ }).first();
    if (await all.isVisible() && await all.getAttribute('aria-expanded') === 'false') await all.click();
    await page.getByRole('button', { name: new RegExp(title) }).click();
    if (device === 'android') {
      await page.waitForURL(url);
      await page.goBack({ waitUntil: 'domcontentloaded' });
      await page.getByRole('link', { name: '영상', exact: true }).click();
    }
    return page.locator('[data-feature="video-summary"]');
  }
  return { account, command, page, library, summary, job, open };
}

try {
  const windows = await attach(windowsPort, 'windows');
  const android = await attach(androidPort, 'android');
  assert(windows.account.email === android.account.email, 'Google accounts differ');
  const testAccounts = readdirSync(new URL('windows-profile-isolated/sync', scratch));
  const regularAccounts = readdirSync(join(process.env.LOCALAPPDATA, 'dev.vto.overlay', 'sync'));
  const regularEmailFile = new URL('regular-account-email.sha256', scratch);
  assert(sha256(windows.account.email) !== readFileSync(regularEmailFile, 'utf8').trim(), 'Use a separate Google test account');
  assert(testAccounts.some(account => !regularAccounts.includes(account)), 'A separate test journal is required');
  for (const instance of [windows, android]) {
    assert((await instance.library()).videos.every(video => video.video_key === key), 'Use the isolated fixture library');
  }
  result.isolated_device_profiles = true;
  result.same_google_account = true;
  result.lan_connection = { windows: 'connected', android: 'connected' };
  const before = await counts();
  result.requests_before_creation = before;
  assert.deepEqual(before, { windows: 0, android: 0 });
  for (const instance of [windows, android]) {
    if (!(await invoke(instance.page, 'get_settings')).key_set) {
      await invoke(instance.page, 'put_api_key', { api_key: 'AIza' + 'v'.repeat(35) });
    }
  }
  const saved = library => library.videos.some(video => video.video_key === key && video.saved);
  if (!saved(await windows.library())) {
    assert.equal((await windows.library()).legacy_available, true);
    await windows.command('library_action', { action: { action: 'import_legacy', confirmed: true } });
  }
  await until(android.library, saved, 'Android did not receive the saved translation');
  await assert.rejects(android.summary(), error => error.error === 'no_summary');
  result.galaxy_before_creation = 'no_summary';
  const windowsSummary = await windows.open();
  await windowsSummary.getByRole('button', { name: '요약', exact: true }).click();
  await windowsSummary.getByText(gist, { exact: true }).waitFor();
  const expected = await windows.summary();
  const expectedJob = await windows.job();
  result.requests_after_windows_create = await counts();
  assert.deepEqual(result.requests_after_windows_create, { windows: 1, android: 0 });
  assert.equal(expected.summary.gist, gist);
  assert.equal(expected.cost_krw, 6.6993625);
  assert.equal(expectedJob.summary_cost_krw, expected.cost_krw);
  assert.equal(expectedJob.cost_krw, 12.5 + expected.cost_krw);
  await windowsSummary.screenshot({ path: fileURLToPath(new URL('windows-summary.png', scratch)) });
  const viaLan = await until(() => android.summary().catch(error => {
    if (error.error !== 'no_summary') throw error;
    return null;
  }), summary => summary?.summary?.gist === gist, 'Android did not receive the summary');
  assert.equal(viaLan.reused, true);
  for (const field of ['summary', 'markdown', 'cost_krw']) assert.deepEqual(viaLan[field], expected[field]);
  const androidSummary = await android.open();
  await androidSummary.getByText(gist, { exact: true }).waitFor();
  const renderedCost = await androidSummary.getByText(/요약 비용/).innerText();
  assert.equal(renderedCost, await windowsSummary.getByText(/요약 비용/).innerText());
  const androidJob = await android.job();
  for (const field of ['summary_cost_krw', 'cost_krw']) assert.equal(androidJob[field], expectedJob[field]);
  await androidSummary.screenshot({ path: fileURLToPath(new URL('android-summary.png', scratch)) });
  result.requests_after_android_open = await counts();
  assert.deepEqual(result.requests_after_android_open, { windows: 1, android: 0 });
  result.observed = { reused: viaLan.reused, summary: viaLan.summary, markdown: viaLan.markdown, same_body_and_markdown: true, renderedCost, cost_krw: viaLan.cost_krw, video_cost_krw: androidJob.cost_krw };
  result.captures = Object.fromEntries(['windows-summary.png','android-summary.png'].map(name => [name,sha256(readFileSync(new URL(name,scratch)))]));
  writeFileSync(new URL('report.json', scratch), JSON.stringify(result, null, 2) + '\n');
  console.log('Native Windows-to-Galaxy summary, cost and request counts verified.');
} finally {
  for (const browser of browsers.reverse()) await browser.close().catch(() => {});
}
