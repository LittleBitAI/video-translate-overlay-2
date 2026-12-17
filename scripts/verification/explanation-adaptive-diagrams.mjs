// Replay the stored mla-1 flow turn and a branching DiT-style flow diagram in
// disposable libraries on Chromium (vto-web) and the packaged Windows WebView2.
// Each flow card is measured at the natural rail width (narrow) and with the
// Watch grid's rail column widened so the card reports a ~900 px reading pane.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './fixture.mjs';

const stored = 'docs/evidence/subtitle-explainer/streaming-diagrams';
const out = resolve(process.argv[2]);
const baseline = process.argv.includes('--baseline');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const live = JSON.parse(readFileSync(`${stored}/turns.json`, 'utf8'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

const mlaTurn = live.turns[1];
const mlaFlow = mlaTurn.blocks.blocks.find((block) => block.kind === 'diagram' && block.layout === 'flow');
assert.ok(mlaFlow, 'the stored mla-1 follow-up turn has no flow diagram');
const mlaCaption = mlaFlow.caption;

const DIT = {
  kind: 'diagram',
  id: 'dit-block',
  caption: '확산 변환기(DiT)의 조건부 블록 구조',
  layout: 'flow',
  nodes: [
    { id: 'latent', label: '입력 잠재 벡터', tone: 'neutral' },
    { id: 'patch', label: '패치 임베딩', tone: 'primary' },
    { id: 'cond', label: '타임스텝 조건', tone: 'accent' },
    { id: 'block1', label: 'DiT 블록 LayerNorm', tone: 'primary' },
    { id: 'block2', label: 'DiT 블록 2', tone: 'primary' },
    { id: 'unpatch', label: '역패치화', tone: 'neutral' },
    { id: 'output', label: '출력 이미지', tone: 'accent' },
  ],
  edges: [
    { from: 'latent', to: 'patch', label: '패치 분할' },
    { from: 'patch', to: 'block1', label: '토큰 임베딩' },
    { from: 'cond', to: 'block1', label: 'AdaLN 변조' },
    { from: 'cond', to: 'block2', label: 'AdaLN 변조' },
    { from: 'block1', to: 'block2', label: '잔차 연결' },
    { from: 'patch', to: 'block2', label: '원본 토큰' },
    { from: 'block2', to: 'unpatch', label: '노이즈 예측' },
    { from: 'unpatch', to: 'output', label: '역패치' },
  ],
  steps: [
    { note: '조건 임베딩이 각 블록의 스케일과 편향을 정합니다.', active: ['cond', 'block1'] },
    { note: '원본 토큰이 둘째 블록으로도 전달됩니다.', active: ['patch', 'block2'] },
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
  const insertAttempt = (attemptId, conversationId, kind, message, created) => {
    db.prepare(`INSERT INTO explanation_attempt
      (id,conversation_id,video_key,video_entry,kind,subtitle_version_digest,message,owner,state,status,error,error_message,
       input_amount,output_amount,cost_krw,model,input_usd_per_million,output_usd_per_million,krw_per_usd,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?, 'succeeded', NULL, NULL, NULL, ?,?,?, 'gemini-3.8-flash', 0.75, 3.75, 1450, ?, ?)`)
      .run(attemptId, conversationId, video, 'sample', kind, '0'.repeat(64), message, 'fixture',
        1200, 300, 1.5, created, created);
  };
  const a = 'a'.repeat(32);
  const b = 'b'.repeat(32);
  insertConversation(a, live.conversation, live.title, at(3_600_000));
  live.turns.forEach((turn, index) => {
    const attempt = index === 0 ? 'live-mla-initial' : 'live-mla-followup';
    insertTurn(a, turn.seq, turn.question, turn.blocks, attempt, at(3_600_000 - index * 1000));
    insertAttempt(attempt, a, index === 0 ? 'initial' : 'follow_up', turn.question, at(3_600_000 - index * 1000));
  });
  const ditPassage = {
    selected_ko: '확산 변환기 구조',
    source_sentence: 'A diffusion transformer block conditions its layers on the timestep embedding.',
    before: [], after: [], terms: [],
  };
  insertConversation(b, ditPassage, 'Diffusion Transformer', at(7_200_000));
  insertTurn(b, 0, null, {
    version: 1,
    blocks: [
      { kind: 'prose', text: '확산 변환기(DiT)는 잠재 벡터를 패치로 나눈 뒤 조건 임베딩으로 각 블록을 조절합니다.' },
      DIT,
    ],
  }, 'fixture-dit', at(7_200_000));
  insertAttempt('fixture-dit', b, 'initial', null, at(7_200_000));
  db.close();
}

async function check(name, exe) {
  const native = name === 'windows';
  const data = join(out, name + '-data');
  seed(data);
  const port = native ? 19690 : 18690;
  const origin = 'http://127.0.0.1:' + port;
  const env = native ? { WIKI_NATIVE_PROFILE: data, WEBVIEW2_USER_DATA_FOLDER: join(out, 'wv'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port }
    : { PORT: String(port), APP_DATA_DIR: data, VTO_DIST: resolve('dist') };
  const app = spawn(exe, native ? [] : ['--stand-ins'], { env: { ...process.env, ...env }, windowsHide: true, stdio: 'inherit' });
  let browser, page;
  const logs = [];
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
    page.setDefaultTimeout(20000);
    page.on('console', (message) => logs.push({ type: message.type(), text: message.text(), url: message.location().url }));
    page.on('pageerror', (error) => logs.push({ type: 'pageerror', text: String(error) }));

    const receipt = {
      name,
      engine: browser.version(),
      binary: sha(readFileSync(exe)),
      build: await page.locator('meta[name=wiki-build-head]').getAttribute('content'),
      checks: [],
    };
    if (!baseline) assert.equal(receipt.build, head);
    if (native) receipt.native = await page.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__);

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
    const setWide = async (wide) => {
      await page.evaluate((on) => {
        const main = document.querySelector('.workbench');
        main.style.gridTemplateColumns = on ? 'minmax(0, 68fr) 980px' : '';
      }, wide);
      await delay(250);
    };
    const measure = (card) => card.evaluate((c) => {
      const svg = c.querySelector('svg');
      const stage = svg.parentElement;
      const box = svg.getBoundingClientRect();
      const texts = [...svg.querySelectorAll('text')].map((t) => t.getBoundingClientRect());
      const rects = [...svg.querySelectorAll('g rect')].map((r) => r.getBoundingClientRect());
      const xs = rects.map((r) => r.left + r.width / 2);
      const ys = rects.map((r) => r.top + r.height / 2);
      const spreadX = Math.max(...xs) - Math.min(...xs);
      const spreadY = Math.max(...ys) - Math.min(...ys);
      const tight = [...svg.querySelectorAll('path')].every((path) => {
        const length = path.getTotalLength();
        const matrix = path.getScreenCTM();
        for (let d = 0; d <= length; d += 2) {
          const at = path.getPointAtLength(d);
          const point = new DOMPoint(at.x, at.y).matrixTransform(matrix);
          const inside = rects.some((r) => point.x > r.left + 1 && point.x < r.right - 1 && point.y > r.top + 1 && point.y < r.bottom - 1);
          if (inside) return false;
        }
        return true;
      });
      return {
        width: box.width,
        height: box.height,
        sceneWidth: Number(svg.getAttribute('width')),
        sceneHeight: Number(svg.getAttribute('height')),
        stageWidth: stage.clientWidth,
        overflow: stage.scrollWidth - stage.clientWidth,
        clipped: texts.some((r) => r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1),
        overlap: texts.some((r, i) => texts.slice(i + 1).some((s) => r.left < s.right && s.left < r.right && r.top < s.bottom && s.top < r.bottom)),
        texts: texts.length,
        boxes: rects.length,
        minBoxWidth: Math.round(Math.min(...rects.map((r) => r.width)) * 10) / 10,
        orientation: spreadX > spreadY ? 'horizontal' : 'vertical',
        routesOffBoxes: tight,
      };
    });

    const replay = async (prefix, historyText, caption, turns) => {
      await openHistory(historyText);
      const card = page.locator('.visual-card').filter({ has: page.locator('.visual-caption', { hasText: caption }) }).first();
      await card.waitFor();
      for (const mode of ['narrow', 'wide']) {
        await setWide(mode === 'wide');
        const previous = card.getByRole('button', { name: '이전 단계' });
        while (await previous.isEnabled().catch(() => false)) await previous.click();
        for (let step = 0; step < turns; step++) {
          if (step) await card.getByRole('button', { name: '다음 단계' }).click();
          await card.locator('.visual-step-badge').filter({ hasText: `단계 ${step + 1} / ${turns}` }).waitFor();
          await delay(150);
          const bounds = await measure(card);
          await capture(card, `${prefix}-${mode}-${step}`);
          receipt.checks.push({ label: `${prefix}:${mode}:${step}`, ...bounds });
          if (baseline) continue;
          assert.equal(bounds.overflow, 0, `${prefix} ${mode} step ${step} overflows: ${JSON.stringify(bounds)}`);
          assert.equal(bounds.sceneWidth <= bounds.stageWidth + 0.5, true, `${prefix} ${mode} scene wider than stage: ${JSON.stringify(bounds)}`);
          assert.equal(bounds.clipped, false, `${prefix} ${mode} step ${step} clips text: ${JSON.stringify(bounds)}`);
          assert.equal(bounds.overlap, false, `${prefix} ${mode} step ${step} overlaps text: ${JSON.stringify(bounds)}`);
          assert.equal(bounds.routesOffBoxes, true, `${prefix} ${mode} step ${step} routes a path through a box: ${JSON.stringify(bounds)}`);
          if (mode === 'narrow') assert.equal(bounds.orientation, 'vertical', `${prefix} narrow is not top to bottom`);
          else {
            assert.equal(bounds.orientation, 'horizontal', `${prefix} wide is not left to right`);
            assert.ok(bounds.minBoxWidth >= 119, `${prefix} wide boxes narrow to ${bounds.minBoxWidth}`);
          }
        }
      }
      await setWide(false);
    };

    await replay('mla', '멀티 헤드 잠재 어텐션', mlaCaption, 2);
    await replay('dit', '확산 변환기 구조', DIT.caption, 2);

    receipt.logs = logs;
    // The browser host reads the absent stored summary over HTTP; the API's
    // documented "no summary yet" reply is a 404 the screen expects.
    const expected = (entry) => entry.type === 'error' && /\/summary$/.test(entry.url ?? '');
    const errors = logs.filter((entry) => (entry.type === 'error' || entry.type === 'pageerror') && !expected(entry));
    receipt.unexpectedLogs = errors;
    writeFileSync(join(out, name + (baseline ? '-baseline' : '') + '.json'), JSON.stringify(receipt, null, 2) + '\n');
    if (!baseline) assert.deepEqual(errors, [], 'runtime console errors: ' + JSON.stringify(errors));
    console.log('PASS', name, receipt.build, `${logs.length} log lines, ${errors.length} unexpected errors`);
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
