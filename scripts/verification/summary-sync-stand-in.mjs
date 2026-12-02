import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const port = Number(process.argv[2]);
const video = readFileSync('src-tauri/tests/fixtures/library-video.mp4');
const calls = { windows: 0, android: 0 };
const result = {
  gist: '어텐션은 입력의 가중합을 계산합니다.',
  key_points: ['어텐션에서는 입력에 가중치를 곱해 더합니다.'],
  topics: ['attention'],
  level: 'beginner',
  prerequisites: [],
  next_topics: [],
};

createServer(async (request, response) => {
  const send = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const { pathname } = new URL(request.url, 'http://127.0.0.1');
  if (pathname === '/counts') return send(200, calls);
  if (pathname === '/summary-sync-fixture.mp4') {
    const bytes = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    const start = bytes ? Number(bytes[1]) : 0;
    const end = bytes?.[2] ? Math.min(Number(bytes[2]), video.length - 1) : video.length - 1;
    if (start > end) return response.writeHead(416, { 'content-range': `bytes */${video.length}` }).end();
    const headers = { 'accept-ranges': 'bytes', 'content-type': 'video/mp4', 'content-length': end - start + 1 };
    if (bytes) headers['content-range'] = `bytes ${start}-${end}/${video.length}`;
    return response.writeHead(bytes ? 206 : 200, headers).end(video.subarray(start, end + 1));
  }
  const device = pathname.split('/')[1];
  if (!Object.hasOwn(calls, device)) return send(404, {});
  if (request.method === 'GET' && pathname.includes('/models/')) return send(200, {});
  if (request.method !== 'POST' || !pathname.endsWith(':generateContent')) return send(404, {});
  calls[device]++;
  console.log(JSON.stringify({ device, generateContent: calls[device] }));
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const order = JSON.parse(body.contents[0].parts[0].text);
    assert.equal(order.task, 'summary');
    assert.equal(order.title, 'LAN summary fixture: Attention');
    assert.deepEqual(order.transcript, ['Attention is a weighted sum.']);
    return send(200, {
      candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }],
      usageMetadata: { promptTokenCount: 16201, candidatesTokenCount: 380 },
    });
  } catch {
    return send(400, {});
  }
}).listen(port, '127.0.0.1', () => console.log(`Summary fixture ready on loopback port ${port}`));
