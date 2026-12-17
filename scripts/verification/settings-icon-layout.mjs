// Verify the PC Settings gear in the top bar and the centered 680 px /preferences
// column at 1280x720, 1920x1080 and 384x854, on Chromium (vto-web --stand-ins)
// and on the packaged Windows WebView2 app.
//
//   node scripts/verification/settings-icon-layout.mjs <out-dir> [windows exe]
//
// Each size starts on the empty Watch screen, reads the shared menu, opens
// Settings through the gear (PC) or the third bottom tab (phone), reads the
// column's geometry and captures both screens. The run fails on any console
// error, horizontal overflow, target under 44 px, or a column off centre.
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './fixture.mjs';

const out = resolve(process.argv[2]);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const origin = (port) => 'http://127.0.0.1:' + port;

/** Reads the menu and the Settings column out of the live page. */
const measure = (page) => page.evaluate(() => {
  const box = (el) => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; };
  const shown = (el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
  const nav = document.querySelector('nav[aria-label="주 메뉴"]');
  const gear = document.querySelector('a[aria-label="설정"]');
  const shell = document.querySelector('.settings-shell');
  const controls = [...document.querySelectorAll('header a, main button, main input, main a, main select')].filter(shown);
  const sections = ['.settings-shell', '#sec-gemini', '#sec-yt-login', '#sec-google', '#sec-updates']
    .map((selector) => document.querySelector(selector));
  const field = document.querySelector('#api-key');
  const body = document.body.getBoundingClientRect();
  return {
    viewport: [innerWidth, innerHeight],
    body: box(document.body),
    overflow: Math.max(0, ...[document.documentElement, document.body, document.querySelector('main')]
      .map((el) => el.scrollWidth - el.clientWidth)),
    shortest: controls.length
      ? Math.min(...controls.map((el) => { const r = el.getBoundingClientRect(); return Math.min(r.width, r.height); }))
      : 0,
    nav: { box: box(nav), position: getComputedStyle(nav).position },
    header: getComputedStyle(document.querySelector('[data-app-header]')).position,
    tabs: [...nav.querySelectorAll('a')].filter(shown).map((a) => [a.textContent.trim(), a.getAttribute('href')]),
    navCurrent: [...nav.querySelectorAll('a[aria-current="page"]')].filter(shown).map((a) => a.textContent.trim())[0] ?? null,
    gear: gear && { ...box(gear), shown: shown(gear), current: gear.getAttribute('aria-current'), background: getComputedStyle(gear).backgroundColor },
    shell: shell && box(shell),
    centered: shell
      ? Math.abs(shell.getBoundingClientRect().left + shell.getBoundingClientRect().width / 2 - (body.left + body.width / 2))
      : null,
    sections: sections.map((el) => el && box(el)),
    field: field && box(field),
    headings: [...document.querySelectorAll('main h2')].map((h) => h.textContent.trim()),
  };
});

function expectWatch(g, [width, height], label) {
  const desktop = width >= 768;
  assert.deepEqual(g.viewport, [width, height], label + ' viewport');
  assert.equal(g.overflow, 0, label + ' horizontal overflow');
  assert.ok(g.shortest >= 44, `${label} shortest target ${g.shortest}`);
  if (!desktop) {
    assert.deepEqual(g.tabs, [['영상', '/'], ['보관함', '/library'], ['설정', '/preferences']], label + ' bottom tabs');
    assert.equal(g.gear.shown, false, label + ' hidden gear');
    assert.equal(g.navCurrent, '영상');
    assert.equal(g.nav.position, 'fixed');
    assert.ok(Math.abs(g.nav.box.y + g.nav.box.height - height) <= 1, label + ' tabs at the bottom');
    return;
  }
  assert.deepEqual(g.tabs, [['영상', '/'], ['보관함', '/library']], label + ' left tabs');
  assert.equal(g.gear.shown, true, label + ' gear shown');
  assert.deepEqual([g.gear.width, g.gear.height], [44, 44], label + ' gear size');
  assert.ok(Math.abs(g.gear.x + g.gear.width - (g.body.x + g.body.width - 16)) <= 1, label + ' gear at the right edge');
  assert.equal(g.gear.current, null, label + ' quiet gear on /');
  assert.equal(g.gear.background, 'rgba(0, 0, 0, 0)', label + ' quiet gear background');
  assert.equal(g.navCurrent, '영상');
  assert.equal(g.header, 'sticky');
}

function expectSettings(g, [width, height], label) {
  const desktop = width >= 768;
  assert.deepEqual(g.viewport, [width, height], label + ' viewport');
  assert.equal(g.overflow, 0, label + ' horizontal overflow');
  assert.ok(g.shortest >= 44, `${label} shortest target ${g.shortest}`);
  assert.ok(g.shell.width <= 680, `${label} shell ${g.shell.width}`);
  assert.ok(g.centered <= 1, `${label} centered ${g.centered}`);
  assert.deepEqual(g.headings, ['Gemini 개인키', '유튜브 로그인', 'Google 앱 계정', '앱 업데이트'], label + ' headings');
  const [shell, gemini, youtube, google, updates] = g.sections;
  for (const section of [gemini, youtube, google, updates]) {
    assert.ok(Math.abs(section.x - (shell.x + 16)) <= 1 && Math.abs(section.x + section.width - (shell.x + shell.width - 16)) <= 1,
      label + ' section aligned to the column');
  }
  assert.ok(youtube.y >= gemini.y + gemini.height && google.y >= youtube.y + youtube.height && updates.y >= google.y + google.height,
    label + ' sections stacked');
  if (!desktop) {
    assert.deepEqual(g.tabs, [['영상', '/'], ['보관함', '/library'], ['설정', '/preferences']], label + ' bottom tabs');
    assert.equal(g.gear.shown, false, label + ' hidden gear');
    assert.equal(g.navCurrent, '설정');
    assert.ok(g.field.width <= shell.width - 32 + 1, `${label} phone field ${g.field.width}`);
    return;
  }
  assert.deepEqual(g.tabs, [['영상', '/'], ['보관함', '/library']], label + ' left tabs');
  assert.equal(g.navCurrent, null);
  assert.equal(g.gear.shown, true, label + ' gear shown');
  assert.equal(g.gear.current, 'page', label + ' gear current');
  assert.notEqual(g.gear.background, 'rgba(0, 0, 0, 0)', label + ' active gear tint');
  assert.ok(g.field.width <= 560, `${label} field ${g.field.width}`);
}

async function check(name, exe, port) {
  const native = name === 'windows';
  const data = join(out, name + '-data');
  execFileSync('python', ['scripts/verification/seed.py', data, '127.0.0.1', '8137']);
  writeFileSync(join(data, 'update-fixture.json'), '[]');
  const env = native
    ? { WIKI_NATIVE_PROFILE: data, WEBVIEW2_USER_DATA_FOLDER: join(out, 'wv-' + name),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port }
    : { PORT: String(port), APP_DATA_DIR: data, VTO_DIST: resolve('dist') };
  const logPath = join(out, name + '.log');
  const log = createWriteStream(logPath);
  const app = spawn(exe, native ? [] : ['--stand-ins'], { env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  app.stdout.pipe(log);
  app.stderr.pipe(log);
  let browser;
  let page;
  try {
    for (let i = 0; i < 150; i++) {
      assert.equal(app.exitCode, null, name + ' exited early');
      if (await fetch(native ? origin(port) + '/json/version' : origin(port) + '/').catch(() => false)) break;
      await delay(200);
    }
    if (native) {
      browser = await chromium.connectOverCDP(origin(port), { noDefaults: true });
      for (let i = 0; !page && i < 100; i++) {
        page = browser.contexts()[0].pages().find((p) => p.url().startsWith('http://tauri.localhost'));
        if (!page) await delay(200);
      }
      assert(page, 'main WebView2 page');
      await page.waitForSelector('nav');
    } else {
      browser = await chromium.launch();
      page = await browser.newPage();
      await page.goto(origin(port));
    }
    page.setDefaultTimeout(20000);
    const consoleErrors = [];
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    page.on('pageerror', (error) => consoleErrors.push(String(error)));
    const receipt = {
      name, engine: browser.version(), binary: sha(readFileSync(exe)),
      build: await page.locator('meta[name=wiki-build-head]').getAttribute('content'),
      environment: { node: process.version, os: process.platform, head },
      sizes: [],
    };
    assert.equal(receipt.build, head, 'the built screens must be this commit');
    if (native) {
      receipt.native = await page.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__);
      assert.equal(receipt.native, head, 'the packaged app must be this commit');
      const geometry = JSON.parse(execFileSync('python', ['scripts/verification/layout-window.py', String(app.pid), 'wide']));
      assert.deepEqual(geometry.client, [1280, 720], 'the wide window is 1280x720');
      await page.waitForFunction(() => innerWidth === 1280 && innerHeight === 720);
    }
    const sizes = native
      ? [[1280, 720, false], [1920, 1080, true], [384, 854, true]]
      : [[1280, 720, true], [1920, 1080, true], [384, 854, true]];
    for (const [width, height, emulate] of sizes) {
      const label = `${name}-${width}x${height}`;
      if (emulate) await page.setViewportSize({ width, height });
      if (await page.evaluate(() => location.pathname) !== '/') await page.getByRole('link', { name: '영상', exact: true }).click();
      await page.locator('#address').waitFor();
      const watch = await measure(page);
      expectWatch(watch, [width, height], label + ' watch');
      await page.screenshot({ path: join(out, `${label}-watch.png`) });
      // The PC gear and the phone's third tab share the accessible name 설정.
      await page.getByRole('link', { name: '설정', exact: true }).click();
      await page.locator('#api-key:enabled').waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => scrollTo(0, 0));
      await delay(150);
      const settings = await measure(page);
      expectSettings(settings, [width, height], label + ' settings');
      await page.screenshot({ path: join(out, `${label}-settings.png`) });
      receipt.sizes.push({ label, watch, settings });
    }
    assert.deepEqual(consoleErrors, [], `console errors: ${JSON.stringify(consoleErrors)}`);
    receipt.consoleErrors = 0;
    await delay(200);
    app.kill();
    await delay(400);
    log.end();
    await delay(50);
    receipt.logLines = readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean).length;
    writeFileSync(join(out, name + '.json'), JSON.stringify(receipt, null, 2) + '\n');
    console.log('PASS', name, receipt.build, receipt.sizes.length, 'sizes', receipt.engine);
  } catch (error) {
    if (page) console.log((await page.locator('body').innerText().catch(() => '')).slice(-1200));
    throw error;
  } finally {
    await browser?.close();
    app.kill();
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const server = await fixture('.');
try {
  await check('browser', resolve('target/debug/vto-web.exe'), 18690);
  if (!process.argv.includes('--browser-only')) await check('windows', resolve(process.argv[3]), 19690);
  server.assertNoTranslation();
} finally {
  await server.close();
}
