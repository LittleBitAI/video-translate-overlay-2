import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir, platform, release, arch} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const head = execFileSync('git', ['rev-parse', 'HEAD'], {cwd:root, encoding:'utf8'}).trim();
const out = path.resolve(process.env.VTO_GEMINI_EVIDENCE ?? path.join(root, 'artifacts/gemini-reliability'));
mkdirSync(out, {recursive:true});
const profile = mkdtempSync(path.join(tmpdir(), 'vto-gemini-api-'));
const sha = value => createHash('sha256').update(value).digest('hex');
const key = 'AIzaSyStandInKey0123456789abcdefWXYZ';
let status = 200, reason = 'OK';
const requests = [], checks = [];
const check = (id, expected, observed) => { assert.deepEqual(observed, expected, id); checks.push({id, expected, observed, pass:true}); };
const provider = createServer((req, res) => {
  requests.push({method:req.method, path:req.url, key_sha256:sha(req.headers['x-goog-api-key'] ?? ''), status, reason});
  res.writeHead(status, {'content-type':'application/json', 'retry-after':'1'}).end(JSON.stringify(status === 200 ? {} : {
    error:{status:reason, message:`Fixture response ${key}; x-goog-api-key: fixture-header-value`, details:[{reason}]},
  }));
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const config = path.join(profile, 'config.json');
writeFileSync(config, JSON.stringify({data_dir:path.join(profile,'data'), keystore_path:path.join(profile,'keystore'),
  notifications_path:path.join(profile,'notifications'), gemini_base_url:`http://127.0.0.1:${provider.address().port}`,
  allow_loopback_media:true, youtube_audio:{}, transcriber:{lines:[],ms_per_audio_second:0}}));
const exe = path.join(root, `target/debug/vto-contract-host${process.platform === 'win32' ? '.exe' : ''}`);
const host = spawn(exe, [], {cwd:root, windowsHide:true, stdio:['pipe','pipe','pipe'], env:{...process.env,VTO_CONTRACT_CONFIG:config}});
let stderr = '', pending;
host.stderr.on('data', chunk => {stderr += chunk;});
const lines = createInterface({input:host.stdout});
lines.on('line', line => {
  if (!pending) return;
  try { pending.resolve(JSON.parse(line)); } catch (error) { pending?.reject(error); }
});
host.on('error', error=>pending?.reject(error));
host.on('exit', ()=>pending?.reject(new Error('IPC host exited before replying')));
const rpc = request => new Promise((resolve, reject) => {
  assert(!pending, 'overlapping IPC requests');
  const settle=(fn,value)=>{clearTimeout(timer);pending=undefined;fn(value);};
  const timer = setTimeout(() => settle(reject,new Error('IPC response timed out')), 15000);
  pending = {resolve:value=>settle(resolve,value),reject:error=>settle(reject,error)};
  host.stdin.write(`${JSON.stringify(request)}\n`);
});
const call = (method, route, body=null, origin='app') => rpc({op:'call',method,path:route,body,origin});
try {
  const build = await rpc({op:'build'});
  check('backend-build', {head,pid:host.pid}, build);
  let reply = await call('PUT','/settings/api-key',{api_key:'short'});
  check('local-shape-rejected', [400,'bad_key',0], [reply.status,reply.body.error,requests.length]);
  reply = await call('PUT','/settings/api-key',{api_key:`\uFEFF "${key}\u200B\u200C\u200D\u2060\u00AD" `});
  check('sanitized-key-verified-before-save', [200,true,sha(key)], [reply.status,reply.body.key_set,requests.at(-1).key_sha256]);
  for (const [providerStatus, providerReason, expectedStatus, error] of [
    [400,'INVALID_ARGUMENT',400,'bad_key'], [400,'API_KEY_INVALID',401,'key_rejected'],
    [401,'UNAUTHENTICATED',401,'key_rejected'], [403,'SERVICE_DISABLED',403,'key_restricted'],
    [400,'API_KEY_HTTP_REFERRER_BLOCKED',403,'key_restricted'], [404,'NOT_FOUND',403,'model_unavailable'],
    [429,'RESOURCE_EXHAUSTED',429,'rate_limited'], [503,'UNAVAILABLE',503,'gemini_unreachable'],
  ]) {
    await call('DELETE','/settings/api-key');
    status=providerStatus; reason=providerReason;
    const before=requests.length;
    reply=await call('PUT','/settings/api-key',{api_key:key});
    const settings=await call('GET','/settings');
    check(`provider-${providerStatus}-${providerReason}`, [expectedStatus,error,false,1],
      [reply.status,reply.body.error,settings.body.key_set,requests.length-before]);
  }
  status=200; reason='OK';
  reply=await call('PUT','/settings/api-key',{api_key:key},'https://lectures.example.org/');
  check('site-origin-cannot-save-key',403,reply.status);
  const diagnostic=readFileSync(path.join(profile,'data/diagnostics.log'),'utf8');
  check('diagnostic-status-and-reason-retained',true,diagnostic.includes('HTTP 403') && diagnostic.includes('SERVICE_DISABLED'));
  check('key-and-header-values-redacted',[false,false,false,false],
    [diagnostic.includes(key),stderr.includes(key),diagnostic.includes('fixture-header-value'),stderr.includes('fixture-header-value')]);
  const report={head,observed_at_utc:new Date().toISOString(),owner:'implementation session; locally executed evidence',
    environment:{platform:platform(),release:release(),arch:arch(),node:process.version,
      transport:'real Tauri command dispatch in vto-contract-host; fake secure store outside data_dir; loopback Google HTTP fixture; no paid calls',profile},
    build:{...build,executable_sha256:sha(readFileSync(exe))},checks,requests,
    diagnostics_sha256:sha(diagnostic),stderr_sha256:sha(stderr)};
  writeFileSync(path.join(out,'api.json'),JSON.stringify(report,null,2));
  console.log(`Gemini isolated API passed: ${checks.length} expected/observed checks at ${head}.`);
} finally {
  lines.close();
  if (host.exitCode === null && host.signalCode === null) {const stopped=new Promise(resolve=>host.once('exit',resolve));host.kill();await stopped;}
  await new Promise(resolve=>provider.close(resolve));
}
