// Main-thread owner of one visual worker. It serializes init/update, keeps one
// request in flight, coalesces repeated control events, and runs a watchdog the
// guest cannot touch: a worker that stops answering is terminated. One runtime
// serves exactly one visual block; switching or leaving disposes it.

import { LIMITS, checkEvent, type GuestEvent, type VisualFailure, type WorkerReply, type WorkerRequest } from './contract';

type RequestBody =
  | { kind: 'init'; program: string; input: unknown; saved: unknown }
  | { kind: 'update'; event: GuestEvent };

type QueuedEvent = { event: GuestEvent; coalesce: boolean };

export type RuntimeHandlers = {
  onResult: (result: { state: unknown; view: unknown }) => void;
  onFailure: (code: VisualFailure) => void;
};

export class VisualRuntime {
  #handlers: RuntimeHandlers;
  #worker: Worker | null = null;
  #seq = 0;
  #outstanding: number | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #queue: QueuedEvent[] = [];
  #ready = false;
  #closed = false;

  constructor(handlers: RuntimeHandlers) {
    this.#handlers = handlers;
    try {
      this.#worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'vto-visual' });
      this.#worker.addEventListener('message', this.#onMessage);
      this.#worker.addEventListener('error', this.#onError);
    } catch {
      this.#fail('worker');
    }
  }

  init(program: string, input: unknown, saved: unknown) {
    if (this.#closed) return;
    this.#send({ kind: 'init', program, input, saved }, LIMITS.initWatchdogMs);
  }

  update(event: GuestEvent, coalesce = false) {
    if (this.#closed || !this.#ready || !checkEvent(event)) return;
    if (this.#outstanding !== null) {
      // Only a live input value may replace its predecessor. Discrete actions
      // (button clicks, checkbox toggles, committed changes) all survive in order.
      const last = this.#queue.at(-1);
      if (coalesce && last?.coalesce && last.event.name === event.name) last.event = event;
      else if (this.#queue.length < 64) this.#queue.push({ event, coalesce });
      return;
    }
    this.#send({ kind: 'update', event }, LIMITS.updateWatchdogMs);
  }

  dispose() {
    if (this.#closed) return;
    this.#closed = true;
    this.#clearTimer();
    this.#queue = [];
    this.#outstanding = null;
    if (this.#worker) {
      this.#worker.removeEventListener('message', this.#onMessage);
      this.#worker.removeEventListener('error', this.#onError);
      this.#worker.terminate();
      this.#worker = null;
    }
  }

  #send(body: RequestBody, watchdogMs: number) {
    if (!this.#worker) return this.#fail('worker');
    const seq = ++this.#seq;
    this.#outstanding = seq;
    this.#clearTimer();
    this.#timer = setTimeout(() => this.#fail('watchdog'), watchdogMs);
    try {
      this.#worker.postMessage({ ...body, seq } as WorkerRequest);
    } catch {
      this.#fail('worker');
    }
  }

  #onMessage = (event: MessageEvent<WorkerReply>) => {
    const reply = event.data;
    if (!reply || typeof reply !== 'object' || reply.seq !== this.#outstanding) return;
    this.#outstanding = null;
    this.#clearTimer();
    if (!reply.ok) {
      this.#fail(reply.code);
      return;
    }
    this.#ready = true;
    this.#handlers.onResult({ state: reply.state, view: reply.view });
    const next = this.#queue.shift();
    if (next) this.#send({ kind: 'update', event: next.event }, LIMITS.updateWatchdogMs);
  };

  #onError = () => {
    this.#fail('worker');
  };

  #fail(code: VisualFailure) {
    if (this.#closed) return;
    this.dispose();
    this.#handlers.onFailure(code);
  }

  #clearTimer() {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}
