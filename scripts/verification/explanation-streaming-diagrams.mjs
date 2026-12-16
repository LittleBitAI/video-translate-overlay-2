// Replay the live streamed explanations (docs/evidence/subtitle-explainer/streaming-diagrams/turns.json)
// and a two-visual snapshot fixture in disposable libraries on Chromium (vto-web) and Windows WebView2.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './fixture.mjs';

const evidence = 'docs/evidence/subtitle-explainer/streaming-diagrams';
const out = resolve(process.argv[2]);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const live = JSON.parse(readFileSync(`${evidence}/turns.json`, 'utf8'));
const run = JSON.parse(readFileSync(`${evidence}/live-run.json`, 'utf8'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

const COUNTER = `function view(n){return {tag:'div',children:[{tag:'p',text:'현재 값: '+n},{tag:'button',attrs:{'aria-label':'더하기'},on:{click:'add'},text:'+1'}]}}
function init(input){return {state:0,view:view(0)}}
function update(state,event){var n=state+(event.name==='add'?1:0);return {state:n,view:view(n)}}`;
const STEPPER = `function view(s){return {tag:'div',children:[{tag:'p',text:'단계: '+s.step},{tag:'button',attrs:{'aria-label':'다음'},on:{click:'next'},text:'다음'}]}}
function init(input){var step=input&&typeof input.step==='number'?input.step:0;return {state:{step:step},view:view({step:step})}}
function update(state,event){var step=state.step+(event.name==='next'?1:0);return {state:{step:step},view:view({step:step})}}`;
const snapshotTurn = {
  version: 1,
  blocks: [
    { kind: 'prose', text: '두 시각 자료를 차례로 조작해 봅니다.' },
    { kind: 'visual', id: 'counter', caption: '값 세기', fallback: '그림을 표시하지 못했습니다.', program: COUNTER, initial_state: 0 },
    { kind: 'prose', text: '둘째 시각 자료입니다.' },
    { kind: 'visual', id: 'stepper', caption: '단계 넘기기', fallback: '그림을 표시하지 못했습니다.', program: STEPPER, initial_state: { step: 0 } },
  ],
};

function seed(data) {
  execFileSync('python', ['scripts/verification/seed.py', data, '127.0.0.1', '8137']);
  writeFileSync(join(data, 'update-fixture.json'), '[]');
  const db = new DatabaseSync(join(data, 'app.sqlite3'));
  const source = readFileSync('src-tauri/src/store.rs', 'utf8');
  const schema = /const SCHEMA: &str = "([\s\S]*?)";/.exec(source)[1];
  db.exec(schema);
  try { db.exec('ALTER TABLE video ADD COLUMN entry TEXT'); } catch {}
  db.exec("UPDATE video SET entry='sample'");
  const video = sha('http://127.0.0.1:8137/saved.mp4');
  const now = Date.now();
  const at = (offset) => new Date(now - offset).toISOString();
  const insertConversation = (id, passage, title, created) => {
    db.prepare(`INSERT INTO explanation_conversation
      (id,video_key,video_entry,subtitle_version_digest,cue_seq,start_utf16,end_utf16,selected_text,
       title,source_sentence,before_json,after_json,terms_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, video, 'sample', '0'.repeat(64), 0, 0, 2, passage.selected_ko, title, passage.source_sentence,
        JSON.stringify(passage.before ?? []), JSON.stringify(passage.after ?? []), JSON.stringify(passage.terms ?? []), created, created);
  };
  const insertTurn = (id, seq, question, blocks, attempt, created) => {
    db.prepare('INSERT INTO explanation_turn VALUES (?,?,?,?,?,?)')
      .run(id, seq, question, JSON.stringify(blocks), attempt, created);
  };
  const stats = Object.fromEntries(run.turns.map((t) => [t.id, t]));
  const insertAttempt = (attemptId, conversationId, kind, message, stat, created) => {
    db.prepare(`INSERT INTO explanation_attempt
      (id,conversation_id,video_key,video_entry,kind,subtitle_version_digest,message,owner,state,status,error,error_message,
       input_amount,output_amount,cost_krw,model,input_usd_per_million,output_usd_per_million,krw_per_usd,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?, 'succeeded', NULL, NULL, NULL, ?,?,?, 'gemini-3.8-flash', 0.75, 3.75, 1450, ?, ?)`)
      .run(attemptId, conversationId, video, 'sample', kind, '0'.repeat(64), message, 'fixture',
        stat?.input_tokens ?? null, stat?.output_tokens ?? null, stat?.cost_krw ?? null, created, created);
  };
  const a = 'a'.repeat(32);
  const b = 'b'.repeat(32);
  const c = 'c'.repeat(32);
  insertConversation(a, live.conversation, live.title, at(3_600_000));
  live.turns.forEach((turn, index) => {
    const attempt = index === 0 ? 'live-mla-initial' : 'live-mla-followup';
    const stat = index === 0 ? stats['stream-mla-initial'] : stats['stream-mla-followup'];
    insertTurn(a, turn.seq, turn.question, turn.blocks, attempt, at(3_600_000 - index * 1000));
    insertAttempt(attempt, a, index === 0 ? 'initial' : 'follow_up', turn.question, stat, at(3_600_000 - index * 1000));
  });
  insertConversation(b, live.second.passage, live.second.title, at(7_200_000));
  insertTurn(b, 0, null, live.second.blocks, 'live-emergent-initial', at(7_200_000));
  insertAttempt('live-emergent-initial', b, 'initial', null, stats['stream-emergent-initial'], at(7_200_000));
  const snapshotPassage = { selected_ko: '시각 자료', source_sentence: 'A visual shows the state as it changes.', before: [], after: [], terms: [] };
  insertConversation(c, snapshotPassage, 'Snapshot fixture', at(10_800_000));
  insertTurn(c, 0, null, snapshotTurn, 'fixture-snapshot', at(10_800_000));
  db.close();
}

async function check(name, exe) {
  const native = name === 'windows';
  const data = join(out, name + '-data');
  seed(data);
  const port = native ? 19688 : 18688;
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
        page = browser.contexts()[0].pages().find((p) => p.url().startsWith('http://tauri.localhost'));
        if (!page) await delay(200);
      }
      await page.waitForSelector('nav');
      assert.equal(await page.evaluate(() => window.__WIKI_NATIVE_PROFILE__), sha(data));
      execFileSync('pwsh', ['-NoProfile', '-File', 'scripts/verification/watch-stage.ps1', String(app.pid), '3']);
    } else {
      browser = await chromium.launch();
      page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      await page.goto(origin);
    }
    page.setDefaultTimeout(15000);
    const receipt = { name, engine: browser.version(), binary: sha(readFileSync(exe)),
      build: await page.locator('meta[name=wiki-build-head]').getAttribute('content'), checks: [] };
    assert.equal(receipt.build, head);
    if (native) {
      receipt.native = await page.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__);
      assert.equal(receipt.native, head);
    }
    await page.getByRole('link', { name: '보관함', exact: true }).click();
    await page.getByRole('button', { name: 'Saved attention 영상 열기' }).click();
    const openHistory = async (text) => {
      await page.getByRole('tab', { name: '기록' }).click();
      await page.getByRole('button', { name: new RegExp(text) }).click();
      await page.locator('.vto-answer').first().waitFor();
    };
    const capture = async (el, label) => {
      await el.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await delay(250);
      await el.screenshot({ path: join(out, name + '-' + label + '.png') });
    };
    const measure = async (card, label) => {
      const bounds = await card.evaluate((c) => {
        const svg = c.querySelector('svg');
        const box = svg.getBoundingClientRect();
        const texts = [...svg.querySelectorAll('text')].map((t) => t.getBoundingClientRect());
        return {
          width: box.width, height: box.height,
          overflow: svg.parentElement.scrollWidth - svg.parentElement.clientWidth,
          clipped: texts.some((r) => r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1),
          overlap: texts.some((r, i) => texts.slice(i + 1).some((s) => r.left < s.right && s.left < r.right && r.top < s.bottom && s.top < r.bottom)),
          texts: texts.length,
        };
      });
      receipt.checks.push({ label, ...bounds });
      assert.equal(bounds.clipped, false, `${label} text clipped: ${JSON.stringify(bounds)}`);
      assert.equal(bounds.overlap, false, `${label} text overlaps: ${JSON.stringify(bounds)}`);
      return bounds;
    };
    const exercise = async (cards, prefix) => {
      for (let i = 0; i < await cards.count(); i++) {
        const card = cards.nth(i);
        await card.waitFor();
        const layout = await card.locator('.visual-caption').textContent();
        const next = card.getByRole('button', { name: '다음 단계' });
        let steps = 0;
        if (await next.count()) {
          const note = () => card.locator('.visual-note').textContent();
          const first = await note();
          let changed = false;
          for (let j = 0; j < 12 && !(await next.isDisabled()); j++) {
            await next.click();
            steps++;
            if ((await note()) !== first) changed = true;
          }
          assert.ok(changed, `${prefix} card ${i} steps never changed the note`);
          assert.ok(await card.locator('g.active').count() > 0, `${prefix} card ${i} has no active highlight`);
        }
        await capture(card, `${prefix}-${i}`);
        await measure(card, `${prefix}-${i}:${layout}`);
        receipt.checks.push({ label: `${prefix}-${i}-steps`, steps });
      }
    };

    // Conversation A: the live Multi-Head Latent Attention turn plus its follow-up.
    await openHistory('멀티 헤드 잠재 어텐션');
    await page.locator('.visual-card').first().waitFor();
    receipt.checks.push({ label: 'mla-cards', cards: await page.locator('.visual-card').count() });
    await exercise(page.locator('.visual-card'), 'mla');
    await capture(page.locator('.study-rail'), 'mla-rail');

    // Conversation B: the live Emergent properties turn.
    await openHistory('창발적 속성');
    await page.locator('.visual-card').first().waitFor();
    receipt.checks.push({ label: 'emergent-cards', cards: await page.locator('.visual-card').count() });
    await exercise(page.locator('.visual-card'), 'emergent');
    await capture(page.locator('.study-rail'), 'emergent-rail');

    // Conversation C: two QuickJS visuals keep one live worker and show the other's static snapshot.
    await openHistory('시각 자료');
    const figures = page.locator('.vto-visual');
    await figures.nth(1).waitFor();
    await figures.nth(0).locator('.vto-visual-stage').getByText('현재 값: 0').waitFor();
    await figures.nth(1).locator('.vto-visual-activate').click();
    await figures.nth(1).locator('.vto-visual-stage').getByText('단계: 0').waitFor();
    await figures.nth(0).locator('.vto-visual-snapshot:not([hidden])').waitFor();
    assert.ok((await figures.nth(0).locator('.vto-visual-snapshot').textContent()).includes('현재 값: 0'));
    assert.equal(await figures.nth(0).locator('button.vto-visual-activate').count(), 1);
    assert.equal(await figures.nth(0).locator('.vto-visual-stage button').count(), 0);
    assert.equal(await figures.nth(1).locator('.vto-visual-stage button').count(), 1);
    await figures.nth(1).locator('.vto-visual-stage').getByRole('button', { name: '다음' }).click();
    await figures.nth(1).locator('.vto-visual-stage').getByText('단계: 1').waitFor();
    await capture(page.locator('.vto-answer').last(), 'snapshot-second-live');
    await figures.nth(0).locator('.vto-visual-activate').click();
    await figures.nth(0).locator('.vto-visual-stage').getByText('현재 값: 0').waitFor();
    await figures.nth(1).locator('.vto-visual-snapshot:not([hidden])').getByText('단계: 1').waitFor();
    receipt.checks.push({ label: 'snapshot', visibleTogether: true, restoredState: true });
    await capture(page.locator('.vto-answer').last(), 'snapshot-first-live');
    writeFileSync(join(out, name + '.json'), JSON.stringify(receipt, null, 2) + '\n');
    console.log('PASS', name, receipt.build);
  } catch (error) {
    if (page) console.log((await page.locator('body').innerText()).slice(-800));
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
  await check('browser', resolve('target/debug/vto-web.exe'));
  if (!process.argv.includes('--browser-only')) await check('windows', resolve(process.argv[3]));
  server.assertNoTranslation();
} finally { await server.close(); }
