// Run from the repository root after collecting the browser, API and Windows receipts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const fits = (outer, inner) => outer[0] <= inner[0] && outer[1] <= inner[1]
  && inner[2] <= outer[2] && inner[3] <= outer[3];

test('built Watch, isolated HTTP API and Windows measurements cover the reviewed source', () => {
  const web = read('browser-api.json');
  const native = read('result.json');
  assert.match(web.head, /^[a-f0-9]{40}$/);
  for (const head of [web.screenHead, web.build.head, native.head]) assert.equal(head, web.head);
  for (const hash of [web.executableSha256, web.screenSha256, web.isolation.freshDirectorySha256,
    native.sha256, native.environment.profileSha256, web.watchSubtitleDigest]) assert.match(hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(web.isolation.arguments, ['--stand-ins']);
  assert.ok(web.environment.chromium && native.environment.webview);
  execFileSync('git', ['merge-base', '--is-ancestor', web.head, 'HEAD']);
  execFileSync('git', ['diff', '--exit-code', '--quiet', web.head, 'HEAD', '--', '.',
    ':(exclude)docs/evidence/subtitle-clipping', ':(exclude).wiki']);

  assert.deepEqual(web.expected.map(c => [c.seq,c.start_ms,c.end_ms]), [[50,234080,238460],[51,239160,244560]]);
  for (const phase of ['before', 'after']) {
    const [job, subtitles] = web.api.filter(r => r.phase === phase);
    assert.equal(job.get, '/jobs?page_url=' + encodeURIComponent(web.videoUrl));
    assert.deepEqual(job.observed, job.expected);
    assert.equal(job.observed.status, 200);
    assert.equal(job.observed.stage, 'ready');
    assert.equal(subtitles.get, '/videos/' + job.observed.key + '/subtitles');
    assert.equal(subtitles.observedStatus, 200);
    assert.deepEqual(subtitles.cues, web.expected);
    assert.equal(subtitles.digest, web.watchSubtitleDigest);
  }
  for (const [w,h] of [[1024,760],[1280,720],[1920,1080],[384,854]]) {
    for (const cue of web.expected) {
      const state = web.watch.find(s => s.seq === cue.seq &&
        s.observed.viewport[0] === w && s.observed.viewport[1] === h);
      assert.ok(state, `missing ${w}×${h} cue ${cue.seq}`);
      const { time, text, visible, area, box, glyphs, client, scroll } = state.observed;
      assert.equal(time, state.seek);
      assert.ok(time * 1000 >= cue.start_ms && time * 1000 < cue.end_ms);
      assert.equal(text, cue.text_ko);
      assert.ok(visible && fits([0,0,w,h], area) && fits(area, box) && fits(box, glyphs));
      assert.ok(area[3] - box[3] >= Math.max(48, (area[3] - area[1]) * 0.1));
      for (const i of [0,1]) assert.ok(client[i] > 0 && scroll[i] <= client[i]);
    }
  }
  assert.equal(native.states.length, 7);
  for (const { seq, band, page } of native.states) {
    assert.equal(band.text, web.expected.find(c => c.seq === seq).text_ko);
    assert.ok(band.edges.every(n => n > 0));
    for (const surface of [band,page]) {
      for (const i of [0,1]) assert.ok(surface.scroll[i] <= surface.client[i]);
    }
  }
  const drag = native.states.find(s => s.name === 'drag');
  assert.equal(drag.band.selected, web.expected[1].text_ko);
  assert.deepEqual(drag.band.edges, native.states.find(s => s.name === 'fullscreen').band.edges);
});
