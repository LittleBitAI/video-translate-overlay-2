// The isolated Windows acceptance fixture: one loopback server with the saved
// lecture page, its media, and a Gemini stand-in that answers the explanation
// orders. It never reaches the network and keeps no credential.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const port = Number(process.argv[2]);
const media = readFileSync('src-tauri/tests/fixtures/library-video.mp4');
const envelope = {
  version: 1,
  blocks: [
    { kind: 'prose', text: '선택한 표현은 어텐션의 가중합을 가리킵니다.' },
    {
      kind: 'visual',
      id: 'v1',
      caption: '가중합 단계',
      fallback: '그림을 그리지 못했습니다.',
      program: `function view(state) {
  return { tag: 'div', children: [
    { tag: 'p', text: '단계 ' + state.step },
    { tag: 'button', attrs: { 'aria-label': '다음 단계' }, on: { click: 'next' }, text: '다음' },
    { tag: 'button', attrs: { 'aria-label': '이전 단계' }, on: { click: 'prev' }, text: '이전' }
  ] };
}
function init(input) { var step = input && input.step || 1; return { state: { step: step }, view: view({ step: step }) }; }
function update(state, event) {
  var step = state.step + (event.name === 'next' ? 1 : event.name === 'prev' ? -1 : 0);
  return { state: { step: step }, view: view({ step: step }) };
}`,
      initial_state: { step: 1 },
    },
  ],
};
const followup = { version: 1, blocks: [{ kind: 'prose', text: '가중치의 합이기 때문입니다.' }] };
let calls = 0;
const kinds = [];
// The load-finished acceptance holds one image response open, so the page's
// load event (and the app's Finished) waits while the overlay already runs and
// the reader opens. Off unless the focused script asks for it.
let slow = false;
const slowWaiters = [];
const pixel = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

createServer(async (request, response) => {
  const send = (status, body, type = 'application/json') => response.writeHead(status, { 'content-type': type }).end(typeof body === 'string' ? body : JSON.stringify(body));
  const { pathname } = new URL(request.url, 'http://127.0.0.1');
  if (pathname === '/counts') return send(200, { calls, kinds });
  if (pathname === '/slow-mode') { slow = true; return send(200, { slow }); }
  if (pathname === '/pending-slow') return send(200, { pending: slowWaiters.length });
  if (pathname === '/release-slow') {
    const released = slowWaiters.splice(0);
    for (const waiting of released) waiting.writeHead(200, { 'content-type': 'image/gif', 'content-length': pixel.length }).end(pixel);
    return send(200, { released: released.length });
  }
  if (pathname === '/slow.png') { slowWaiters.push(response); return; }
  if (pathname === '/saved.mp4') {
    return send(200, `<!doctype html><meta charset="utf-8"><title>Saved attention</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}video{width:100%;height:100%;object-fit:contain}</style>
<video src="/clip.mp4" controls preload="auto" playsinline></video>${slow ? '<img src="/slow.png" alt="">' : ''}`, 'text/html; charset=utf-8');
  }
  if (pathname === '/clip.mp4') {
    const bytes = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    const start = bytes ? Number(bytes[1]) : 0;
    const end = bytes?.[2] ? Math.min(Number(bytes[2]), media.length - 1) : media.length - 1;
    if (start > end) return response.writeHead(416, { 'content-range': `bytes */${media.length}` }).end();
    const headers = { 'accept-ranges': 'bytes', 'content-type': 'video/mp4', 'content-length': end - start + 1 };
    if (bytes) headers['content-range'] = `bytes ${start}-${end}/${media.length}`;
    return response.writeHead(bytes ? 206 : 200, headers).end(media.subarray(start, end + 1));
  }
  if (request.method === 'GET' && pathname.includes('/v1beta/models/')) return send(200, {});
  if (request.method === 'POST' && pathname.endsWith(':generateContent')) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls++;
    let order = null;
    try {
      order = JSON.parse(JSON.parse(Buffer.concat(chunks).toString()).contents[0].parts[0].text);
    } catch { /* still answer */ }
    const kind = order?.task === 'explain_followup' ? 'followup' : 'initial';
    kinds.push({ kind, question: order?.question ?? null });
    const answer = kind === 'followup' ? followup : envelope;
    return send(200, {
      candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 120 },
    });
  }
  send(404, {});
}).listen(port, '127.0.0.1', () => console.log(`Reader fixture ready on 127.0.0.1:${port}`));
