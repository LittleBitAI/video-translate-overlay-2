// Run against a debug build with two unused loopback ports and a fresh output folder.
// Example: node scripts/verification/watch-stage.mjs 8621 9521 artifacts/stage9
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { release } from 'node:os';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const [fixtureArg, cdpArg, outArg] = process.argv.slice(2);
const fixture = Number(fixtureArg);
const cdp = Number(cdpArg);
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
if (![fixture, cdp].every(n => Number.isInteger(n) && n > 1024 && n < 65536) || fixture === cdp) {
  throw Error('Provide two distinct loopback ports');
}
const pageUrl = `http://127.0.0.1:${fixture}/saved.mp4`;
const profile = join(out, 'profile');
const exe = join(process.env.CARGO_TARGET_DIR || 'target', 'debug/video-translate-overlay.exe');
const digest = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const head = git('rev-parse', 'HEAD');
const clean = () => assert.equal(git('status','--porcelain','--','.',':(exclude).wiki'), '', 'uncommitted inputs');
clean();
assert(!existsSync(profile), 'use a fresh output directory');
const receipt = {
  head, timestamp: new Date().toISOString(), os: process.platform + ' ' + release(), node: process.version,
  executable: exe, sha256: digest(readFileSync(exe)), placements: [], checks: [], routes: [],
};
execFileSync('python', ['docs/evidence/subtitle-explainer-reader/scripts/prepare.py', profile, String(fixture)], {stdio: 'inherit'});
const server = spawn(process.execPath, ['docs/evidence/subtitle-explainer-reader/scripts/server.mjs', String(fixture)], { stdio: ['ignore', 'inherit', 'inherit'] });
const env = {
  ...process.env,
  WIKI_NATIVE_PROFILE: join(profile, 'data'),
  WEBVIEW2_USER_DATA_FOLDER: join(profile, 'webview'),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdp} --host-resolver-rules="MAP *.youtube.com ~NOTFOUND, MAP *.youtube-nocookie.com ~NOTFOUND"`,
};
const app = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
app.stdout.pipe(createWriteStream(join(out, 'app.log')));
app.stderr.pipe(createWriteStream(join(out, 'app.err.log')));

async function up() {
  for (let i = 0; i < 150; i++) {
    try { await fetch(`http://127.0.0.1:${cdp}/json/version`); return; } catch { await new Promise((r) => setTimeout(r, 200)); }
  }
  throw new Error('WebView2 debugging listener did not start');
}
async function until(read, ok, label, ms = 30_000) {
  const end = Date.now() + ms;
  let last;
  console.error(`[wait] ${label}`);
  do {
    try { last = await read(); if (ok(last)) { receipt.checks.push(label); return last; } } catch (e) { last = e.message; }
    await new Promise((r) => setTimeout(r, 200));
  } while (Date.now() < end);
  throw new Error(`${label}: last=${JSON.stringify(last)?.slice(0, 300)}`);
}
const invoke = (page, command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
async function attach() {
  await up();
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`, { noDefaults: true });
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const main = await until(() => pages().find((p) => /tauri\.localhost/.test(p.url()) && !p.url().includes('companion.html')), (p) => !!p, 'main page');
  return { browser, pages, main };
}
async function sitePage(pages) {
  return until(() => pages().find((p) => p.url() === pageUrl), (p) => !!p, 'site page');
}
async function companionPage(pages) {
  return until(() => pages().find(p => p.url().includes('companion.html')), Boolean, 'companion');
}
const shadow = (page, selector) => page.evaluate((selector) => {
  const host = document.querySelector('[data-vto="overlay"]');
  return host?.shadowRoot?.querySelector(selector) ? true : false;
}, selector);
try {
  const {main,pages,browser}=await attach()
  receipt.browser = browser.version()
  receipt.build = await main.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__)
  assert.equal(receipt.build, head, 'running Windows binary must match the checkout')
  receipt.profile = await until(() => main.evaluate(() => window.__WIKI_NATIVE_PROFILE__),
      hash => hash === digest(env.WIKI_NATIVE_PROFILE), 'disposable app profile')
  const initial = await main.evaluate(() => innerWidth)
  const windows=(show=0)=>JSON.parse(execFileSync('pwsh',['-NoProfile','-File','scripts/verification/watch-stage.ps1',String(app.pid),String(show)],{encoding:'utf8'}))
  const verify=async(label)=>{
    const wr=windows()
    const measured = await main.evaluate(() => {
      const pane = document.querySelector('.stage-pane')
      const rect = pane.querySelector('.video-stage > div > div').getBoundingClientRect()
      const port = pane.getBoundingClientRect()
      const header = document.querySelector('header').getBoundingClientRect().bottom
      const top = Math.max(rect.top, port.top, header)
      const bottom = Math.min(rect.bottom, port.top + pane.clientHeight, innerHeight)
      return {header, rawTop:rect.top, scroll:pane.scrollTop, dpr:devicePixelRatio,
        box:[rect.left,top,rect.width,bottom-top]}
    })
    const {dpr,box,rawTop,header,scroll}=measured
    if (label === 'scrolled') assert(scroll > 0 && rawTop < header, 'pane did not cross header')
    const coords=box.map(n=>n*dpr)
    const match = wr.children.find(a => coords.every((n, i) => Math.abs(a[i] - n) <= 2))
    if (wr.count !== 1 || !match) throw Error('stage mismatch: ' + JSON.stringify(wr))
    assert(match[1] >= Math.ceil(header*dpr), 'child overlaps header')
    receipt.placements.push({label,...measured,child:match,windows:wr.count})
  }

  await main.locator('input[data-feature=open-site]').fill(pageUrl,{timeout:12000})
  await main.locator('input[data-feature=open-site]').press('Enter')
  const site=await sitePage(pages)
  const size=()=>site.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio,document.hidden,!!document.fullscreenElement])
  await until(()=>shadow(site,'[data-vto=fullscreen]'),Boolean,'overlay')
  await site.evaluate(()=>{const v=document.querySelector('video');v.muted=true;v.currentTime=.2})
  await until(()=>site.locator('[data-vto=cost]').textContent({timeout:1500}),Boolean,'cost')
  console.log('stage',await size(),await site.locator('[data-vto=cost]').textContent())
  receipt.cost = await site.locator('[data-vto=cost]').textContent()
  await verify('opened')
  const companion=await companionPage(pages)
  for(const page of [site,companion]) {
      if(await invoke(page,'get_settings').then(()=>true,()=>false)) throw Error('settings allowed')
  }
  receipt.settingsDenied = ['site','companion']
  assert.equal(await shadow(site, '[data-vto=explain], [data-vto=history]'), false)
  assert.equal(await companion.locator('[role=dialog]').count(), 0)
  const cards = main.locator('.script-grid button:enabled')
  await until(() => cards.count(), n => n === 2, 'live script')
  await cards.nth(1).click()
  await until(() => site.locator('video').evaluate(v => v.currentTime), t => Math.abs(t - 1.5) < .05, 'native seek')
  await site.locator('video').evaluate(v => { v.currentTime = .05 })
  await until(() => cards.count(), n => n === 2, 'rewound script')
  await main.getByRole('tab',{name:'설명',exact:true}).click()
  await main.locator('.study-rail #vto-keyboard-cue').waitFor()
  await main.keyboard.press('Escape')
  await site.locator('video').evaluate(v => v.play())
  const band = companion.locator('[data-feature=companion-subtitle]')
  const points = await band.evaluate(el => {
    const text = document.createTreeWalker(el,NodeFilter.SHOW_TEXT).nextNode()
    const r = document.createRange()
    r.setStart(text,0)
    r.setEnd(text,2)
    const box = r.getBoundingClientRect()
    return [box.left + 1,box.right - 1,box.top + box.height/2]
  })
  await companion.mouse.move(points[0],points[2])
  await companion.mouse.down({button:'right'})
  await until(() => site.locator('video').evaluate(v => v.paused),Boolean,'band pause')
  await companion.mouse.move(points[1],points[2],{steps:5})
  await companion.mouse.up({button:'right'})
  await until(() => main.locator('.study-rail [role=dialog]').count(),n => n === 1,'rail handoff')
  assert.equal(await companion.locator('[role=dialog]').count(),0)
  // Fully clip the child while the rail owns Return. Check both restoration
  // and Return while still clipped, using the real stage measurement loop.
  const clip = async hidden => {
    await main.evaluate(hide => {
      const pane = document.querySelector('.stage-pane')
      pane.querySelector('.lecture-dock').style.minHeight = hide ? '180vh' : ''
      pane.scrollTop = hide ? pane.scrollHeight : 0
    }, hidden)
    await until(size, v => v[3] === hidden, hidden ? 'stage clipped' : 'stage visible')
  }
  await clip(true)
  await clip(false)
  assert.equal(await main.locator('.study-rail [role=dialog]').count(),1)
  await clip(true)
  await main.getByRole('button',{name:'영상으로 돌아가기'}).click()
  await until(() => site.locator('video').evaluate(v => !v.paused), Boolean, 'Return resumes')
  receipt.hiddenReturn = await site.evaluate(() => ({hidden:document.hidden, paused:document.querySelector('video').paused}))
  assert.deepEqual(receipt.hiddenReturn, {hidden:true, paused:false})
  await clip(false)
  await site.evaluate(async()=>{const v=document.querySelector('video');await v.play()})
  receipt.clock = await until(()=>site.evaluate(()=>document.querySelector('video').currentTime),v=>v>.4,'clock')
  await site.evaluate(()=>document.querySelector('video').pause())
  await site.bringToFront()
  await site.locator('[data-vto=fullscreen]').click({timeout:5000})
  receipt.fullscreen = await until(size,v=>v[4]&&v[0]>initial,'fullscreen')
  receipt.fontPx = await until(() => companion.evaluate(() => {
      const line = document.querySelector('[data-feature=companion-subtitle]')
      return line && parseFloat(getComputedStyle(line).fontSize)
  }), px => px > 26, 'scaled companion subtitle')
  if(await site.locator('[data-vto=cost]').isVisible()) throw Error('fullscreen cost')
  assert.equal(await main.locator('.video-stage [data-feature=job-progress]').count(), 0)
  console.log('full',await size(),await site.locator('[data-vto=cost]').isVisible())
  await site.evaluate(()=>document.exitFullscreen())
  await until(size,v=>!v[4]&&v[0]<initial,'restored')
  console.log('exit',await size(),await site.locator('[data-vto=cost]').isVisible())
  if(!await site.locator('[data-vto=cost]').isVisible()) throw Error('missing cost')
  await site.evaluate(()=>document.querySelector('video').parentElement.requestFullscreen())
  receipt.playerFullscreen = await until(size,v=>v[4]&&v[0]>initial,'player fullscreen')
  if(await site.locator('[data-vto=cost]').isVisible()) throw Error('player fullscreen cost')
  await site.evaluate(()=>document.exitFullscreen())
  await until(size,v=>!v[4]&&v[0]<initial,'player restored')
  await until(()=>site.locator('[data-vto=cost]').isVisible(),Boolean,'player cost restored')
  for(const route of ['/library','/preferences','/']){
    await main.locator('a[href="'+route+'"]').first().click({timeout:5000})
    receipt.routes.push({route, size:await until(size,v=>v[3]===(route!='/'),route)})
  }
  console.log('restored',await size())
  await verify('restored')
  const restoredWidth = (await size())[0]
  windows(3)
  await until(size,v=>v[0]>restoredWidth,'maximized stage')
  await verify('maximized')
  await main.evaluate(()=>{
    const pane = document.querySelector('.stage-pane')
    // Make the transcript tall enough to overflow even on a large display.
    pane.querySelector('.lecture-dock').style.minHeight = '100vh'
    pane.scrollTop = 90
  })
  await until(size,v=>v[1]<receipt.placements.at(-1).child[3]/v[2]-20,'pane clipping')
  await verify('scrolled')
  // Fulfil every document locally. The WebView still executes the shipped
  // initialization script on both embed origins and the marked watch page.
  receipt.offlineFallback = []
  await site.route('https://**/*', route => {
    const url = new URL(route.request().url())
    if (!route.request().isNavigationRequest()) return route.abort()
    return route.fulfill({contentType:'text/html', body:url.pathname === '/watch'
      ? '<div id="masthead-container">header</div><div id="movie_player"><video></video></div><div id="secondary">sidebar</div><div id="comments">comments</div>'
      : '<div id="movie_player"></div>'})
  })
  for (const code of [101,150,153]) {
    const host = code === 150 ? 'www.youtube-nocookie.com' : 'www.youtube.com'
    const id = 'abcdefghijk'
    await site.goto('https://' + host + '/embed/' + id + '?enablejsapi=1&playsinline=1&rel=0')
    const fallback = site.waitForURL('https://www.youtube.com/watch?v=' + id + '&vto_stage=1', {timeout:8000})
    await site.evaluate(n => {
      const error = document.createElement('div')
      error.className = 'ytp-error'
      error.textContent = 'Error ' + n
      document.body.append(error)
    }, code)
    await fallback
    const result = await site.evaluate(() => ({
      viewport:[innerWidth,innerHeight],
      nodes:['#movie_player','video','#masthead-container','#secondary','#comments'].map(selector => {
        const element = document.querySelector(selector)
        const {x,y,width,height} = element.getBoundingClientRect()
        return [x,y,width,height,getComputedStyle(element).visibility]
      })
    }))
    for (const node of result.nodes.slice(0,2)) assert.deepEqual(node,[0,0,...result.viewport,'visible'])
    for (const node of result.nodes.slice(2)) assert.equal(node[4],'hidden')
    receipt.offlineFallback.push({code,host,...result})
  }
  // Delete only the generated loopback lecture, then verify both children retire.
  const {generation: account_generation} = await invoke(main, 'get_google_account')
  const job = await invoke(main, 'get_job', {account_generation, page_url: pageUrl})
  if (job.video_key !== digest(pageUrl)) throw Error('Unexpected fixture video')
  receipt.job = {stage:job.stage, cost:job.cost_krw, videoKeyMatches:true}
  await invoke(main, 'library_action', {account_generation, action: {
      action: 'delete_video', video_key: job.video_key, confirmed: true, title: job.title
  }})
  await until(() => site.isClosed() && companion.isClosed(), Boolean, 'fixture deletion')
  execFileSync('pwsh',['-NoProfile','-Command','(Get-Process -Id '+app.pid+').CloseMainWindow()'])
  await until(()=>app.exitCode,v=>v===0,'clean exit',15000)
  clean()
  assert.equal(git('rev-parse','HEAD'),head)
  assert.equal(digest(readFileSync(exe)),receipt.sha256)
  writeFileSync(join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n')
  console.log(JSON.stringify(receipt))
  console.log('PASS Windows child playback, alignment, reader, fullscreen, routes, teardown')
} finally {
  if (app.exitCode === null) app.kill();
  server.kill();
}
