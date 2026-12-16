// Replay the live streamed explanations (docs/evidence/subtitle-explainer/streaming-diagrams/turns.json)
// and a two-visual snapshot fixture in disposable libraries on Chromium (vto-web) and Windows WebView2.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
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

/** A local Gemini stand-in that streams a follow-up with a diagram slot. */
async function startStreamingProvider() {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const path = req.url ?? '';
    if (req.method === 'GET') {
      calls.push({ method: 'GET', path });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'models/gemini-3.8-flash' }] }));
      return;
    }
    const data = JSON.parse(body || '{}');
    if (path.includes(':streamGenerateContent')) {
      const order = JSON.parse(data.contents?.[0]?.parts?.[0]?.text ?? '{}');
      calls.push({ method: 'POST', path: path.split('?')[0], task: order.task, at: Date.now() });
      const envelope = { version: 1, blocks: [
        { kind: 'prose', text: '후속 질문에 스트림으로 답합니다. 먼저 두 방식을 나란히 놓고 봅니다.' },
        { kind: 'diagram_slot', id: 'native-compare', caption: '두 방식 비교', concept: '비교', sentence: '표준 어텐션과 잠재 어텐션을 같은 기준으로 비교합니다.' },
        { kind: 'prose', text: '그림처럼 잠재 어텐션은 캐시를 줄이면서 계산을 조금 늘립니다.' },
      ] };
      const text = JSON.stringify(envelope);
      const size = Math.ceil(text.length / 16);
      const pieces = [];
      for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size));
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'close' });
      // Hold the stream after the slot block completes so the live diagram
      // stays on screen before the trailing prose and the final result.
      const gapAt = text.indexOf('그림처럼 잠재');
      let sent = 0;
      let gapped = false;
      for (let i = 0; i < pieces.length; i++) {
        const event = { candidates: [{ content: { role: 'model', parts: [{ text: pieces[i] }] } }] };
        if (i === pieces.length - 1) event.usageMetadata = { promptTokenCount: 900, candidatesTokenCount: 120, thoughtsTokenCount: 20 };
        res.write(`data: ${JSON.stringify(event)}\n\n`);
        sent += pieces[i].length;
        await delay(70);
        if (!gapped && gapAt >= 0 && sent >= gapAt) {
          gapped = true;
          await delay(1500);
        }
      }
      res.end();
      return;
    }
    if (path.includes('/v1beta/decisions')) {
      const input = JSON.parse(data.input ?? '{}');
      calls.push({ method: 'POST', path: '/v1beta/decisions', concept: input.concept, at: Date.now() });
      await delay(150);
      const criteria = data.questions?.diagram?.criteria ?? {};
      const key = Object.entries(criteria).find(([, value]) => String(value).includes('contrasted on the same attributes'))?.[0] ?? 'opt_a';
      const probabilities = Object.fromEntries(Object.keys(criteria).map((option) => [option, option === key ? 0.9 : 0.01]));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        answers: { diagram: { type: 'choice', choice: key, probabilities, confidence: 0.9 } },
        usage: { total_input_tokens: 320, input_tokens_by_modality: [{ modality: 'text', tokens: 320 }], total_output_tokens: 0, total_tokens: 320 },
      }));
      return;
    }
    if (path.includes(':generateContent')) {
      const order = JSON.parse(data.contents?.[0]?.parts?.[0]?.text ?? '{}');
      calls.push({ method: 'POST', path: path.split('?')[0], task: order.task, layout: order.layout, at: Date.now() });
      await delay(250);
      const id = order.slot?.id ?? 'd1';
      const caption = order.slot?.caption ?? '그림';
      let block;
      if (order.task === 'make_visual') {
        block = { kind: 'visual', id, caption, fallback: '그림을 표시하지 못했습니다.',
          program: "function init(input){return {state:0,view:{tag:'p',text:'값 0'}}} function update(state,event){return {state:state,view:{tag:'p',text:'값 '+state}}}",
          initial_state: 0 };
      } else {
        block = { kind: 'diagram', id, caption, layout: 'compare',
          nodes: [{ id: 'a', label: '표준 어텐션' }, { id: 'b', label: '잠재 어텐션' }],
          attributes: [{ label: '캐시 크기', values: { a: '큼', b: '작음' } }, { label: '계산량', values: { a: '적음', b: '조금 많음' } }],
          steps: [{ note: '표준 방식', active: ['a'] }, { note: '잠재 방식', active: ['b'] }] };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(block) }] } }],
        usageMetadata: { promptTokenCount: 700, candidatesTokenCount: 100, thoughtsTokenCount: 20 },
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, calls, close: () => new Promise((done) => server.close(done)) };
}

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
  const provider = native ? await startStreamingProvider() : null;
  seed(data);
  if (provider) writeFileSync(join(data, 'gemini_base_url.txt'), provider.url);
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
      const storedKey = await page.evaluate(async (apiKey) => {
        try {
          return await window.__TAURI_INTERNALS__.invoke('put_api_key', { api_key: apiKey });
        } catch (error) {
          return { error: error?.message ?? String(error) };
        }
      }, 'AIza' + 'v'.repeat(35));
      assert.ok(storedKey && !storedKey.error, `put_api_key failed: ${JSON.stringify(storedKey)}`);
      receipt.apiKeyStored = true;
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

    if (native && provider) {
      await openHistory('멀티 헤드 잠재 어텐션');
      await page.locator('.visual-card').first().waitFor();
      const before = await page.locator('.visual-card').count();
      await page.locator('[data-feature="explanation-follow-up"]').fill('다른 그림으로 비교해 주세요.');
      const started = Date.now();
      await page.locator('[data-feature="explanation-send"]').click();
      const liveAnswer = page.locator('[data-feature="explanation-stream"]');
      await liveAnswer.waitFor();
      await liveAnswer.getByText('후속 질문에 스트림으로 답합니다', { exact: false }).first().waitFor();
      const proseMs = Date.now() - started;
      await page.locator('[data-feature="diagram-loading"]').waitFor();
      const loaderMs = Date.now() - started;
      await liveAnswer.locator('.visual-card').first().waitFor();
      const blockMs = Date.now() - started;
      await liveAnswer.getByText('그림처럼 잠재 어텐션은', { exact: false }).first().waitFor();
      const afterMs = Date.now() - started;
      const liveText = await liveAnswer.textContent();
      await liveAnswer.waitFor({ state: 'detached' });
      const finalMs = Date.now() - started;
      await page.getByText('그림처럼 잠재 어텐션은 캐시를 줄이면서 계산을 조금 늘립니다.', { exact: false }).first().waitFor();
      const cards = await page.locator('.visual-card').count();
      const bodyText = await page.textContent('body');
      const streamed = {
        transport: 'tauri-ipc-channel',
        proseMs, loaderMs, blockMs, afterMs, finalMs,
        proseBeforeLoader: proseMs <= loaderMs,
        loaderBeforeBlock: loaderMs <= blockMs,
        blockBeforeTrailingProse: blockMs <= afterMs,
        liveTextHadProseBlockAndTrailingProse: ['후속 질문에 스트림으로 답합니다', '캐시 크기', '그림처럼 잠재 어텐션은'].every((part) => liveText.includes(part)),
        storedTurn: cards === before + 1 && bodyText.includes('그림처럼 잠재 어텐션은 캐시를 줄이면서 계산을 조금 늘립니다.'),
        providerCalls: provider.calls.map((call) => [call.method, call.path, call.task, call.layout, call.concept].filter(Boolean).join(' ')),
      };
      assert.ok(streamed.proseBeforeLoader, JSON.stringify(streamed));
      assert.ok(streamed.loaderBeforeBlock, JSON.stringify(streamed));
      assert.ok(streamed.blockBeforeTrailingProse, JSON.stringify(streamed));
      assert.ok(streamed.liveTextHadProseBlockAndTrailingProse && streamed.storedTurn, JSON.stringify(streamed));
      assert.ok(provider.calls.some((call) => call.path.includes(':streamGenerateContent')), 'no streamed call reached the stand-in');
      assert.ok(provider.calls.some((call) => call.path.includes('/v1beta/decisions')), 'the slot was not routed');
      assert.ok(provider.calls.some((call) => call.task === 'make_diagram' && call.layout === 'compare'), 'no diagram was generated');
      receipt.streamed = streamed;
      receipt.checks.push({ label: 'native-streamed-followup', proseBeforeLoader: streamed.proseBeforeLoader, loaderBeforeBlock: streamed.loaderBeforeBlock, storedTurn: streamed.storedTurn });
      await capture(page.locator('.study-rail'), 'stream-final');
      await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('delete_api_key', {})).catch(() => {});
    }
    writeFileSync(join(out, name + '.json'), JSON.stringify(receipt, null, 2) + '\n');
    console.log('PASS', name, receipt.build);
  } catch (error) {
    if (page) console.log((await page.locator('body').innerText()).slice(-800));
    throw error;
  } finally {
    await browser?.close();
    app.kill();
    await provider?.close();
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
