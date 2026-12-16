// The Tauri IPC path of the explanation stream: Tauri 2's { message, index }
// channel envelopes are unwrapped and ordered, large events are reassembled,
// late events after an account change are dropped, and a broken HTTP stream
// becomes an ordinary failed reply.
import { afterEach, expect, test, vi } from 'vitest';
import { streamRequest } from '../../src/ui/api';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function channelHarness() {
  window.dispatchEvent(new Event('vto-account-changed'));
  const callbacks = new Map<number, (message: unknown) => void>();
  let nextId = 1;
  const invoked: { cmd: string; args: Record<string, any> }[] = [];
  const internals = {
    transformCallback(callback: (message: unknown) => void) {
      const id = nextId++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback(id: number) {
      callbacks.delete(id);
    },
    invoke: async (cmd: string, args: Record<string, any>) => {
      invoked.push({ cmd, args });
      if (cmd === 'get_google_account') return { generation: 3 };
      throw { status: 404 };
    },
  };
  vi.stubGlobal('__TAURI_INTERNALS__', internals);
  return { callbacks, invoked, internals };
}

test('a Tauri channel stream unwraps envelopes, orders by index and reassembles chunked events', async () => {
  const harness = channelHarness();
  const block = { kind: 'diagram', id: 'd1', caption: '그림', layout: 'sequence',
    nodes: [{ id: 'a', label: '입력', tone: 'neutral' }, { id: 'b', label: '출력', tone: 'neutral' }] };
  const blockEvent = JSON.stringify({ type: 'block_ready', slot: 0, id: 'd1', block });
  const parts = blockEvent.match(/.{1,20}/g)!;
  harness.internals.invoke = async (cmd: string, args: Record<string, any>) => {
    harness.invoked.push({ cmd, args });
    if (cmd === 'get_google_account') return { generation: 3 };
    if (cmd === 'video_explanations') {
      const id = Number(/^__CHANNEL__:(\d+)$/.exec(args.stream_channel)![1]);
      const send = harness.callbacks.get(id)!;
      const frames: any[] = [
        { type: 'prose_delta', block: 0, text: '먼저 설명합니다.' },
        ...parts.map((data, i) => ({ $chunk: true, i, of: parts.length, data })),
        { type: 'prose_end', block: 0 },
      ];
      // Deliver out of order, the way a channel may interleave frames.
      for (const index of [2, 0, frames.length - 1, 1, ...Array.from({ length: frames.length - 3 }, (_, i) => i + 3)]) {
        send({ message: frames[index], index });
      }
      send({ end: true, index: frames.length });
      return { conversation: { id: '0123456789abcdef0123456789abcdef' }, turns: [], attempts: [], cost_krw: 0, reused: false };
    }
    throw { status: 404 };
  };
  const events: any[] = [];
  const reply = await streamRequest(
    'POST',
    '/videos/vk/explanations',
    { cue_seq: 0, start_utf16: 0, end_utf16: 1, submission_id: 'reader-1' },
    (event) => events.push(event),
  );
  expect(reply.status).toBe(200);
  expect(reply.body.conversation.id).toBe('0123456789abcdef0123456789abcdef');
  expect(events.map((event) => event.type)).toEqual(['prose_delta', 'block_ready', 'prose_end']);
  expect(events[1].block.nodes).toHaveLength(2);
  const call = harness.invoked.find((entry) => entry.cmd === 'video_explanations')!;
  expect(call.args.stream_channel).toMatch(/^__CHANNEL__:\d+$/);
  expect(call.args.account_generation).toBe(3);
  expect(call.args.explanation_action).toBe('create');
  expect(harness.callbacks.size).toBe(0);
});

test('a channel event arriving after an account change is dropped and the call reports account_changed', async () => {
  const harness = channelHarness();
  harness.internals.invoke = async (cmd: string, args: Record<string, any>) => {
    harness.invoked.push({ cmd, args });
    if (cmd === 'get_google_account') return { generation: 5 };
    if (cmd === 'create_explanation_turn') {
      const id = Number(/^__CHANNEL__:(\d+)$/.exec(args.stream_channel)![1]);
      const send = harness.callbacks.get(id)!;
      send({ message: { type: 'prose_delta', block: 0, text: '바뀌기 전' }, index: 0 });
      window.dispatchEvent(new Event('vto-account-changed'));
      send({ message: { type: 'prose_delta', block: 0, text: '바뀐 뒤' }, index: 1 });
      return { conversation: { id: '0123456789abcdef0123456789abcdef' }, turns: [], attempts: [], cost_krw: 0, reused: false };
    }
    throw { status: 404 };
  };
  const events: any[] = [];
  const reply = await streamRequest(
    'POST',
    '/explanations/0123456789abcdef0123456789abcdef/turns',
    { message: '질문', submission_id: 'reader-2' },
    (event) => events.push(event),
  );
  expect(reply.status).toBe(409);
  expect(reply.body.error).toBe('account_changed');
  expect(events.map((event) => event.text)).toEqual(['바뀌기 전']);
  expect(harness.callbacks.size).toBe(0);
});

test('a broken HTTP event stream settles as an unreachable reply instead of rejecting', async () => {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  vi.stubGlobal('fetch', async () => new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
  const events: any[] = [];
  const pending = streamRequest('POST', '/videos/vk/explanations', { cue_seq: 0, start_utf16: 0, end_utf16: 1, submission_id: 'reader-3' }, (event) => events.push(event));
  controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'prose_delta', block: 0, text: '흘러온 글' })}\n\n`));
  await vi.waitFor(() => expect(events).toHaveLength(1));
  controller.error(new Error('connection reset'));
  const reply = await pending;
  expect(reply.status).toBe(0);
  expect(reply.body.error).toBe('unreachable');
  expect(events).toHaveLength(1);
});
