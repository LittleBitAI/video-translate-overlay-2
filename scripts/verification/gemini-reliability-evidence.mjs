import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {platform, release, arch} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {sourceSnapshot, assertSameInputs, digest} from './sync-evidence.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
process.chdir(root);
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',windowsHide:true}).trim();
const head=git('rev-parse','HEAD');
const out=path.resolve(process.argv[2] ?? 'artifacts/gemini-reliability/review-1');
const evidence=name=>name.startsWith('docs/evidence/gemini-reliability/');
const relevant=name=>name && !name.startsWith('.wiki/') && !evidence(name);
const paths=git('ls-files','-z').split('\0').filter(relevant);
const inputs=sourceSnapshot(head,paths);
const changed=[...git('diff','--name-only','-z','HEAD').split('\0'),...git('ls-files','--others','--exclude-standard','-z').split('\0')].filter(relevant);
assert.deepEqual(changed,[],'Commit all source, tests and evidence producers before collecting evidence');

function verify(report, folder) {
  assertSameInputs(report.inputs,inputs);
  for (const step of report.steps) {
    assert.equal(step.exit_code,0);
    assert.equal(digest(readFileSync(path.join(folder,step.output))),step.sha256);
  }
  for (const kind of ['api','browser']) {
    const receipt=JSON.parse(readFileSync(path.join(folder,`${kind}.json`)));
    assert.equal(receipt.head,report.head);
    assert.equal(receipt.build.head,report.head);
    assert(receipt.environment.platform && receipt.environment.node);
    if(kind==='api') {
      assert(receipt.checks.length>=14);
      for(const check of receipt.checks) assert.deepEqual(check.observed,check.expected,check.id);
    } else {
      assert.equal(receipt.observations.length,22);
      for(const asset of receipt.assets.filter(a=>a.document)) assert.equal(asset.head,report.head);
      for(const asset of receipt.assets) assert.equal(asset.observed_sha256,asset.expected_sha256);
      for(const row of receipt.observations) {
        if(row.expected.contains) assert(row.observed.text.includes(row.expected.contains));
        else assert.deepEqual(row.observed,row.expected);
        if(row.capture) assert.equal(digest(readFileSync(path.join(folder,row.capture))),row.capture_sha256);
      }
    }
  }
  assert(report.steps.some(step=>step.id==='offline-rust'));
  assert.equal(report.head,git('rev-parse',report.head),'Unknown tested revision');
}

if(process.argv.includes('--verify')) {
  const report=JSON.parse(readFileSync(path.join(out,'execution.json')));
  verify(report,out);
  console.log(JSON.stringify({head,tested_head:report.head,inputs_sha256:inputs.sha256,
    kinds:['api','browser','offline'],status:head===report.head?'executed':'reused',
    reuse_reason:head===report.head?null:'Only inspectable evidence files changed; all source, test and producer Git object identities match.'}));
  process.exit(0);
}

mkdirSync(out,{recursive:true});
const environment={platform:platform(),release:release(),arch:arch(),node:process.version,
  rustc:execFileSync('rustc',['--version'],{encoding:'utf8'}).trim(),
  cargo:execFileSync('cargo',['--version'],{encoding:'utf8'}).trim(),
  isolation:'temporary data folders, fake keys, loopback provider fixtures, Chromium viewports; no paid provider or physical device calls'};
const report={head,owner:'implementation session; raw local command output retained',observed_at_utc:new Date().toISOString(),environment,inputs,steps:[]};
const env={...process.env,VTO_GEMINI_EVIDENCE:out,VTO_CONTRACT_HOST:path.join(root,'target/debug/vto-contract-host.exe')};
function run(id,exe,args) {
  const started=new Date().toISOString();
  const result=spawnSync(exe,args,{cwd:root,env,encoding:'utf8',windowsHide:true,maxBuffer:32<<20,timeout:600000});
  const output=`${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `\n${result.error}` : ''}`.replaceAll('\r\n','\n');
  writeFileSync(path.join(out,`${id}.log`),output);
  report.steps.push({id,command:[exe===process.execPath?'node':exe,...args],started_at_utc:started,
    finished_at_utc:new Date().toISOString(),exit_code:result.status,output:`${id}.log`,sha256:digest(output)});
  writeFileSync(path.join(out,'execution.json'),JSON.stringify(report,null,2));
  assert.equal(result.status,0,`${id}: see ${path.join(out,`${id}.log`)}`);
  console.log(`${id}: passed`);
}
run('build-hosts','cargo',['build','--locked','-p','video-translate-overlay','--bin','vto-web','--bin','vto-contract-host','--jobs','2']);
run('build-screens',process.execPath,['node_modules/vite/bin/vite.js','build']);
run('offline-binding',process.execPath,['scripts/verification/gemini-reliability-stand-in.mjs','--self-check']);
run('offline-rust','cargo',['test','--locked','-p','video-translate-overlay','--lib','--jobs','2','--',
  'gemini::','diagnostics_tests::','http::','pipeline::translate_tests::','pipeline::worker_tests::','pipeline::glossary_tests::','--test-threads=2']);
run('offline-contracts','cargo',['test','--locked','-p','vto-contract-tests','--test','settings','--test','jobs','--test','translation','--jobs','2','--','--test-threads=2']);
run('offline-ui',process.execPath,['node_modules/vitest/vitest.mjs','run','-c','vitest.ui.config.ts','tests/ui/preferences.test.ts','tests/ui/subtitles.test.svelte.ts']);
run('offline-overlay',process.execPath,['node_modules/vitest/vitest.mjs','run','tests/overlay/overlay.test.ts']);
run('api',process.execPath,['scripts/verification/gemini-reliability-api.mjs']);
run('browser',process.execPath,['scripts/verification/gemini-reliability-stand-in.mjs']);
for(const kind of ['api','browser']) report.steps.push({id:`${kind}-receipt`,exit_code:0,output:`${kind}.json`,sha256:digest(readFileSync(path.join(out,`${kind}.json`)))});
writeFileSync(path.join(out,'execution.json'),JSON.stringify(report,null,2));
verify(report,out);
console.log(JSON.stringify({head,inputs_sha256:inputs.sha256,environment,kinds:['api','browser','offline'],steps:report.steps.map(step=>({id:step.id,exit_code:step.exit_code,sha256:step.sha256}))}));
