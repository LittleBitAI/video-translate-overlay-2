import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { digest, sourceSnapshot, assertSameInputs } from './sync-evidence.mjs';

const folder = 'docs/evidence/lan-sync/summary-sync';
const receiptPath = `${folder}/rollback-repair.json`;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
const { revision, environment, pages, observed } = receipt;
assert.match(revision, /^[0-9a-f]{40}$/);
for (const sha of [receipt.windows_binary_sha256, receipt.android_apk_sha256]) {
  assert.match(sha, /^[0-9a-f]{64}$/);
}
assert(environment.windows && environment.galaxy && environment.android);
assert.equal(environment.provider, 'loopback Gemini stand-in');
assert.equal(environment.transport, 'native LAN');
assert(Number.isFinite(Date.parse(receipt.observed_at_utc)));
const tested = sourceSnapshot(revision);
assert.equal(receipt.application_sha256, tested.sha256);
const head = git('rev-parse', 'HEAD');
const base = process.argv[2] === '--round' ? git('merge-base', 'origin/main', head) : null;
if (base === null || git('diff', '--name-only', base, head, '--', receiptPath)) {
  // The receipt can be committed after testing, with only the recorded outputs added.
  const changed = git('diff', '--name-only', revision, head).split('\n').filter(Boolean);
  assert(changed.every(name => [receiptPath, `${folder}/rollback-windows.png`, `${folder}/rollback-galaxy.png`].includes(name)),
    'Reviewed commit differs from the tested commit outside the native outputs');
  assertSameInputs(tested, sourceSnapshot(head));
}
for (const name of ['summary-sync-native.mjs', 'summary-sync-stand-in.mjs']) {
  assert.equal(receipt.producers[name], digest(execFileSync('git', ['show', `${revision}:scripts/verification/${name}`])));
}
for (const device of ['windows', 'android']) {
  assert.deepEqual(pages[device], { native: revision, screen: revision });
  assert.equal(receipt.lan_connection[device], 'connected');
}
assert.equal(receipt.isolated_device_profiles, true);
assert.equal(receipt.same_google_account, true);
assert.equal(receipt.galaxy_before_creation, 'no_summary');
assert.deepEqual(receipt.requests_before_creation, { windows: 0, android: 0 });
assert.deepEqual(receipt.requests_after_windows_create, { windows: 1, android: 0 });
assert.deepEqual(receipt.requests_after_android_open, { windows: 1, android: 0 });
assert.equal(observed.reused, true);
assert.equal(observed.same_body_and_markdown, true);
assert(observed.summary.gist && observed.markdown.includes(observed.summary.gist));
assert.equal(observed.cost_krw, 6.6993625);
assert.equal(observed.video_cost_krw, 19.1993625);
assert.equal(observed.renderedCost, '요약 비용 6.7원 · 영상 비용에 포함');
for (const [original, retained] of [['windows-summary.png','rollback-windows.png'], ['android-summary.png','rollback-galaxy.png']]) {
  assert.equal(receipt.captures[original], digest(readFileSync(`${folder}/${retained}`)));
}
console.log(`Summary sync native receipt verified for ${revision} at ${head}: 1 Windows request, 0 Galaxy requests, 6.6993625 KRW.`);
