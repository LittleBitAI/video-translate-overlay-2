import {release} from 'node:os'
import scenario,{assertions} from './library-scenario.mjs'
import {spawn,execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
const root=process.cwd(), artifact=resolve(process.argv[2]), port=Number(process.argv[3])
assert(Number.isInteger(port) && port > 1024 && port < 65536)
mkdirSync(artifact)
const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()
const exe=resolve(process.env.CARGO_TARGET_DIR || 'target','debug/video-translate-overlay.exe')
const digest=value=>createHash('sha256').update(value).digest('hex')
const receipt={head,os:release(),node:process.version,time:new Date().toISOString(),sha256:digest(readFileSync(exe)),starts:[],observations:[]}
let app,browser,data,seen=[]
async function stop(){
 if(app && app.exitCode===null && !app.killed) {
   const exited=new Promise(r=>app.once('exit',r))
   app.kill()
   await exited
 }
 if(browser) await browser.close().catch(()=>{})
}
async function until(f){
 let err
 for(let n=0;n<150;n++){
   try{const v=await f(); if(v)return v}catch(e){err=e}
   await new Promise(r=>setTimeout(r,150))
 }
 throw err??Error('timeout')
}
const session={root,artifact,platform:'windows',until,
 async start(dir){
   data=dir
   app=spawn(exe,[],{stdio:'inherit',env:{...process.env,WIKI_NATIVE_PROFILE:data,WEBVIEW2_USER_DATA_FOLDER:join(artifact,'webview'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port}})
   await until(()=>fetch('http://127.0.0.1:'+port+'/json/version'))
   browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{noDefaults:true})
   this.page=await until(()=>browser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('tauri.localhost')&&!p.url().includes('companion.html')))
   assert.equal(await this.page.evaluate(()=>window.__WIKI_NATIVE_PROFILE__),createHash('sha256').update(data).digest('hex'))
   assert.equal(await this.page.evaluate(()=>window.__WIKI_NATIVE_BUILD_HEAD__),head)
   receipt.starts.push({build:await this.page.evaluate(()=>window.__WIKI_NATIVE_BUILD_HEAD__),
     profile:digest(data),browser:browser.version()})
   this.page.setDefaultTimeout(12000)
 },
 async restart(){await stop(); await this.start(data)},
 pageFor(url){return until(()=>browser.contexts().flatMap(c=>c.pages()).find(p=>p.url()===url))},
 record(name,value){writeFileSync(join(artifact,name),JSON.stringify(value))},
 async observe(id,expected,page=this.page){seen.push(id);receipt.observations.push({id,expected});console.log(id,expected);await page.screenshot({path:join(artifact,id+'.png')})}
}
try{await scenario(session);assert.deepEqual(seen,assertions.map(a=>a.id));assert.equal(digest(readFileSync(exe)),receipt.sha256)
 session.record('receipt.json',receipt)
 console.log('PASS library-windows 6/6',head)}
finally{await stop()}
