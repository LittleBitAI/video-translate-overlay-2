// Bind results to this checkout, allowing only the receipt directory and wiki metadata to follow.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'docs/evidence/subtitle-explainer/typography-selection';
const file = name=>readFileSync(join(dir,name));
const hash = name=>createHash('sha256').update(file(name)).digest('hex');
const git = (...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const before = JSON.parse(file('before.json'));
const after = JSON.parse(file('after.json'));
const tests = JSON.parse(file('focused.json'));
const paths = ['--','.',':!.wiki',':!'+dir];
assert.equal(git('status','--porcelain',...paths),'');
git('merge-base','--is-ancestor',after.head,'HEAD');
assert.equal(git('diff','--name-only',after.head,'HEAD',...paths),'');
assert.equal(before.head,git('rev-parse','b947843cb36a'));
assert.equal(tests.head,after.head);
assert.equal(tests.tree,after.tree);
assert.equal(tests.collector,hash('focused.mjs'));
assert.equal(tests.web,after.browser.exeSha256);
assert.equal(before.cue,after.cue);
assert.equal(before.prose,after.prose);
assert.equal(before.selected,after.selected+'를');
assert.equal(after.selected,'softmax(x)');
for (const r of [before,after]) {
  assert.equal(r.tree,git('rev-parse',r.head+'^{tree}'));
  assert.equal(r.collector,hash('capture.mjs'));
  assert.equal(r.dirty,'');
  assert.equal(r.desktop.nativeHead,r.head);
  assert.equal(r.browser.server.head,r.head);
  assert.equal(r.browser.server.pid,r.browser.pid);
  assert.deepEqual(r.desktop.providerOrders,[{task:'explain',selected:r.selected}]);
  for (const host of [r.browser,r.desktop]) {
    assert.equal(host.meta,r.head);
    assert.match(host.exeSha256,/^[0-9a-f]{64}$/);
    assert.equal(host.saved.selected_text,r.selected);
    assert.equal(r.cue.slice(host.saved.start_utf16,host.saved.end_utf16),r.selected);
    assert(host.chips.includes(r.selected));
    assert.deepEqual(host.external,[]);
    for (const view of ['chips','prose']) {
      const name = host.name+'-'+view+'-'+(r===before?'before':'after')+'.png';
      assert.equal(host.screenshots[name].sha256,hash(name));
    }
    if (r===before) continue;
    assert.equal(host.saved.requested_start_utf16,host.saved.start_utf16);
    assert.equal(host.saved.requested_end_utf16,host.saved.end_utf16);
    const {style,fonts} = host.typography;
    assert(style.height/style.size>=1.8 && style.tracking/style.size>=0.03);
    assert.deepEqual(style.structure,['h4','p','p','ul','p']);
    const origin = host===r.desktop ? 'http://tauri.localhost' : 'http://127.0.0.1:18783';
    assert.equal(host.fontRequests.length,2);
    for (const w of ['Regular','Bold']) {
      assert(host.fontRequests.some(url=>url.startsWith(origin+'/assets/Pretendard-'+w) && url.endsWith('.woff2')));
      assert(fonts.some(f=>f.isCustomFont && f.postScriptName==='Pretendard-'+w && f.glyphCount>0));
    }
  }
}
assert.equal(after.desktop.ipc.stale.status,409);
assert.equal(after.desktop.ipc.stale.error,'account_changed');
assert.equal(after.desktop.ipc.generation,after.desktop.ipc.result.account_generation);
assert.equal(after.browser.http.status,200);
assert.deepEqual(after.browser.http.body.tokens,after.desktop.ipc.result.tokens);
assert.equal(tests.checks.length,4);
for (const check of tests.checks) assert.equal(check.exit,0);
const [,unit,api,ui] = tests.checks;
for (const check of [unit,api]) {
  assert.match(check.sha256,/^[0-9a-f]{64}$/);
  assert(check.output.some(line=>line.startsWith('test result: ok.')));
}
assert(unit.output.some(l=>l.includes('chips_and_drag_keep_technical_symbols_and_delimiters ... ok')));
assert(unit.output.some(l=>l.includes('legacy_explanation_ranges_remain_the_requested_identity ... ok')));
assert(unit.output.some(l=>l.includes('overlay_capability_grants_only_p6_to_p8_and_the_narrow_report ... ok')));
assert(api.output.some(l=>l.includes('local_chips_and_saved_explanations_resolve_the_same_utf16_suffix ... ok')));
assert(ui.output.some(l=>/Tests\s+\d+ passed/.test(l)));
assert(ui.output.some(l=>l.includes('the served browser page names its build '+after.head)));
for (const suite of ['visual-renderer','explainer','companion-android'])
  assert(ui.output.some(l=>l.includes('tests/ui/'+suite+'.test.ts')));
console.log('PASS focused, API, Chromium, Tauri and 8 PNGs at',after.head,'through',git('rev-parse','HEAD'));
