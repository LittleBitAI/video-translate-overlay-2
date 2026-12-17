// Run after the screen, vto-web and Tauri debug builds. The optional argument
// is the native executable. Each run creates an independent local library.
import { chromium } from 'playwright';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { fixture } from './fixture.mjs';
import { binary, environment, git, head, inspect, sha } from './maximized-layout/identity.mjs';

const native = process.argv[2] && resolve(process.argv[2]);
const kind = native ? 'windows' : 'browser';
const scratch = resolve('artifacts/layout');
mkdirSync(scratch, { recursive: true });
const dir = mkdtempSync(join(scratch, kind + '-'));
const data = join(dir, 'data');
const web = resolve('target/debug/vto-web.exe');
const origin = 'http://127.0.0.1:18635';
const media = 'http://127.0.0.1:8137/saved.mp4';
const email = 'lecture.notes.and.recommendations.for.study.groups@university.example.org';
const receipt = {
  head, environment, profile: sha(data), kind, web: binary(web),
  inputs: git(['ls-tree', 'HEAD', 'src', 'src-tauri', 'tests', 'scripts', 'Cargo.lock', 'package-lock.json']),
  assertions: [], requests: [], sessions: [],
};
function check(name, expected, observed) {
  assert.deepEqual(observed, expected, name);
  receipt.assertions.push({ name, expected, observed });
}
async function api(path, method = 'GET', body, expected = 200) {
  const response = await fetch(origin + path, {
    method, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  receipt.requests.push({ method, path, action: body?.action ?? body?.recommendation_action, expected, observed: response.status });
  assert.equal(response.status, expected, method + ' ' + path + ' ' + (result.error ?? ''));
  return result;
}
async function ready(url, child) {
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await wait(200);
  }
  throw Error('Startup failed ' + url);
}
function ownership(child, port, exe) {
  const info = inspect(child.pid, port);
  check('listener belongs to launched binary', true, info.image.toLowerCase() === exe.toLowerCase());
  return { pid: info.pid, port, listeners: info.listeners, version: info.listenerVersion,
    chain: info.ancestry.map(({pid, parent, image}) => ({pid, parent, image: image.split('\\').at(-1)})) };
}
async function setup(child) {
  await ready(origin + '/build', child);
  receipt.server = ownership(child, 18635, web);
  const build = await api('/build');
  check('isolated HTTP server head and process', [head, child.pid], [build.head, build.pid]);
  receipt.core_head = build.head;
  const library = () => api('/library/data');
  const initial = await library();
  check('only seeded video rows, no playlists', [2, 0], [initial.videos.length, initial.playlists.length]);
  check('seeded titles', ['Saved attention', 'Unrelated systems'], initial.videos.map(v => v.title).sort());
  const summary = '/videos/' + sha(media) + '/summary';
  check('summary initially absent', 'no_summary', (await api(summary, 'GET', undefined, 404)).error);
  const made = await api(summary, 'POST', {});
  const saved = await api(summary);
  check('saved summary read back without regeneration', true, saved.reused && saved.markdown === made.markdown && saved.markdown.length > 0);
  for (const [name, count] of [['Systems', 2], ['Lectures on ' + 'distributed systems and networks '.repeat(4).trim(), 12]]) {
    await api('/library/data', 'POST', { action: 'create_playlist', name });
    const playlist_id = (await library()).playlists.find(p => p.name === name).id;
    for (let i = 0; i < count; i++) {
      const video = name === 'Systems' ? initial.videos[i] :
        { page_url: 'http://127.0.0.1:8137/topic-' + i + '.mp4', title: 'Systems lecture ' + (i + 1) };
      await api('/library/data', 'POST', { action: 'add_entry', playlist_id, page_url: video.page_url, title: video.title });
    }
    check(name + ' membership', count, (await library()).playlists.find(p => p.id === playlist_id).entries.length);
  }
  const all = await library();
  check('adding links preserves the two translations and starts no job', [14, 2, 0],
    [all.videos.length, all.videos.filter(v => v.saved).length, all.videos.filter(v => v.active).length]);
  const playlist_id = all.playlists.find(p => p.name === 'Systems').id;
  const endpoint = '/library/recommendations';
  const query = endpoint + '?playlist_id=' + encodeURIComponent(playlist_id);
  check('one usable summary', 1, (await api(query)).summarized);
  await api(endpoint, 'POST', { playlist_id, recommendation_action: 'run' });
  const result = await api(query);
  check('ten recommendations retained', 10, result.last.cards.length);
  check('other account cannot read playlist recommendations', 'account_changed',
    (await api(query + '&account_generation=' + ((await api('/account')).generation + 1), 'GET', undefined, 409)).error);
}

async function exercise(page, label, geometry) {
  const session = { label, geometry, captures: [] };
  receipt.sessions.push(session);
  const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
  const phone = viewport[0] < 768;
  check(label + ' actual client size', geometry.client, viewport);
  async function capture(mode, selectors) {
    await page.evaluate(() => document.fonts.ready);
    await wait(200);
    const result = await page.evaluate(selectors => {
      const box = el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        const { padding, gap } = getComputedStyle(el);
        return { x, y, width, height, padding, gap };
      };
      const boxes = {};
      for (const selector of ['nav', 'main', ...selectors]) {
        const node = document.querySelector(selector);
        if (!node?.offsetWidth) throw Error('Expected visible ' + selector);
        boxes[selector] = box(node);
      }
      const controls = [...document.querySelectorAll('header a, main button, main input, main a, main select, main [title="끌어서 옮기기"]')]
        .filter(el => el.offsetWidth && (!el.closest('[aria-hidden=true]') || el.hasAttribute('title')));
      return {
        viewport: [innerWidth, innerHeight], boxes,
        scrollHeight: document.documentElement.scrollHeight,
        overflow: Math.max(0, ...[document.documentElement, document.body, document.querySelector('main')]
          .map(el => el.scrollWidth - el.clientWidth)),
        shortestControl: Math.min(...controls.map(el => Math.min(box(el).width, box(el).height))),
        contentBottom: document.querySelector('main').lastElementChild.getBoundingClientRect().bottom,
      };
    }, selectors);
    const file = label + '-' + mode + '.png';
    check(file + ' horizontal overflow', 0, result.overflow);
    check(file + ' touch targets', true, result.shortestControl >= 44);
    if (result.boxes['.library-rail']) {
      const boxes = result.boxes;
      const edge = Math.min(boxes['.lib-toolbar'].x, boxes['.lib-content'].x);
      for (const selector of ['.library-rail', '.rail-brand', '.playlist-rail']) {
        check(file + ' contained ' + selector, true, boxes[selector].x + boxes[selector].width <= edge);
      }
    }
    const bytes = await page.screenshot({ path: join(dir, file) });
    session.captures.push({ file, sha256: sha(bytes), ...result });
    return result;
  }
  const button = name => page.getByRole('button', {name, exact: true});
  const nav = name => page.getByRole('link', {name, exact: true}).click();
  const top = () => page.evaluate(() => scrollTo(0, 0));
  async function bottom(mode) {
    const cdp = await page.context().newCDPSession(page);
    for (const bottom of [0, 24]) {
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom } });
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      const result = await capture(mode + '-bottom-' + bottom, []);
      check(mode + ' tab bar includes safe area', 56 + bottom, result.boxes.nav.height);
      check(mode + ' single mobile inset', 16, Math.round(result.boxes.nav.y - result.contentBottom));
    }
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    await cdp.detach();
    await top();
  }
  await nav('보관함');
  await page.locator('input[type=search]').waitFor();
  if (phone) await button('전체 영상 영상 14개').click();
  const card = 'li[data-video-key]';
  await page.locator(card).first().waitFor();
  const rail = phone ? ['.lib-content'] : ['[data-app-header]', '.library-rail', '.rail-brand', '.lib-toolbar', '.lib-content', '.playlist-rail'];
  if (!native) check(label + ' account fixture', email, await page.locator('.rail-brand bdi').textContent());
  const grid = (await capture('library', ['ol', card, ...rail])).boxes;
  if (phone) await bottom('library');
  else {
    check(label + ' rail width', 272, grid['.playlist-rail'].width);
    check(label + ' header divider', grid['.lib-toolbar'].height, grid['.rail-brand'].height);
    check(label + ' rail aligned', grid['.lib-content'].y, grid['.playlist-rail'].y);
    if (viewport[0] === 768 && grid.ol.width < 2 * 207 + 16) check(label + ' single column', grid.ol.width, grid[card].width);
    else check(label + ' multiple columns', true, grid[card].width < grid.ol.width / 2);
    check(label + ' grid gap', '16px', grid.ol.gap);
    check(label + ' right inset', 28, grid.main.width - grid.ol.x - grid.ol.width);
  }
  const search = page.locator('input[type=search]');
  await search.fill('Saved attention');
  await page.locator('.video-card:only-child').waitFor();
  const single = await capture('single', ['.video-card', '.thumb-box', '.status-pill', '.host-pill']);
  check(label + ' single card readable width', true, single.boxes['.video-card'].width <= 980);
  await search.fill('');
  await button('Systems 영상 2개').click();
  const rec = page.locator('.rec-card').first();
  await rec.waitFor();
  check(label + ' result count', 10, await page.locator('.rec-card').count());
  await top();
  await capture('recommendations', ['.section-tabs', '.rec-section', '.rec-grid', '.rec-card', '.rec-actions', ...rail]);
  await page.locator('[href="#rec-block"]').click();
  await rec.scrollIntoViewIfNeeded();
  if (!phone) await page.locator('.rec-card').last().scrollIntoViewIfNeeded();
  const grade = await capture('grade', ['.rec-card', '.rec-grade-overlay', ...rail]);
  if (!phone) {
    const header = grade.boxes['[data-app-header]'];
    const brand = grade.boxes['.rail-brand'];
    check(label + ' scrolled past toolbar', true, grade.boxes['.lib-toolbar'].y < 0);
    // At the end of the document scroll offsets round to whole CSS pixels.
    check(label + ' brand under menu', true, Math.abs(brand.y - header.y - header.height) < 1);
    check(label + ' playlists under brand', brand.y + brand.height, grade.boxes['.playlist-rail'].y);
  }
  await top();
  await button('편집').click();
  await page.locator('.video-actions').first().waitFor();
  await capture('edit', ['.video-meta', '.video-actions', '.inspector-card', ...rail]);
  await button('완료').click();
  await button('추가').click();
  await page.locator('input[type=url]').waitFor();
  const add = await capture('add', ['.studio-head', 'input[type=url]', ...rail]);
  check(label + ' cost note size', '12px',
    await page.locator('.studio-card form p').evaluate(node => getComputedStyle(node).fontSize));
  check(label + ' add header below menu', true, add.boxes['.studio-head'].y >= (phone ? 0 : add.boxes.nav.height));
  await button('닫기').click();
  await nav('설정');
  async function settings(mode) {
    await page.locator('#api-key:enabled').waitFor();
    await top();
    const { boxes } = await capture(mode, ['body', 'h1', '.settings-shell', '#sec-gemini', '#api-key',
      '#sec-yt-login', '#sec-google', '#sec-updates', '[data-feature=delete-api-key]', '[data-feature=youtube-logout]', 'main footer .privacy-link']);
    const shell = boxes['.settings-shell'];
    check(label + ' settings column capped', true, shell.width <= 680);
    check(label + ' settings column centered', true,
      Math.abs(shell.x + shell.width / 2 - (boxes.body.x + boxes.body.width / 2)) <= 1);
    check(label + ' settings heading inset', 16, Math.round(boxes.h1.x - shell.x));
    check(label + ' no index or cards', 0, await page.locator('aside[aria-label="설정 항목"], .index-rail, .settings-card').count());
    check(label + ' flat sections and metadata', true, await page.locator('main section, .meta-dl, .status-box').evaluateAll(nodes =>
      nodes.every(node => {
        const css = getComputedStyle(node);
        return css.backgroundColor === 'rgba(0, 0, 0, 0)' && css.borderRadius === '0px'
          && css.borderBottomWidth === '0px' && css.borderRightWidth === '0px';
      })));
    const sections = ['#sec-gemini', '#sec-yt-login', '#sec-google', '#sec-updates'];
    for (const selector of sections) {
      const box = boxes[selector];
      check(label + ' settings section aligned ' + selector, true,
        Math.abs(box.x - (shell.x + 16)) <= 1 && Math.abs(box.x + box.width - (shell.x + shell.width - 16)) <= 1);
    }
    for (let i = 1; i < sections.length; i++) {
      check(label + ' stacked ' + sections[i], true, boxes[sections[i]].y >= boxes[sections[i - 1]].y + boxes[sections[i - 1]].height);
    }
    check(label + ' key field not stretched', true, boxes['#api-key'].width <= 560);
    const menu = await page.evaluate(() => {
      const box = el => { const { x, y, width, height } = el.getBoundingClientRect(); return { x, y, width, height }; };
      const gear = document.querySelector('a[aria-label="설정"]');
      return {
        gear: box(gear),
        gearCurrent: gear.getAttribute('aria-current'),
        gearShown: gear.getBoundingClientRect().width > 0,
        tabs: [...document.querySelectorAll('nav a')].filter(a => a.getBoundingClientRect().width > 0)
          .map(a => [a.textContent.trim(), a.getAttribute('href')]),
      };
    });
    if (phone) {
      check(label + ' phone keeps three bottom tabs', [['영상', '/'], ['보관함', '/library'], ['설정', '/preferences']], menu.tabs);
      check(label + ' phone hides the gear', false, menu.gearShown);
    } else {
      check(label + ' PC keeps two left tabs', [['영상', '/'], ['보관함', '/library']], menu.tabs);
      check(label + ' PC gear is current', ['page', true, 44, 44, 16],
        [menu.gearCurrent, menu.gearShown, menu.gear.width, menu.gear.height,
          Math.round(boxes.body.x + boxes.body.width - (menu.gear.x + menu.gear.width))]);
    }
  }
  await settings('settings');
  if (phone) await bottom('settings');
  await button('유튜브 로그아웃').click();
  await button('그만두기').click();
  await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
  if (!native) {
    for (const state of ['empty', 'saved']) {
      await page.goto(origin + '/preferences?layout=' + state);
      await button(state === 'saved' ? 'Google 계정 로그아웃' : 'Google 계정으로 로그인').waitFor();
      await settings('settings-' + state);
      check(label + ' both key states', [state === 'saved' ? '저장됨' : '미설정'],
        await page.locator('#sec-gemini .state-chip').allTextContents());
      if (phone) await bottom('settings-' + state);
    }
    await page.goto(origin + '/preferences');
  }
  // The native child player follows the real window, not an emulated CSS viewport.
  if (geometry.emulated || viewport[0] === 800 || viewport[0] === 768) return;
  await nav('보관함');
  if (phone) await button('전체 영상 영상 14개').click();
  await button('Saved attention 영상 열기').click();
  const summary = '[data-feature=video-summary]';
  await page.locator(summary + ' h3').first().waitFor();
  await top();
  const selectors = ['.video-stage', '.study-rail', summary, summary + ' h3'];
  if (!phone) selectors.push('.lecture-dock', '.rail-tabs', '.rail-tab');
  if (!native) {
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
    if (!phone) {
      await page.locator('.cue-card').first().waitFor();
      selectors.push('.script-grid', '.cue-card');
    }
  } else {
    // The native player renders the video in a separate child WebView.
    for (let i = 0; i < 60 && !page.context().pages().some(p => p.url() === media); i++) await wait(200);
    const child = page.context().pages().find(p => p.url() === media);
    assert(child, 'native saved lecture child');
    await child.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
    session.playback = await child.evaluate(async () => {
      const video = document.querySelector('video');
      video.muted = true;
      video.currentTime = 0;
      await video.play();
      const start = video.currentTime;
      await new Promise(resolve => setTimeout(resolve, 500));
      video.pause();
      return { start, end: video.currentTime, duration: video.duration, width: video.videoWidth, height: video.videoHeight };
    });
    check(label + ' decoded frames and advanced playback', true,
      session.playback.width > 0 && session.playback.end > session.playback.start);
    const windows = JSON.parse(execFileSync('pwsh', ['-NoProfile', '-File',
      'scripts/verification/watch-stage.ps1', String(app.pid), '0'], { windowsHide: true }));
    const host = await page.locator('.video-stage > div > div').first().boundingBox();
    const bounds = [host.x, host.y, host.width, host.height].map(n => n * geometry.dpi / 96);
    const match = windows.children.find(rect => rect.every((n, i) => Math.abs(n - bounds[i]) <= 2));
    check(label + ' single top-level app window', 1, windows.count);
    check(label + ' native child matches video stage', true, !!match);
    session.placement = { bounds, child: match };

    const file = label + '-child.png';
    session.child = { file, sha256: sha(await child.screenshot({path: join(dir, file)})),
      video: await child.evaluate(() => ({ duration: document.querySelector('video').duration, width: innerWidth, height: innerHeight })) };
    check(label + ' native media loaded', true, session.child.video.duration > 0);
    check(label + ' child player owns subtitles', 0, await page.locator('.script-grid').count());
  }
  const watch = (await capture('watch', selectors)).boxes;
  if (!phone) {
    check(label + ' stage inset', 16, watch['.video-stage'].x);
    check(label + ' tabs', 3, await page.locator('.rail-tab').count());
    await page.getByRole('tab', {name: '설명', exact: true}).click();
    await page.locator('.rail-tab[aria-selected=true]').filter({hasText:'설명'}).waitFor();
    await page.getByRole('tab', {name: '요약', exact: true}).click();
    await page.locator(summary).waitFor();
    check(label + ' returned to summary', '요약', await page.locator('.rail-tab[aria-selected=true]').innerText());
  }
  await nav('설정');
  console.log(label, viewport, session.captures.length, 'screens checked');
}

execFileSync('python', ['scripts/verification/seed.py', data, '127.0.0.1', '8137']);
// Match the stand-in's summary topics to the local lecture's transcript.
execFileSync('python', ['-c', `
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("UPDATE cue SET source_text='Transformer attention for each token.'")
`, join(data, 'app.sqlite3')]);
const server = await fixture('.');
const http = spawn(web, ['--stand-ins'], { windowsHide: true, stdio: 'inherit',
  env: { ...process.env, APP_DATA_DIR: data, PORT: '18635', VTO_DIST: resolve('dist') } });
let app, browser;
try {
  await setup(http);
  console.log('API assertions passed', dir);
  let page;
  if (native) {
    const stopped = once(http, 'exit');
    http.kill();
    await stopped;
    receipt.native = binary(native);
    app = spawn(native, [], { windowsHide: true, stdio: 'ignore', env: {
      ...process.env, WIKI_NATIVE_PROFILE: data, WEBVIEW2_USER_DATA_FOLDER: join(dir, 'wv'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=19635',
    }});
    await ready('http://127.0.0.1:19635/json/version', app);
    receipt.host = ownership(app, 19635, native);
    browser = await chromium.connectOverCDP('http://127.0.0.1:19635', { noDefaults: true });
    page = browser.contexts()[0].pages().find(p => p.url().startsWith('http://tauri.localhost'));
    assert(page, 'main WebView2');
    await page.waitForSelector('nav');
    const identity = await page.evaluate(() => [window.__WIKI_NATIVE_BUILD_HEAD__, window.__WIKI_NATIVE_PROFILE__]);
    check('native build and disposable profile', [head, receipt.profile], identity);
    receipt.native_head = identity[0];
    const count = await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const { generation } = await invoke('get_google_account', {});
      return (await invoke('get_library', { account_generation: generation })).videos.length;
    });
    check('native IPC reads seeded profile', 14, count);
  } else {
    browser = await chromium.launch();
    page = await browser.newPage();
    // Keep the seeded catalog and recommendations. Supply a long account label for the browser rail.
    await page.route(origin + '/library/data', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), account_email: email } });
    });
    // HTTP has no native Google identity. Only the two layout fixtures use simulated IPC reads.
    await page.addInitScript(email => {
      const state = new URLSearchParams(location.search).get('layout');
      if (location.pathname !== '/preferences' || !state) return;
      const saved = state === 'saved';
      window.__TAURI_INTERNALS__ = { invoke: async command => {
        if (command === 'get_settings') return { key_set: saved, key_masked: saved ? '••••WXYZ' : null,
          translation_model: 'gemini-3.1-flash-lite' };
        if (command === 'get_google_account') return { generation: 1, error: null, sync_ready: false,
          state: saved ? 'signed_in' : 'signed_out', email: saved ? email : null, connection: saved ? { state: 'listening' } : undefined };
        return {};
      }};
    }, email);
    await page.goto(origin);
  }
  await page.route('https://i.ytimg.com/**', route => route.abort());
  page.setDefaultTimeout(15000);
  receipt.engine = browser.version();
  receipt.assets = await page.evaluate(() => Array.from(document.querySelectorAll('script[src],link[rel=stylesheet]'),
    el => new URL(el.src || el.href).pathname));
  const html = readFileSync('dist/index.html', 'utf8');
  check('app loads the built main script and styles', true,
    receipt.assets.some(path => path.endsWith('.js')) && receipt.assets.some(path => path.endsWith('.css')) &&
    receipt.assets.every(path => html.includes(path)));
  receipt.screen_head = await page.locator('meta[name=wiki-build-head]').getAttribute('content');
  check('loaded screen head', head, receipt.screen_head);
  if (native) {
    for (const state of ['restored', 'wide', 'maximized', 'returned']) {
      const geometry = JSON.parse(execFileSync('python', ['scripts/verification/layout-window.py', String(app.pid), state]));
      check(state + ' native window state', state === 'maximized', geometry.maximized);
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, geometry.client);
      await exercise(page, state, geometry);
    }
    // Supplement physical window sizes with exact desktop, wrapped and phone layouts.
    for (const [width, height] of [[1920, 1080], [800, 760], [384, 854]]) {
      await page.setViewportSize({ width, height });
      await exercise(page, 'emulated-' + width + 'x' + height, { client: [width, height], emulated: true });
    }
  } else {
    for (const [width, height] of [[768, 760], [800, 760], [1024, 760], [1280, 720], [1920, 1080], [384, 854]]) {
      await page.setViewportSize({ width, height });
      await exercise(page, width + 'x' + height, { client: [width, height] });
    }
  }
  receipt.mediaRequests = server.calls;
  check('media fixture requested', true, server.calls.some(r => r.path === '/saved.mp4'));
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log('PASS', kind, head, receipt.requests.length, 'requests', receipt.assertions.length, 'assertions', dir);
} finally {
  await browser?.close();
  app?.kill();
  http.kill();
  await server.close();
}
