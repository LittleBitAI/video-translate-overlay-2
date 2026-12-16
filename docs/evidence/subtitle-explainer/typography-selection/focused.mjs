// Focused checks only. Each receipt keeps the command, result lines and tested binary identity.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { release } from 'node:os';
import { stripVTControlCharacters } from 'node:util';

const out = 'docs/evidence/subtitle-explainer/typography-selection';
const run = (tool,...args)=>execFileSync(tool,args,{encoding:'utf8'}).trim();
const hash = path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const head = run('git','rev-parse','HEAD');
const clean = () => {
  assert.equal(run('git','rev-parse','HEAD'),head);
  assert.equal(run('git','status','--porcelain','--','.',':!.wiki',':!'+out),'');
};
clean();
const report = {head,tree:run('git','rev-parse','HEAD^{tree}'),time:new Date().toISOString(),
  collector:hash(process.argv[1]),os:process.platform+' '+release()+' '+process.arch,
  node:process.version, rust:run('rustc','-Vv'), cargo:run('cargo','-V'), checks:[]};

function check(command, extra={}) {
  console.log(command);
  const [exe,...args] = command.split(' ');
  const result = spawnSync(exe,args,{encoding:'utf8',env:{...process.env,...extra}});
  const text = stripVTControlCharacters(result.stdout+'\n'+result.stderr);
  if (result.status !== 0) throw Error(text.slice(-2500));
  const lines = text.split(/\r?\n/).map(l=>l.trim());
  const output = lines.filter(l=>/^(test |running |✓|Test Files|Tests\s|Duration |Finished )/.test(l));
  const binary = lines.find(l=>l.startsWith('Running '))?.match(/\(([^)]+\.exe)\)$/)?.[1];
  const entry = {command,exit:result.status,output};
  if (binary) {
    entry.binary = binary.replaceAll('\\','/');
    entry.sha256 = hash(binary);
  }
  report.checks.push(entry);
  console.log(output.find(l=>l.startsWith('test result:') || l.startsWith('Tests ')) ?? output.at(-1));
}
check('cargo build --locked -p video-translate-overlay --bin vto-web --bin vto-contract-host --jobs 2');
const host = resolve('target/debug/vto-contract-host.exe');
report.contractHost = hash(host);
report.web = hash('target/debug/vto-web.exe');
check('cargo test --locked -p video-translate-overlay --lib --jobs 2 -- morphology explanation commands::tests::routes_cover commands::tests::the_api_document commands::tests::the_band commands::tests::overlay_capability commands::android_tests sync_discovery::tests::ethernet_and_wifi sync_discovery::tests::ipv6_private');
check('cargo test --locked -p vto-contract-tests --test explanation --jobs 2 -- --test-threads=2',{VTO_CONTRACT_HOST:host});
check('node node_modules/vitest/vitest.mjs run -c vitest.ui.config.ts tests/ui/visual-renderer.test.ts tests/ui/explainer.test.ts tests/ui/companion-android.test.ts --reporter=verbose');
clean();
writeFileSync(join(out,'focused.json'),JSON.stringify(report,null,2)+'\n');
