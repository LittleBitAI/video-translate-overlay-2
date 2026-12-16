// Replay only normalized live diagrams, plus a local legacy worker probe, in disposable libraries.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './fixture.mjs';

const evidence = 'docs/evidence/subtitle-explainer';
const out = resolve(process.argv[2]);
const baseline = process.argv.includes('--baseline');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const ids = ['diagram-initial-2458b04f', 'diagram-followup-d2476b08'];
const diagrams = ids.map(id => JSON.parse(readFileSync(`${evidence}/${id}.json`))[0]);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const legacy = { kind: 'visual', id: 'legacy', caption: '가중합 계산', fallback: '계산 오류', initial_state: 0,
  program: `function init(n){return {state:n,view:{tag:'button',text:'계산 '+n,on:{click:'add'}}}}
  function update(n,e){return init(e.name==='add'?n+1:n)}` };

function seed(data) {
  execFileSync('python', ['scripts/verification/seed.py', data, '127.0.0.1', '8137']);
  writeFileSync(join(data, 'update-fixture.json'), '[]');
  const db = new DatabaseSync(join(data, 'app.sqlite3'));
  const schema = readFileSync('src-tauri/src/store.rs','utf8').split('CREATE TABLE IF NOT EXISTS explanation_conversation')[1].split('"')[0];
  db.exec('CREATE TABLE IF NOT EXISTS explanation_conversation' + schema);
  db.exec("ALTER TABLE video ADD COLUMN entry TEXT; UPDATE video SET entry='sample'");
  const id = 'a'.repeat(32);
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO explanation_conversation
    (id,video_key,video_entry,subtitle_version_digest,cue_seq,start_utf16,end_utf16,selected_text,
     title,source_sentence,before_json,after_json,terms_json,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, sha('http://127.0.0.1:8137/saved.mp4'), 'sample', '0'.repeat(64), 0, 0, 3, '가중합',
      'Saved attention', 'Attention', '[]', '[]', '[]', now, now);
  for (const [i, block] of [...diagrams, legacy].entries()) {
    const blocks = [{ kind: 'prose', text: ['가중합의 계산 과정입니다.', '가중치 분포를 비교합니다.', '계산 예시입니다.'][i] }, block];
    db.prepare('INSERT INTO explanation_turn VALUES (?,?,?,?,?,?)')
      .run(id, i, null, JSON.stringify({ version: 1, blocks }), 'sample' + i, now);
  }
  db.close();
}

async function check(name, exe) {
  const native = name === 'windows';
  const data = join(out, name + '-data');
  seed(data);
  const port = native ? 19687 : 18687;
  const origin = 'http://127.0.0.1:' + port;
  const env = native ? { WIKI_NATIVE_PROFILE: data, WEBVIEW2_USER_DATA_FOLDER: join(out, 'wv'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port }
    : { PORT: String(port), APP_DATA_DIR: data, VTO_DIST: resolve('dist') };
  const app = spawn(exe, native ? [] : ['--stand-ins'], { env: { ...process.env, ...env }, windowsHide: true, stdio: 'inherit' });
  let browser, page;
  try {
    for (let i = 0; i < 120; i++) {
      assert.equal(app.exitCode, null);
      if (await fetch(origin + (native ? '/json/version' : '/')).catch(() => false)) break;
      await delay(200);
    }
    if (native) {
      browser = await chromium.connectOverCDP(origin, { noDefaults: true });
      for (let i = 0; !page && i < 100; i++) {
        page = browser.contexts()[0].pages().find(p => p.url().startsWith('http://tauri.localhost'));
        if (!page) await delay(200);
      }
      await page.waitForSelector('nav');
      assert.equal(await page.evaluate(() => window.__WIKI_NATIVE_PROFILE__), sha(data));
      if (!baseline) execFileSync('pwsh', ['-NoProfile', '-File', 'scripts/verification/watch-stage.ps1', String(app.pid), '3']);
    } else {
      browser = await chromium.launch();
      page = await browser.newPage({viewport:{width:1440,height:1000}});
      await page.goto(origin);
    }
    page.setDefaultTimeout(10000);
    const receipt = { name, ids, engine: browser.version(), binary: sha(readFileSync(exe)),
      build: await page.locator('meta[name=wiki-build-head]').getAttribute('content'), checks: [] };
    if (!baseline) assert.equal(receipt.build, head);
    if (native) receipt.native = await page.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__);
    await page.getByRole('link', {name:'보관함', exact:true}).click();
    await page.getByRole('button', {name:'Saved attention 영상 열기'}).click();
    const history = async () => {
      await page.getByRole('tab', {name:'기록'}).click();
      await page.locator('.vto-history-item').first().click();
      await page.locator('.vto-answer').first().waitFor();
    };
    await history();
    const cards = page.locator('.visual-card');
    const capture = async (el, label) => {
      await el.evaluate(e => e.scrollIntoView({block:'center'}));
      await delay(300);
      await el.screenshot({path: join(out, name + '-' + label + '.png')});
    };
    if (baseline) {
      assert.equal(await cards.count(), 0);
      await capture(page.locator('.study-rail'), 'baseline');
    } else {
      if (native) assert.equal(receipt.native, head);
      assert.equal(await cards.count(), 2);
      for (const [i,d] of diagrams.entries()) {
        const card = cards.nth(i);
        for (const [j,step] of d.steps.entries()) {
          if (j) await card.getByRole('button',{name:'다음 단계'}).click();
          await card.getByText(step.note, {exact:true}).waitFor();
          assert.equal(await card.locator('g.active').count(), step.active.length);
          await capture(card, d.layout + '-' + j);
          const bounds = await card.evaluate(c => {
            const svg = c.querySelector('svg');
            const text = [...svg.querySelectorAll('text')].map(t => t.getBoundingClientRect());
            const box = svg.getBoundingClientRect();
            return { width:box.width, height:box.height, overflow:svg.parentElement.scrollWidth - svg.parentElement.clientWidth,
              clipped:text.some(r => r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom),
              overlap:text.some((r,i) => text.slice(i+1).some(s => r.left<s.right && s.left<r.right && r.top<s.bottom && s.top<r.bottom)) };
          });
          receipt.checks.push({layout:d.layout, step:j, ...bounds});
          assert(!bounds.clipped && !bounds.overlap && !bounds.overflow, JSON.stringify(bounds));
        }
      }
      await page.getByRole('button',{name:'계산 0',exact:true}).click();
      await page.getByRole('button',{name:'계산 1',exact:true}).waitFor();
      await capture(page.locator('.vto-answer').last(), 'quickjs');
      await delay(900);
      await history();
      for (const [i,d] of diagrams.entries()) await cards.nth(i).getByText(d.steps.at(-1).note).waitFor();
      await page.getByRole('button',{name:'계산 1',exact:true}).waitFor();
      receipt.quickjsUpdateAndP26Restore = true;
    }
    writeFileSync(join(out, name + (baseline ? '-baseline' : '') + '.json'), JSON.stringify(receipt,null,2)+'\n');
    console.log('PASS', name, receipt.build);
  } catch (error) {
    if (page) console.log((await page.locator('body').innerText()).slice(-600));
    throw error;
  } finally {
    await browser?.close();
    app.kill();
  }
}

mkdirSync(out);
const server = await fixture('.');
try {
  await check('browser', resolve('target/debug/vto-web.exe'));
  await check('windows', resolve(process.argv[3]));
  server.assertNoTranslation();
} finally { await server.close(); }
