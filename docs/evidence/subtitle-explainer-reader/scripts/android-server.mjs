// The Android acceptance fixture: one loopback server with the saved lecture
// page, its media, and a Gemini stand-in. The stand-in serves the repository's
// three offline visual demonstrations (tests/ui/visual-fixtures.ts) and a
// non-terminating program for the forced-timeout check; it can also answer
// the next order with a provider error. It never reaches the network.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const port = Number(process.argv[2]);
const media = readFileSync('src-tauri/tests/fixtures/library-video.mp4');

/** One exported template literal from the visual fixtures. */
function fixture(name) {
  const source = readFileSync('tests/ui/visual-fixtures.ts', 'utf8');
  const head = `export const ${name} = ` + '`';
  const start = source.indexOf(head);
  const end = source.indexOf('\n`;', start);
  if (start < 0 || end < 0) throw new Error(`visual fixtures: ${name} not found`);
  return source.slice(start + head.length, end);
}
const PROCESS = fixture('PROCESS');
const SOFTMAX = fixture('SOFTMAX');
const GRADIENT = fixture('GRADIENT');
const FOREVER = 'function init() { for (;;) {} }\nfunction update(state) { return { state: state, view: { tag: "div", text: "끝나지 않는 시연" } }; }';

const prose = (text) => ({ kind: 'prose', text });
const demo = (id, program, caption, initial_state = null) => ({
  kind: 'visual', id, caption, fallback: '시각 자료를 표시하지 못했습니다. 설명을 글로 읽어 주세요.', program, initial_state,
});
const answers = {
  // The three demonstrations the Android acceptance must observe on a device.
  three: {
    version: 1,
    blocks: [
      prose('선택한 표현은 요청 처리 과정과 Softmax 온도의 예를 보여 줍니다.'),
      demo('process', PROCESS, '요청 처리 과정'),
      demo('softmax', SOFTMAX, 'Softmax 온도', { temperature: 1 }),
      demo('gradient', GRADIENT, '경사 하강'),
    ],
  },
  // One order whose visual never returns: the sandbox's deadline fires and
  // the reader's own controls must stay responsive.
  timeout: {
    version: 1,
    blocks: [prose('이 답변에는 끝나지 않는 시연이 들어 있습니다.'), demo('forever', FOREVER, '끝나지 않는 시연')],
  },
  plain: { version: 1, blocks: [prose('저장된 설명입니다.')] },
};
const followup = { version: 1, blocks: [prose('가중치의 합이기 때문입니다.')] };

let calls = 0;
const kinds = [];
let set = 'three';
let nextError = 0;
/** Every provider request fails while this is set: the restart check reopens
 *  stored answers with the model unreachable, so a stray call is visible. */
let down = false;

createServer(async (request, response) => {
  const send = (status, body, type = 'application/json') => response.writeHead(status, { 'content-type': type }).end(typeof body === 'string' ? body : JSON.stringify(body));
  const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
  if (pathname === '/counts') return send(200, { calls, kinds });
  if (pathname === '/answers') { set = searchParams.get('set') ?? 'three'; return send(200, { set }); }
  if (pathname === '/next-error') { nextError = Number(searchParams.get('status') ?? 0); return send(200, { nextError }); }
  if (pathname === '/down') { down = searchParams.get('on') === '1'; return send(200, { down }); }
  if (pathname === '/saved.mp4') {
    return send(200, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Saved attention</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}video{width:100%;height:100%;object-fit:contain}</style>
<video src="/clip.mp4" controls preload="auto" playsinline></video>`, 'text/html; charset=utf-8');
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
    try { order = JSON.parse(JSON.parse(Buffer.concat(chunks).toString()).contents[0].parts[0].text); } catch { /* still answer */ }
    const kind = order?.task === 'explain_followup' ? 'followup' : 'initial';
    kinds.push({ kind, question: order?.question ?? null, set });
    if (down) return send(503, { error: { code: 503, message: 'stand-in down', status: 'STAND_IN' } });
    if (nextError) {
      const status = nextError;
      nextError = 0;
      return send(status, { error: { code: status, message: 'stand-in failure', status: 'STAND_IN' } });
    }
    const answer = kind === 'followup' ? followup : answers[set] ?? answers.plain;
    return send(200, {
      candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 120 },
    });
  }
  send(404, {});
}).listen(port, '127.0.0.1', () => console.log(`Android reader fixture ready on 127.0.0.1:${port}`));
