// Run against built Watch in Chromium and the native app. Only the providers are stand-ins.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { release } from 'node:os';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { fixture } from '../../../../scripts/verification/fixture.mjs';

const out = 'docs/evidence/subtitle-explainer/typography-selection';
const sha = data => createHash('sha256').update(data).digest('hex');
const hash = file => sha(readFileSync(file));
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
const before = process.argv.includes('--before');
const phase = before ? 'before' : 'after';
const root = before ? 'artifacts/typo-base' : '.';
const head = git('-C', root, 'rev-parse', 'HEAD');
const dirty = git('-C',root,'status','--porcelain','--','.',':!.wiki',':!'+out);
assert.equal(dirty,'');
if (before) assert.equal(head,git('rev-parse','b947843cb36a'));
const cue = '이 블록에서 softmax(x)를 거쳐 얻은 결과는 창발적 속성입니다.';
const selected = before ? 'softmax(x)를' : 'softmax(x)';
const url = 'http://127.0.0.1:8137/saved.mp4';
const prose = [
  '## 창발적 속성이란?',
  '작은 요소들이 상호작용할 때 전체에서 새롭게 나타나는 특징을 **창발적 속성**이라고 합니다.',
  '새 한 마리의 움직임만 봐서는 무리 전체가 만드는 모양을 예측하기 어렵습니다.',
  '- 각 새는 가까운 새와 간격을 유지합니다.\n- 무리 전체는 한 방향으로 움직입니다.',
  '강의에서 `softmax(x)`는 입력값을 확률로 바꾸는 함수입니다.',
].join('\n\n');

function seed(data, provider) {
  execFileSync('python', ['scripts/verification/seed.py', data, '127.0.0.1', '8137']);
  writeFileSync(join(data, 'update-fixture.json'), '[]');
  writeFileSync(join(data, 'gemini_base_url.txt'), provider);
  const db = new DatabaseSync(join(data, 'app.sqlite3'));
  try {
    db.prepare('UPDATE cue SET text_ko=? WHERE video_key=? AND seq=0').run(cue, sha(url));
    const schema = readFileSync(join(root,'src-tauri/src/store.rs'),'utf8').split('CREATE TABLE IF NOT EXISTS explanation_conversation')[1].split('"')[0];
    db.exec('CREATE TABLE IF NOT EXISTS explanation_conversation' + schema);
    db.exec("ALTER TABLE video ADD COLUMN entry TEXT; UPDATE video SET entry='sample'");
    const id = 'a'.repeat(32), now = '2026-01-01T00:00:00Z';
    const start = cue.indexOf('창발적');
    db.prepare(`INSERT INTO explanation_conversation
      (id,video_key,video_entry,subtitle_version_digest,cue_seq,start_utf16,end_utf16,selected_text,
       title,source_sentence,before_json,after_json,terms_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,sha(url),'sample','0'.repeat(64),0,start,start+6,'창발적 속성','Saved attention','Emergence','[]','[]','[]',now,now);
    db.prepare('INSERT INTO explanation_turn VALUES (?,?,?,?,?,?)')
      .run(id,0,null,JSON.stringify({ version:1, blocks:[{ kind:'prose', text:prose }] }),'saved',now);
  } finally { db.close(); }
}

const orders = [];
const provider = createServer(async (req,res) => {
  res.setHeader('Content-Type','application/json');
  if (req.method === 'GET') return res.end('{}');
  let raw = '';
  req.setEncoding('utf8');
  for await (const chunk of req) raw += chunk;
  const order = JSON.parse(JSON.parse(raw).contents[0].parts[0].text);
  orders.push({task:order.task, selected:order.passage?.selected_ko});
  const text = JSON.stringify({version:1,blocks:[{kind:'prose',text:prose}]});
  res.end(JSON.stringify({ candidates:[{content:{parts:[{text}]},finishReason:'STOP'}],
    usageMetadata:{promptTokenCount:100,candidatesTokenCount:100} }));
});

async function until(read) {
  for (let i=0; i<150; i++) {
    const value = await read();
    if (value) return value;
    await delay(150);
  }
  throw Error('Timed out waiting for app or player');
}

async function typography(page) {
  const block = page.locator('.study-rail .vto-prose').first();
  await block.waitFor();
  assert((await block.innerText()).includes('창발적 속성이란?'));
  const style = await block.evaluate(async el => {
    await document.fonts.ready;
    const s = getComputedStyle(el);
    return { size:parseFloat(s.fontSize), tracking:parseFloat(s.letterSpacing), height:parseFloat(s.lineHeight),
      family:s.fontFamily, structure:[...el.children].map(e=>e.localName),
      bold:el.querySelector('strong')?.textContent, code:el.querySelector('code')?.textContent };
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const {root} = await cdp.send('DOM.getDocument');
    const selector = '.study-rail .vto-prose' + (before ? '' : ' p');
    const {nodeId} = await cdp.send('DOM.querySelector',{nodeId:root.nodeId,selector});
    const {fonts} = await cdp.send('CSS.getPlatformFontsForNode',{nodeId});
    if (!before) {
      assert(style.tracking >= style.size*0.03 && style.height >= style.size*1.8);
      assert.deepEqual(style.structure,['h4','p','p','ul','p']);
      assert.equal(style.bold,'창발적 속성');
      assert.equal(style.code,'softmax(x)');
      for (const weight of ['Regular','Bold'])
        assert(fonts.some(f=>f.isCustomFont && f.postScriptName==='Pretendard-'+weight && f.glyphCount>0));
    }
    return {style,fonts};
  } finally { await cdp.detach(); }
}

async function run(native) {
  const name = native ? 'webview2' : 'chromium';
  const exe = resolve(before ? 'artifacts/typo-'+(native?'native':'web')+'-base.exe'
    : 'target/debug/'+(native?'video-translate-overlay':'vto-web')+'.exe');
  const temp = mkdtempSync(resolve('artifacts/reader-'));
  const data = join(temp,'data');
  seed(data,'http://127.0.0.1:'+provider.address().port);
  const port = native ? 19783 : 18783;
  const origin = 'http://127.0.0.1:'+port;
  const env = native ? {WIKI_NATIVE_PROFILE:data, WEBVIEW2_USER_DATA_FOLDER:join(temp,'wv'),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port}
    : {PORT:String(port),APP_DATA_DIR:data,VTO_DIST:resolve(root,'dist')};
  const app = spawn(exe,native?[]:['--stand-ins'],{env:{...process.env,...env},windowsHide:true,stdio:'inherit'});
  const report = { name, pid:app.pid, exeSha256:hash(exe), actions:[], fontRequests:[], external:[], screenshots:{} };
  let browser, page, installed=false;
  const invoke = (command,args={}) => page.evaluate(([c,a])=>window.__TAURI_INTERNALS__.invoke(c,a),[command,args]);
  const capture = async view => {
    const filename = name+'-'+view+'-'+phase+'.png';
    await delay(300);
    const png = await page.locator('.study-rail').screenshot({path:join(out,filename)});
    report.screenshots[filename] = {sha256:sha(png),width:png.readUInt32BE(16),height:png.readUInt32BE(20)};
  };
  try {
    const build = await until(async () => {
      assert.equal(app.exitCode,null);
      return fetch(origin+(native?'/json/version':'/build')).then(r=>r.json()).catch(()=>null);
    });
    if (native) {
      browser = await chromium.connectOverCDP(origin,{noDefaults:true});
      page = await until(()=>browser.contexts()[0].pages().find(p=>p.url().startsWith('http://tauri.localhost')));
      await page.waitForSelector('nav');
      report.nativeHead = await page.evaluate(()=>window.__WIKI_NATIVE_BUILD_HEAD__);
      report.profileDigest = await page.evaluate(()=>window.__WIKI_NATIVE_PROFILE__);
      assert.equal(report.nativeHead,head);
      assert.equal(report.profileDigest,sha(data));
      execFileSync('pwsh',['-NoProfile','-File','scripts/verification/watch-stage.ps1',String(app.pid),'3']);
    } else {
      report.server = build;
      assert.deepEqual(build,{head,pid:app.pid});
      browser = await chromium.launch();
      page = await browser.newPage({viewport:{width:1440,height:1000}});
    }
    report.engine = browser.version();
    page.setDefaultTimeout(12000);
    page.on('request',r=>{
      const u = new URL(r.url());
      if (r.resourceType()==='font') report.fontRequests.push(u.origin+u.pathname);
      if (/^https?:$/.test(u.protocol) && !['127.0.0.1','tauri.localhost','ipc.localhost'].includes(u.hostname))
        report.external.push(u.origin);
    });
    if (!native) await page.goto(origin);
    report.meta = await page.locator('meta[name=wiki-build-head]').getAttribute('content');
    assert.equal(report.meta,head);
    if (native) {
      assert.equal((await invoke('get_settings')).key_set,false);
      installed = (await invoke('put_api_key',{api_key:'local-only-'+'x'.repeat(25)})).key_set;
      assert(installed);
      if (!before) {
        const {generation} = await invoke('get_google_account');
        const result = await invoke('tokenize_subtitle',{text:cue,account_generation:generation});
        assert.equal(result.account_generation,generation);
        // Capture the IPC rejection in the page before Playwright wraps it as an Error.
        const stale = await page.evaluate(args=>window.__TAURI_INTERNALS__.invoke('tokenize_subtitle',args)
          .then(()=>null,e=>e),{text:cue,account_generation:generation+1});
        assert.equal(stale?.status,409,JSON.stringify(stale));
        assert.equal(stale.error,'account_changed');
        report.ipc = {generation,stale,result};
      }
    }
    await page.getByRole('link',{name:'보관함',exact:true}).click();
    await page.getByRole('button',{name:'Saved attention 영상 열기'}).click();
    const player = native ? await until(()=>browser.contexts()[0].pages().find(p=>p.url()===url)) : page;
    await player.locator('video').first().evaluate(v=>{v.muted=true;v.pause();v.currentTime=0.2;});
    await page.locator('.cue-card.active').filter({hasText:cue}).waitFor();
    report.actions.push('open saved lecture, pause at 0.2s, match active cue');
    const tokenResponse = !native && !before ? page.waitForResponse(r=>r.url()===origin+'/subtitles/tokenize') : null;
    await page.getByRole('tab',{name:'설명',exact:true}).click();
    if (tokenResponse) {
      const r = await tokenResponse;
      report.http = {status:r.status(),method:r.request().method(),body:await r.json()};
      assert.equal(report.http.status,200);
      assert.equal(report.http.method,'POST');
    }
    const chips = page.locator('#vto-keyboard-cue button');
    await chips.first().waitFor();
    report.chips = await chips.allTextContents();
    if (!before) {
      const tokens = native ? report.ipc.result.tokens : report.http.body.tokens;
      assert.deepEqual(report.chips,tokens.map(t=>t.text));
      for (const t of tokens) assert.equal(t.text,cue.slice(t.start_utf16,t.end_utf16));
      assert.deepEqual(report.chips.slice(-2),['창발적','속성']);
    }
    await page.locator('#vto-keyboard-cue').getByRole('button',{name:selected,exact:true}).click();
    await capture('chips');
    await page.locator('[data-feature=explanation-explain-selection]').click();
    await page.locator('.study-rail .vto-answer').first().waitFor();
    assert.equal(await page.locator('.vto-quote').innerText(),'“'+selected+'”');
    report.actions.push('click explanation tab, select term, submit, wait for answer');
    const db = new DatabaseSync(join(data,'app.sqlite3'),{readOnly:true});
    try {
      const columns = before ? '' : ',requested_start_utf16,requested_end_utf16';
      const saved = db.prepare('SELECT start_utf16,end_utf16,selected_text'+columns+
        ' FROM explanation_conversation WHERE id<>?').all('a'.repeat(32));
      assert.equal(saved.length,1);
      report.saved = saved[0];
      const start = cue.indexOf(selected), end = start+selected.length;
      assert.equal(saved[0].selected_text,selected);
      assert.equal(saved[0].start_utf16,start);
      assert.equal(saved[0].end_utf16,end);
      if (!before) {
        assert.equal(saved[0].requested_start_utf16,start);
        assert.equal(saved[0].requested_end_utf16,end);
      }
    } finally { db.close(); }
    if (native) {
      assert.deepEqual(orders,[{task:'explain',selected}]);
      report.providerOrders = orders;
    }
    await page.getByRole('tab',{name:'기록',exact:true}).click();
    await page.locator('.vto-history-item').filter({hasText:'창발적 속성'}).click();
    report.typography = await typography(page);
    report.actions.push('open saved structured answer from history, measure and capture');
    await capture('prose');
    assert.deepEqual(report.external,[]);
    if (!before) for (const weight of ['Regular','Bold'])
      assert(report.fontRequests.some(u=>u.includes('Pretendard-'+weight) && u.endsWith('.woff2')));
    console.log('PASS',phase,name,head);
    return report;
  } catch(e) {
    if (page) console.error((await page.locator('body').innerText()).slice(-550));
    throw e;
  } finally {
    try {
      if (installed) assert.equal((await invoke('delete_api_key')).key_set,false);
    } finally {
      await browser?.close();
      app.kill();
    }
  }
}

const receipt = {head,tree:git('rev-parse',head+'^{tree}'),dirty,collector:hash(process.argv[1]),time:new Date().toISOString(),
  os:process.platform+' '+release()+' '+process.arch,node:process.version,
  distIndex:hash(join(root,'dist/index.html')),cue,prose,selected};
const media = await fixture('.');
try {
  await new Promise((ok,fail)=>provider.once('error',fail).listen(0,'127.0.0.1',ok));
  receipt.browser = await run(false);
  receipt.desktop = await run(true);
  media.assertNoTranslation();
  receipt.media = media.calls;
  writeFileSync(join(out,phase+'.json'),JSON.stringify(receipt,null,2)+'\n');
} finally {
  provider.closeAllConnections();
  provider.close();
  await media.close();
}
