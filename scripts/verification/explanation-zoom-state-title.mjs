// Verify the 설명 tab's 확대/축소, the tab switch that keeps a streamed answer,
// the DB-backed delete with retained billing rows, and the generated topic_title
// with its quote chip, on Chromium (vto-web --stand-ins) and on Windows WebView2.
//
//   node scripts/verification/explanation-zoom-state-title.mjs <out-dir> [windows exe]
//
// The browser host's Gemini is vto-web's own stand-in (it streams one prose
// answer); the Windows host talks to a local streaming provider written here.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawn } from 'node:child_process';
import { createWriteStream, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fixture } from './fixture.mjs';

const out = resolve(process.argv[2]);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const PAGE = 'http://127.0.0.1:8137';
const TITLE = '어텐션의 가중합';

const STREAMED = {
  version: 1,
  topic_title: TITLE,
  blocks: [
    { kind: 'prose', text: '선택한 표현은 어텐션의 가중합을 가리킵니다. ' },
    { kind: 'prose', text: '쿼리와 키의 유사도가 각 값에 더해질 가중치를 정합니다.' },
  ],
};

/** A local Gemini stand-in that streams one explanation answer in slow frames. */
async function startProvider() {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const path = req.url ?? '';
    calls.push({ method: req.method, path, at: Date.now() });
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'models/gemini-3.8-flash' }] }));
      return;
    }
    if (path.includes(':streamGenerateContent')) {
      const text = JSON.stringify(STREAMED);
      const size = Math.ceil(text.length / 16);
      const pieces = [];
      for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size));
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'close' });
      for (let i = 0; i < pieces.length; i++) {
        const event = { candidates: [{ content: { role: 'model', parts: [{ text: pieces[i] }] } }] };
        if (i === pieces.length - 1) event.usageMetadata = { promptTokenCount: 1200, candidatesTokenCount: 200, thoughtsTokenCount: 20 };
        res.write(`data: ${JSON.stringify(event)}\n\n`);
        if (i < pieces.length - 1) await delay(150);
      }
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, calls, close: () => new Promise((done) => server.close(done)) };
}

/** A disposable library: two seeded conversations, one with a topic title and one older row without it. */
function seed(data) {
  execFileSync('python', ['scripts/verification/seed.py', data, '127.0.0.1', '8137']);
  writeFileSync(join(data, 'update-fixture.json'), '[]');
  const db = new DatabaseSync(join(data, 'app.sqlite3'));
  const source = readFileSync('src-tauri/src/store.rs', 'utf8');
  const schema = /const SCHEMA: &str = "([\s\S]*?)";/.exec(source)[1];
  db.exec(schema);
  try { db.exec('ALTER TABLE video ADD COLUMN entry TEXT'); } catch {}
  db.exec("UPDATE video SET entry='sample'");
  const video = sha(`${PAGE}/saved.mp4`);
  const now = Date.now();
  const at = (offset) => new Date(now - offset).toISOString();
  const insertConversation = (id, topicTitle, selected, created) => {
    db.prepare(`INSERT INTO explanation_conversation
      (id,video_key,video_entry,subtitle_version_digest,cue_seq,start_utf16,end_utf16,selected_text,
       title,source_sentence,before_json,after_json,terms_json,created_at,updated_at,topic_title)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, video, 'sample', '0'.repeat(64), 0, 0, 2, selected, 'Saved attention', 'Attention is all you need.',
        '[]', '[]', '[]', created, created, topicTitle);
  };
  const insertTurn = (id, seq, blocks, attempt, created) => {
    db.prepare('INSERT INTO explanation_turn VALUES (?,?,?,?,?,?)').run(id, seq, null, JSON.stringify(blocks), attempt, created);
  };
  const insertAttempt = (attemptId, conversationId, cost, created) => {
    db.prepare(`INSERT INTO explanation_attempt
      (id,conversation_id,video_key,video_entry,kind,subtitle_version_digest,message,owner,state,status,error,error_message,
       input_amount,output_amount,cost_krw,model,input_usd_per_million,output_usd_per_million,krw_per_usd,created_at,updated_at)
      VALUES (?,?,?,?, 'initial', ?, NULL, 'fixture', 'succeeded', NULL, NULL, NULL, 1200, 200, ?, 'gemini-3.8-flash', 0.75, 3.75, 1450, ?, ?)`)
      .run(attemptId, conversationId, video, 'sample', '0'.repeat(64), cost, created, created);
  };
  const a = 'a'.repeat(32);
  const b = 'b'.repeat(32);
  insertConversation(a, '저장된 설명의 주제', '저장된 어텐션 자막입니다.', at(60_000));
  insertTurn(a, 0, { version: 1, blocks: [{ kind: 'prose', text: '저장해 둔 설명 문단입니다.' }] }, 'fixture-a', at(60_000));
  insertAttempt('fixture-a', a, 3.4, at(60_000));
  insertConversation(b, null, '원래 시각을 유지합니다.', at(3_600_000));
  insertTurn(b, 0, { version: 1, blocks: [{ kind: 'prose', text: '제목 없이 저장한 옛 대화입니다.' }] }, 'fixture-b', at(3_600_000));
  insertAttempt('fixture-b', b, 1.2, at(3_600_000));
  // A stored summary so opening the 요약 tab reads it instead of an empty library's 404.
  db.prepare('INSERT INTO summary (video_key,body,input_amount,output_amount,cost_krw,updated_at,video_entry) VALUES (?,?,?,?,?,?,?)')
    .run(video, JSON.stringify({ gist: '어텐션이 문장 속 토큰들을 서로 어떻게 이어 주는지 설명하는 강의입니다.',
      key_points: ['각 토큰은 쿼리, 키, 값을 만듭니다.', '가중치로 값을 더해 새 표현을 얻습니다.'],
      topics: ['attention'], level: 'beginner', prerequisites: ['행렬 곱셈'], next_topics: ['multi-head attention'] }),
      1200, 300, 0.5, at(120_000), 'sample');
  db.close();
}

/** Counts the explanation rows the delete either removed or kept. */
function rows(data, id) {
  const db = new DatabaseSync(join(data, 'app.sqlite3'));
  const one = (sql, ...args) => Object.values(db.prepare(sql).get(...args))[0];
  const result = {
    conversations: one('SELECT COUNT(*) FROM explanation_conversation'),
    turns: one('SELECT COUNT(*) FROM explanation_turn WHERE conversation_id=?', id),
    artifacts: one('SELECT COUNT(*) FROM explanation_artifact WHERE conversation_id=?', id),
    states: one('SELECT COUNT(*) FROM explanation_state WHERE conversation_id=?', id),
    attempts: one('SELECT COUNT(*) FROM explanation_attempt'),
    retained: db.prepare("SELECT conversation_id, error, state, cost_krw FROM explanation_attempt WHERE error='explanation_deleted' ORDER BY id").all(),
  };
  db.close();
  return result;
}

async function check(name, exe, provider) {
  const native = name === 'windows';
  const data = join(out, name + '-data');
  const providerForHost = native ? provider : null;
  seed(data);
  if (providerForHost) writeFileSync(join(data, 'gemini_base_url.txt'), providerForHost.url);
  const port = native ? 19688 : 18688;
  const origin = 'http://127.0.0.1:' + port;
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
      execFileSync('pwsh', ['-NoProfile', '-File', 'scripts/verification/watch-stage.ps1', String(app.pid), '3']);
      const stored = await page.evaluate(async (apiKey) => {
        try { return await window.__TAURI_INTERNALS__.invoke('put_api_key', { api_key: apiKey }); }
        catch (error) { return { error: error?.message ?? String(error) }; }
      }, 'AIza' + 'v'.repeat(35));
      assert.ok(stored && !stored.error, `put_api_key failed: ${JSON.stringify(stored)}`);
    } else {
      browser = await chromium.launch();
      page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      await page.goto(origin);
    }
    page.setDefaultTimeout(20000);
    const consoleErrors = [];
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    page.on('pageerror', (error) => consoleErrors.push(String(error)));
    const receipt = { name, engine: browser.version(), binary: sha(readFileSync(exe)), build: await page.locator('meta[name=wiki-build-head]').getAttribute('content'), checks: [] };
    assert.equal(receipt.build, head);
    if (native) {
      receipt.native = await page.evaluate(() => window.__WIKI_NATIVE_BUILD_HEAD__);
      assert.equal(receipt.native, head);
    }
    const cost = async () => {
      if (native) {
        const status = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_google_account', {}));
        return page.evaluate(({ url, generation }) => window.__TAURI_INTERNALS__.invoke('get_job', { page_url: url, account_generation: generation }),
          { url: `${PAGE}/saved.mp4`, generation: status.generation });
      }
      return page.evaluate((url) => fetch('/jobs?page_url=' + encodeURIComponent(url)).then((r) => r.json()), `${PAGE}/saved.mp4`);
    };
    const shot = (label) => page.screenshot({ path: join(out, `${name}-${label}.png`) });

    // Open the saved lecture from the library.
    await page.getByRole('link', { name: '보관함', exact: true }).click();
    await page.getByRole('button', { name: 'Saved attention 영상 열기' }).click();
    await page.locator('.study-rail [role="tab"]').first().waitFor();

    // 1. 기록 lists both conversations by heading: topic_title, and selected_text for the older row.
    await page.getByRole('tab', { name: '기록', exact: true }).click();
    await page.locator('[data-feature="explanation-history-entry"]').first().waitFor();
    const headings = await page.locator('.vto-history-text').allTextContents();
    assert.deepEqual(headings, ['저장된 설명의 주제', '원래 시각을 유지합니다.'], 'history headings');
    const listChip = page.locator('[data-feature="explanation-history-original"]').first();
    const listChipText = (await listChip.textContent()).trim();
    assert.equal(listChipText, '0:00 · 원문');
    await listChip.click();
    await page.locator('[data-feature="explanation-history-quote"]').waitFor();
    const listQuote = (await page.locator('[data-feature="explanation-history-quote"]').textContent()).trim();
    assert.ok(listQuote.includes('저장된 어텐션 자막입니다.'), listQuote);
    receipt.checks.push({ label: 'history-headings', headings, chip: listChipText, quote: listQuote });

    // 2. Opening the conversation: heading, chip and the original quote toggle.
    await page.locator('[data-feature="explanation-history-entry"]').first().click();
    await page.locator('#vto-follow-up').waitFor();
    const heading = (await page.locator('[data-feature="explanation-title"]').textContent()).trim();
    assert.equal(heading, '저장된 설명의 주제');
    const headChip = page.locator('[data-feature="explanation-original"]');
    assert.equal((await headChip.textContent()).trim(), '0:00 · 원문');
    await headChip.click();
    const quote = (await page.locator('[data-feature="explanation-selection"]').textContent()).trim();
    assert.ok(quote.includes('저장된 어텐션 자막입니다.'), quote);
    await shot('title-chip');
    await headChip.click();
    assert.equal(await page.locator('[data-feature="explanation-selection"]').count(), 0);
    receipt.checks.push({ label: 'detail-heading', heading, chip: '0:00 · 원문', quote });

    // 3. A stored conversation survives switching to 요약 and back.
    await page.getByRole('tab', { name: '요약', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('[data-feature="explanation-reader"]'));
    await page.getByRole('tab', { name: '설명', exact: true }).click();
    await page.locator('[data-feature="explanation-title"]').waitFor();
    assert.equal((await page.locator('[data-feature="explanation-title"]').textContent()).trim(), '저장된 설명의 주제');
    assert.ok((await page.locator('.vto-turns').textContent()).includes('저장해 둔 설명 문단입니다.'));
    receipt.checks.push({ label: 'tabs-keep-stored-conversation' });

    // 4. A streamed answer: its topic title arrives while the stream is open, and switching
    // tabs mid-stream neither aborts it nor asks again.
    await page.getByRole('button', { name: '+ 새 대화', exact: true }).click();
    await page.locator('#vto-keyboard-cue button').first().waitFor();
    await page.getByRole('button', { name: '자막 전체 설명', exact: true }).click();
    await page.locator('[data-feature="explanation-stream"]').waitFor();
    await page.waitForFunction((title) => document.querySelector('[data-feature="explanation-title"]')?.textContent?.trim() === title, TITLE);
    const streamedTitleMs = Date.now();
    const liveBefore = (await page.locator('[data-feature="explanation-stream"]').textContent()).trim();
    await page.getByRole('tab', { name: '기록', exact: true }).click();
    await page.locator('[role="dialog"][aria-label="설명 기록"]').waitFor();
    await delay(250);
    await page.getByRole('tab', { name: '설명', exact: true }).click();
    const live = page.locator('[data-feature="explanation-stream"]');
    const stillLive = await live.count();
    const liveMid = stillLive ? (await live.textContent()).trim() : '';
    assert.equal(stillLive, 1, 'the stream was no longer live after switching tabs');
    await page.waitForFunction(() => !document.querySelector('[data-feature="explanation-stream"]') && document.querySelector('[data-feature="explanation-cost"]'));
    const storedTitle = (await page.locator('[data-feature="explanation-title"]').textContent()).trim();
    assert.equal(storedTitle, TITLE);
    const stored = await page.locator('.vto-turns').textContent();
    assert.ok(stored.includes('쿼리와 키의 유사도가 각 값에 더해질 가중치를 정합니다.'), stored);
    assert.ok(liveMid.length >= liveBefore.length, `stream restarted: ${liveBefore} -> ${liveMid}`);
    await shot('streamed-title');
    if (native) {
      const streams = provider.calls.filter((call) => call.path.includes(':streamGenerateContent')).length;
      assert.equal(streams, 1, 'the tab switch aborted and repeated the stream');
      receipt.checks.push({ label: 'stream-not-aborted', streamCalls: streams, titleMs: streamedTitleMs, liveBefore, liveMid, stillLive });
    } else {
      receipt.checks.push({ label: 'stream-not-aborted', titleMs: streamedTitleMs, liveBefore, liveMid, stillLive });
    }

    // 5. 기록 now holds the new conversation first, by its generated title.
    await page.getByRole('tab', { name: '기록', exact: true }).click();
    await page.waitForFunction((title) => document.querySelector('.vto-history-text')?.textContent?.trim() === title, TITLE);
    const afterStream = await page.locator('.vto-history-text').allTextContents();
    assert.deepEqual(afterStream, [TITLE, '저장된 설명의 주제', '원래 시각을 유지합니다.'], 'history after the stream');
    await page.locator('[data-feature="explanation-history-entry"]').first().click();
    await page.locator('#vto-follow-up').waitFor();
    receipt.checks.push({ label: 'history-after-stream', headings: afterStream });

    // 6. 확대 hides the video stage (Stage stops publishing bounds, hiding the native
    // child WebView) and centers a ≤920 px reading column; 축소 restores the split.
    const layout = () => page.evaluate(() => {
      const stage = document.querySelector('.stage-pane');
      const rail = document.querySelector('.study-rail').getBoundingClientRect();
      const body = document.querySelector('.vto-reader-body')?.getBoundingClientRect();
      const zoom = [...document.querySelectorAll('button')].find((b) => ['확대', '축소'].includes(b.textContent.trim()));
      return {
        stageRects: stage.getClientRects().length,
        windowWidth: innerWidth,
        railWidth: Math.round(rail.width),
        columnWidth: body ? Math.round(body.width) : null,
        centered: body ? Math.abs((body.left + body.right) / 2 - (rail.left + rail.right) / 2) : null,
        zoomLabel: zoom ? zoom.textContent.trim() : null,
        railToggle: document.querySelector('.study-rail [aria-label="설명 접기"]') !== null,
        closeButton: [...document.querySelectorAll('.study-rail button')].some((b) => b.textContent.trim() === '닫기'),
        returnButton: [...document.querySelectorAll('.study-rail button')].some((b) => b.textContent.trim() === '영상으로 돌아가기'),
      };
    });
    const before = await layout();
    // The Windows child WebView is what stage_bounds positions: list the visible
    // native children before, during and after the expanded view.
    const children = () => JSON.parse(execFileSync('pwsh', ['-NoProfile', '-File', 'scripts/verification/watch-stage.ps1', String(app.pid), '0'], { encoding: 'utf8' })).children;
    const childrenBefore = native ? children() : null;
    await page.getByRole('button', { name: '확대', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.stage-pane').getClientRects().length === 0);
    const zoomed = await layout();
    await shot('zoomed');
    await delay(500);
    const childrenZoomed = native ? children() : null;
    assert.equal(before.stageRects, 1);
    assert.equal(zoomed.stageRects, 0);
    assert.ok(zoomed.railWidth > before.railWidth, 'rail did not widen');
    assert.ok(zoomed.columnWidth <= 920 && zoomed.columnWidth > 660, `column ${zoomed.columnWidth}`);
    assert.ok(zoomed.centered <= 4, `column not centered: ${zoomed.centered}`);
    assert.equal(before.orphans ?? 0, 0);
    assert.equal(zoomed.railToggle, false, 'desktop collapse toggle still present');
    assert.equal(zoomed.closeButton, false, 'desktop 닫기 still present');
    assert.equal(zoomed.returnButton, false, 'desktop 영상으로 돌아가기 still present');
    if (native) assert.ok(childrenZoomed.length < childrenBefore.length, `native children did not hide: ${JSON.stringify(childrenBefore)} -> ${JSON.stringify(childrenZoomed)}`);
    await page.getByRole('button', { name: '축소', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.stage-pane').getClientRects().length > 0);
    const restored = await layout();
    await delay(500);
    const childrenRestored = native ? children() : null;
    assert.equal(restored.stageRects, 1);
    assert.equal(restored.railWidth, before.railWidth);
    if (native) {
      assert.equal(childrenRestored.length, childrenBefore.length, 'native child views were not restored');
      const stageChild = childrenBefore.filter((rect) => rect[2] === 1261 || rect[3] > 300);
      assert.ok(childrenRestored.some((rect) => stageChild.some((before) => Math.abs(rect[2] - before[2]) <= 2 && Math.abs(rect[3] - before[3]) <= 2)), 'the stage child view did not return to its stage rect');
    }
    receipt.checks.push({ label: 'zoom', before, zoomed, restored, childrenBefore, childrenZoomed, childrenRestored });

    // 7. 삭제 with its inline confirmation: the conversation leaves 설명 and 기록 and
    // its rows are purged, while its paid attempt stays in the video's cost.
    const jobBefore = await cost();
    const deletedId = await page.evaluate(() => document.querySelector('#vto-follow-up') ? null : null);
    const allIds = (() => {
      const db = new DatabaseSync(join(data, 'app.sqlite3'));
      const ids = db.prepare('SELECT id FROM explanation_conversation').all().map((row) => row.id);
      db.close();
      return ids;
    })();
    await page.getByRole('button', { name: '삭제', exact: true }).click();
    await page.locator('[data-feature="explanation-delete-confirm"]').waitFor();
    const confirmText = (await page.locator('.vto-confirm-text').textContent()).trim();
    await shot('delete-confirm');
    await page.locator('[data-feature="explanation-delete-confirm"]').click();
    await page.waitForFunction(() => !document.querySelector('[data-feature="explanation-reader"]'));
    await page.getByRole('tab', { name: '기록', exact: true }).click();
    await page.locator('[data-feature="explanation-history-entry"]').first().waitFor();
    const afterDelete = await page.locator('.vto-history-text').allTextContents();
    assert.deepEqual(afterDelete, ['저장된 설명의 주제', '원래 시각을 유지합니다.'], 'history after delete');
    const remaining = (() => {
      const db = new DatabaseSync(join(data, 'app.sqlite3'));
      const rows = db.prepare('SELECT id, topic_title FROM explanation_conversation ORDER BY created_at DESC').all();
      db.close();
      return rows;
    })();
    assert.equal(remaining.length, 2, 'conversation row kept');
    const gone = allIds.filter((id) => !remaining.some((row) => row.id === id));
    assert.equal(gone.length, 1, `expected one deleted conversation, got ${gone}`);
    const kept = rows(data, gone[0]);
    assert.equal(kept.conversations, 2);
    assert.equal(kept.turns, 0);
    assert.equal(kept.artifacts, 0);
    assert.equal(kept.states, 0);
    assert.equal(kept.attempts, 3, 'a billing attempt row went missing');
    assert.ok(kept.retained.some((row) => row.conversation_id === null && row.error === 'explanation_deleted' && row.cost_krw > 0), JSON.stringify(kept.retained));
    const jobAfter = await cost();
    assert.equal(jobAfter.explanation_cost_krw, jobBefore.explanation_cost_krw, 'the deleted conversation changed the video cost');
    receipt.checks.push({ label: 'delete', confirmText, deleted: gone[0], afterDelete, rows: kept, costBefore: jobBefore.explanation_cost_krw, costAfter: jobAfter.explanation_cost_krw });
    await shot('after-delete');

    // 8. No console error, and therefore no rejected stage_bounds IPC either; the
    // app's own log carries no error line for the whole scenario.
    assert.deepEqual(consoleErrors, [], `console errors: ${JSON.stringify(consoleErrors)}`);
    receipt.checks.push({ label: 'no-console-or-ipc-errors', consoleErrors: 0 });
    await delay(200);
    app.kill();
    await delay(400);
    log.end();
    await delay(50);
    const logLines = readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
    const logErrors = logLines.filter((line) => /error|panic|failed/i.test(line));
    assert.deepEqual(logErrors, [], `app log errors: ${JSON.stringify(logErrors)}`);
    receipt.checks.push({ label: 'app-log', lines: logLines.length, errors: logErrors.length, sample: logLines.slice(0, 4) });
    if (native) await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('delete_api_key', {})).catch(() => {});
    writeFileSync(join(out, name + '.json'), JSON.stringify(receipt, null, 2) + '\n');
    console.log('PASS', name, receipt.build);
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
const provider = await startProvider();
try {
  await check('browser', resolve('target/debug/vto-web.exe'), null);
  if (!process.argv.includes('--browser-only')) await check('windows', resolve(process.argv[3]), provider);
  server.assertNoTranslation();
} finally {
  await provider.close();
  await server.close();
}
