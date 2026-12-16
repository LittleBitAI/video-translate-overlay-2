// The Tauri IPC path of the explanation stream: a channel string argument,
// chunked large events reassembled by the reader, and the final JSON reply.
import { expect, test, vi } from 'vitest';
import { streamRequest } from '../../src/ui/api';

test('a Tauri channel stream reassembles chunked events and keeps the final reply', async () => {
  const callbacks = new Map<number, (message: unknown) => void>();
  let nextId = 1;
  const invoked: { cmd: string; args: Record<string, any> }[] = [];
  vi.stubGlobal('__TAURI_INTERNALS__', {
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
      if (cmd === 'video_explanations') {
        const id = Number(/^__CHANNEL__:(\d+)$/.exec(args.stream_channel)![1]);
        const send = (message: unknown) => callbacks.get(id)!(message);
        send({ type: 'prose_delta', text: '먼저 설명합니다.' });
        const block = { kind: 'diagram', id: 'd1', caption: '그림', layout: 'sequence',
          nodes: [{ id: 'a', label: '입력', tone: 'neutral' }, { id: 'b', label: '출력', tone: 'neutral' }] };
        const text = JSON.stringify({ type: 'block_ready', slot: 0, id: 'd1', block });
        const parts = text.match(/.{1,20}/g)!;
        parts.forEach((data, i) => send({ $chunk: true, i, of: parts.length, data }));
        return { conversation: { id: '0123456789abcdef0123456789abcdef' }, turns: [], attempts: [], cost_krw: 0, reused: false };
      }
      throw { status: 404 };
    },
  });
  const events: any[] = [];
  const reply = await streamRequest(
    'POST',
    '/videos/vk/explanations',
    { cue_seq: 0, start_utf16: 0, end_utf16: 1, submission_id: 'reader-1' },
    (event) => events.push(event),
  );
  expect(reply.status).toBe(200);
  expect(reply.body.conversation.id).toBe('0123456789abcdef0123456789abcdef');
  expect(events.map((event) => event.type)).toEqual(['prose_delta', 'block_ready']);
  expect(events[1].block.nodes).toHaveLength(2);
  const call = invoked.find((entry) => entry.cmd === 'video_explanations')!;
  expect(call.args.stream_channel).toMatch(/^__CHANNEL__:\d+$/);
  expect(call.args.account_generation).toBe(3);
  expect(call.args.explanation_action).toBe('create');
  expect(callbacks.size).toBe(0);
});
