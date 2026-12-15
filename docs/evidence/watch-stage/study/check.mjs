import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const text = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const json = name => JSON.parse(text(name + '.json'))
const {head, rust, browser, api, android} = json('checks')
assert.match(head, /^[a-f0-9]{40}$/)
execFileSync('git', ['diff','--exit-code',head,'HEAD','--','.',':(exclude)docs/evidence/watch-stage'])
const desktop = json('desktop')
const library = json('library-windows')
assert.equal(desktop.head, head)
assert.equal(desktop.build, head)
assert.equal(library.head, head)
assert.equal(library.sha256, desktop.sha256)
assert.deepEqual(library.starts.map(s => s.build), [head, head])
assert.equal(library.starts[0].profile, library.starts[1].profile)
assert.notEqual(library.starts[0].profile, desktop.profile)
assert.deepEqual(library.observations.map(o => o.id),
  ['saved-reuse','restart','cancel-delete','delete','playlist-retention','manual-link'])
for (const label of ['native seek','band pause','rail handoff','stage clipped','Return resumes',
  'fullscreen','player fullscreen','player cost restored','fixture deletion','clean exit']) {
  assert(desktop.checks.includes(label), label)
}
assert.deepEqual(desktop.hiddenReturn, {hidden:true,paused:false})
assert.deepEqual(desktop.offlineFallback.map(r => r.code), [101,150,153])
for (const {nodes,viewport} of desktop.offlineFallback) {
  assert.equal(nodes.length, 5)
  for (const node of nodes.slice(0,2)) assert.deepEqual(node,[0,0,...viewport,'visible'])
  for (const node of nodes.slice(2)) assert.equal(node[4],'hidden')
}
assert.deepEqual(browser.viewports.map(v => [v.width,v.height]), [[384,854],[1280,720],[1920,1080]])
for (const v of browser.viewports) assert.equal(v.head, head)
assert.equal(browser.results.filter(l => l.startsWith('✓')).length, 80)
const hosts = api.results.filter(l => l.startsWith('contract host launched'))
assert(hosts.length >= 7 && hosts.every(l => l.includes('head=' + head)))
assert.match(api.results.at(-1), /7 passed; 0 failed/)
assert.match(rust.results.at(-1), /72 passed; 0 failed/)
assert.equal(android.headInPackagedLibrary, head)
assert(android.gradle.some(l => l.includes('BUILD SUCCESSFUL')))
assert.equal(android.suite.tests,'1')
for (const field of ['failures','errors','skipped']) assert.equal(android.suite[field],'0')

const previous = json('previous-desktop')
const live = text('previous-youtube.txt')
assert.equal(previous.build, previous.head)
assert(live.includes(previous.head))
assert(text('previous-library.txt').includes('PASS library-windows 6/6 ' + previous.head))
for (const host of ['www.youtube-nocookie.com','www.youtube.com']) {
  const url = 'https://' + host + '/embed/kCc8FmEb1nY'
  const request = live.split('\n').find(line => line.includes(url + ' https://dev.vto.overlay/'))
  assert(live.includes('Network.requestWillBeSentExtraInfo ' + request.split(' ')[0] + ' /embed/kCc8FmEb1nY https://dev.vto.overlay/'))
  assert(live.includes('200 ' + url))
  assert(live.includes(url + "?enablejsapi=1&playsinline=1&rel=0',\n  'https://dev.vto.overlay/',\n  undefined,\n  4,\n  'OK'"))
}
for (const code of [101,150,153]) {
  const observation = live.split('\n' + code + ' [')[1].split('\n]')[0]
  assert.equal(observation.match(/0, 0, 595, 333, 'visible'/g)?.length, 2)
  assert.equal(observation.match(/'hidden'/g)?.length, 3)
}
console.log('PASS Watch receipts and source equivalence', head)
