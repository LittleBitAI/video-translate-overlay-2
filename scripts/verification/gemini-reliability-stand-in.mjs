import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {platform, release, arch} from 'node:os';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function bindBuild(head, identity, pid) {
  assert.equal(identity.head, head, 'server belongs to another source revision');
  assert.equal(identity.pid, pid, 'port belongs to another process');
}
function bindAsset(head, bytes, local, document) {
  assert.equal(sha(bytes), sha(local), 'served asset differs from the built file');
  if (document) assert.equal(bytes.toString().match(/name="wiki-build-head" content="([^"]*)"/)?.[1], head, 'screen belongs to another source revision');
}
if (process.argv.includes('--self-check')) {
  for (const [head, identity, pid] of [['current', {head:'other', pid:1}, 1], ['current', {head:'current', pid:2}, 1]]) {
    assert.throws(() => bindBuild(head, identity, pid));
  }
  for (const [head, served, local, document] of [
    ['current', 'changed', 'original', false],
    ['current', '<meta name="wiki-build-head" content="other">', '<meta name="wiki-build-head" content="other">', true],
    ['current', '<html></html>', '<html></html>', true],
  ]) assert.throws(() => bindAsset(head, Buffer.from(served), Buffer.from(local), document));
  bindBuild('current', {head:'current', pid:1}, 1);
  bindAsset('current', Buffer.from('asset'), Buffer.from('asset'), false);
  console.log('build_binding_denies_mismatched_identity_and_assets: 5 denied forms; valid bindings accepted');
  process.exit(0);
}
const head = execFileSync('git', ['rev-parse', 'HEAD'], {cwd:root, encoding:'utf8'}).trim();
const artifact = path.resolve(process.env.VTO_GEMINI_EVIDENCE ?? path.join(root, 'artifacts/gemini-reliability'));
mkdirSync(artifact, {recursive:true});
const data = mkdtempSync(path.join(tmpdir(), 'vto-gemini-browser-'));
const port = process.env.PORT ?? '8149';
const base = `http://127.0.0.1:${port}`;
const key = 'AIzaSyStandInKey0123456789abcdefWXYZ';
const server = spawn(path.join(root, `target/debug/vto-web${process.platform === 'win32' ? '.exe' : ''}`), ['--stand-ins'], {
  cwd:root, windowsHide:true, stdio:['ignore', 'ignore', 'pipe'],
  env:{...process.env, PORT:port, APP_DATA_DIR:data, VTO_DIST:path.join(root, 'dist')},
});
let stderr = '';
server.stderr.on('data', chunk => {stderr += chunk;});
let browser;
const observations = [];
const assets = [];
const reads = [];
let build;
try {
  const deadline = Date.now() + 30000;
  for (;;) {
    assert.equal(server.exitCode, null, 'owned stand-in host exited');
    try {
      const identity = await (await fetch(`${base}/build`)).json();
      bindBuild(head, identity, server.pid);
      build = identity;
      break;
    } catch (e) {
      if (e.code === 'ERR_ASSERTION') throw e;
      if (Date.now() >= deadline) throw e;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  browser = await chromium.launch({headless:true});
  const page = await browser.newPage();
  page.on('response', response => {
    const url = new URL(response.url());
    const document = response.request().resourceType() === 'document';
    if (url.origin !== base || (!document && !/\.(js|css)$/.test(url.pathname))) return;
    reads.push(response.body().then(bytes => {
      const local = readFileSync(path.join(root, 'dist', document ? 'index.html' : url.pathname.slice(1)));
      bindAsset(head, bytes, local, document);
      assets.push({path:url.pathname, expected_sha256:sha(local), observed_sha256:sha(bytes), document,
        head:document ? bytes.toString().match(/name="wiki-build-head" content="([^"]*)"/)?.[1] : undefined});
    }).then(()=>null, error=>({error})));
  });
  await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  const errors = [
    [400, 'bad_key', 'Gemini API 키 모양이 아닙니다.'],
    [401, 'key_rejected', '쓸 수 없는 개인키입니다'],
    [403, 'key_restricted', '개인키의 API·웹사이트·IP·프로젝트 제한과 Gemini API 사용 설정을 확인해 주세요.'],
    [403, 'model_unavailable', '이 프로젝트에서 gemini-3.1-flash-lite 모델을 사용할 수 없습니다.'],
    [429, 'rate_limited', 'Gemini 요청 한도에 도달했습니다. 할당량을 확인하고 잠시 뒤에 다시 눌러 주세요.'],
    [503, 'gemini_unreachable', '지금은 확인할 수 없습니다. 잠시 뒤에 다시 눌러 주세요'],
    [0, 'unreachable', '지금은 확인할 수 없습니다. 잠시 뒤에 다시 눌러 주세요'],
  ];
  for (const [width, height] of [[384, 854], [1280, 720]]) {
    await page.setViewportSize({width, height});
    await page.goto(`${base}/preferences`);
    await page.locator('#api-key').fill('not a key');
    await page.getByRole('button', {name:'저장', exact:true}).click();
    await page.waitForFunction(() => document.querySelector('#key-message')?.textContent.includes('모양이 아닙니다'));
    await page.locator('#api-key').fill(`\uFEFF "${key}\u200B\u200C\u200D\u2060\u00AD" `);
    await page.getByRole('button', {name:'저장', exact:true}).click();
    await page.waitForFunction(() => document.querySelector('#key-message')?.textContent.includes('저장했습니다'));
    assert.equal(await page.locator('#api-key').inputValue(), '');
    observations.push({width, expected:{empty_after_save:true}, observed:{empty_after_save:(await page.locator('#api-key').inputValue())===''}, source:'real backend save'});
    for (const [status, error, message] of errors) {
      await page.route('**/settings/api-key', route => status === 0 ? route.abort() : route.fulfill({status, json:{error, message}}), {times:1});
      await page.locator('#api-key').fill(key);
      await page.getByRole('button', {name:'저장', exact:true}).click();
      await page.waitForFunction(expected => document.querySelector('#key-message')?.textContent.trim() === expected, message);
      assert.equal(await page.locator('#api-key').inputValue(), key);
      const bounds = await page.locator('#key-message').boundingBox();
      assert(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      const capture=`settings-${error}-${width}.png`;
      await page.screenshot({path:path.join(artifact,capture), fullPage:true});
      observations.push({width, error, expected:{preserved:true,message},
        observed:{preserved:(await page.locator('#api-key').inputValue())===key,message:(await page.locator('#key-message').innerText()).trim()},
        source:'browser response stand-in',capture,capture_sha256:sha(readFileSync(path.join(artifact,capture)))});
    }
    for (const [reason, message] of [
      ['quota_exceeded', 'Gemini 할당량을 초과해 번역을 멈췄습니다.'],
      ['translation_rejected', 'Gemini가 번역 요청을 받아 주지 않았습니다.'],
      ['translate_failed', '번역하지 못했습니다.'],
    ]) {
      const job = {job_id:'fixture', video_key:'fixture', title:'Lecture', stage:'failed', percent:0, cost_krw:0, failure_reason:reason};
      await page.route('**/browser', route => route.fulfill({json:{url:'https://lectures.example.org/test.mp4', job}}));
      await page.route('**/jobs?*', route => route.fulfill({json:job}));
      await page.route('**/videos/fixture/subtitles*', route => route.fulfill({status:409, json:{}}));
      await page.goto(base);
      await page.getByText(message, {exact:false}).filter({visible:true}).waitFor();
      const capture=`overlay-${reason}-${width}.png`;
      await page.screenshot({path:path.join(artifact,capture), fullPage:true});
      observations.push({width,reason,expected:{contains:message},
        observed:{text:await page.getByText(message,{exact:false}).filter({visible:true}).innerText()},
        source:'browser response stand-in',capture,capture_sha256:sha(readFileSync(path.join(artifact,capture)))});
      await page.unroute('**/browser');
      await page.unroute('**/jobs?*');
      await page.unroute('**/videos/fixture/subtitles*');
    }
  }
  const diagnostics = readFileSync(path.join(data, 'diagnostics.log'), 'utf8');
  assert(diagnostics.includes('diagnostics initialized'));
  assert(!diagnostics.includes(key));
  assert(!stderr.includes(key));
  for (const result of await Promise.all(reads)) { if (result?.error) throw result.error; }
  assert(assets.some(a => a.document), 'no served screen was verified');
  writeFileSync(path.join(artifact, 'browser.json'), JSON.stringify({head, observed_at_utc:new Date().toISOString(),
    environment:{platform:platform(), release:release(), arch:arch(), node:process.version, chromium:browser.version(), viewports:[[384,854],[1280,720]], provider:'loopback stand-ins; error routes are browser fixtures'},
    build:{...build, executable_sha256:sha(readFileSync(path.join(root, `target/debug/vto-web${process.platform === 'win32' ? '.exe' : ''}`)))},
    assets, data, observations, key_redacted:true}, null, 2));
  console.log(`Gemini browser stand-ins passed: ${observations.length} observations, phone and desktop, no paid calls.`);
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    const stopped = new Promise(resolve => server.once('exit', resolve));
    server.kill();
    await stopped;
  }
}
