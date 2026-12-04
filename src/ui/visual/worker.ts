// The dedicated worker: one active visual, a fresh QuickJS WebAssembly runtime
// per program, and no host capability beyond the two calls below. The guest
// sees only ECMAScript: no DOM, network, storage, timers, modules or Tauri IPC.
// Results leave as JSON text, are measured here, and are validated again at the
// DOM boundary on the main thread.

import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSRuntime,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core';
import variant from '@jitl/quickjs-singlefile-browser-release-sync';
import {
  LIMITS,
  checkEvent,
  jsonBytes,
  measureView,
  type GuestEvent,
  type VisualFailure,
  type WorkerReply,
  type WorkerRequest,
} from './contract';

const worker = self as unknown as DedicatedWorkerGlobalScope;

let modulePromise: Promise<QuickJSWASMModule> | undefined;
let runtime: QuickJSRuntime | null = null;
let context: QuickJSContext | null = null;
/** The host-side entry point: (1, input) or (2, {state, event}) as JSON, returns JSON. */
let bridge: QuickJSHandle | null = null;
let state: unknown;
let initialized = false;
let dead = false;
let deadline = Number.POSITIVE_INFINITY;

class GuestFailure extends Error {
  constructor(readonly code: VisualFailure) {
    super(code);
  }
}

worker.onmessage = (event: MessageEvent<WorkerRequest>) => {
  void handle(event.data);
};

async function handle(request: WorkerRequest) {
  if (dead) return;
  try {
    if (request.kind === 'init') await initialize(request);
    else if (request.kind === 'update') applyUpdate(request);
    else throw new GuestFailure('shape');
  } catch (error) {
    dead = true;
    const code = failureCode(error);
    post({ seq: request.seq, ok: false, code });
    dispose();
  }
}

async function initialize(request: Extract<WorkerRequest, { kind: 'init' }>) {
  if (initialized) throw new GuestFailure('shape');
  if (typeof request.program !== 'string' || request.program.trim().length === 0) throw new GuestFailure('program');
  if (request.program.length > LIMITS.maxProgramBytes) throw new GuestFailure('program');
  if (jsonBytes(request.input) > LIMITS.maxInitialStateBytes) throw new GuestFailure('state');
  if (request.saved !== undefined && jsonBytes(request.saved) > LIMITS.maxStateBytes) request.saved = undefined;

  modulePromise ??= newQuickJSWASMModuleFromVariant(variant);
  const quickjs = await modulePromise;

  runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(LIMITS.heapBytes);
  runtime.setMaxStackSize(LIMITS.stackBytes);
  runtime.setInterruptHandler(() => Date.now() > deadline);
  context = runtime.newContext();

  // Program source and init share the 2-second initialization deadline.
  deadline = Date.now() + LIMITS.initMs;
  const evaluated = context.evalCode(request.program, 'visual.js');
  if (evaluated.error) {
    const code = guestErrorCode(evaluated.error);
    evaluated.error.dispose();
    throw new GuestFailure(code);
  }
  evaluated.value.dispose();

  const init = context.getProp(context.global, 'init');
  const update = context.getProp(context.global, 'update');
  const functions = context.typeof(init) === 'function' && context.typeof(update) === 'function';
  init.dispose();
  update.dispose();
  if (!functions) throw new GuestFailure('program');

  const entry = context.evalCode(
    '(function (which, payload) {\n' +
      '  var args = JSON.parse(payload);\n' +
      '  var out = which === 1 ? init(args.input) : update(args.state, args.event);\n' +
      '  return JSON.stringify(out);\n' +
      '})',
    'visual-entry.js',
  );
  if (entry.error) {
    const code = guestErrorCode(entry.error);
    entry.error.dispose();
    throw new GuestFailure(code);
  }
  bridge = entry.value;

  // Program evaluation, the entry setup and init share the initialization deadline.
  let result = run(1, { input: request.input === undefined ? null : request.input }, 'init', true);
  // Restoring a reader-owned state is one ordinary update. Only an absent entry
  // means "start from initial_state": a saved null is a real state. A program
  // that cannot rebuild from the saved state keeps the state init produced.
  if (request.saved !== undefined) {
    try {
      result = run(2, { state: request.saved, event: { name: '$restore', value: null } }, 'update');
    } catch (error) {
      // A plain exception while rebuilding keeps init's result; anything that
      // threatens interpreter health (deadline, memory, stack) fails the visual.
      if (!(error instanceof GuestFailure) || error.code !== 'program') throw error;
    }
  }
  initialized = true;
  state = result.state;
  post({ seq: request.seq, ok: true, state: result.state, view: result.view });
}

function applyUpdate(request: Extract<WorkerRequest, { kind: 'update' }>) {
  if (!initialized || !bridge) throw new GuestFailure('program');
  const event = request.event;
  if (!event || !checkEvent(event)) throw new GuestFailure('shape');
  const result = run(2, { state, event }, 'update');
  state = result.state;
  post({ seq: request.seq, ok: true, state: result.state, view: result.view });
}

function run(
  which: 1 | 2,
  payload: { input?: unknown; state?: unknown; event?: GuestEvent },
  phase: 'init' | 'update',
  keepDeadline = false,
) {
  const ctx = context;
  const fn = bridge;
  if (!ctx || !fn) throw new GuestFailure('program');
  if (!keepDeadline) deadline = Date.now() + (phase === 'init' ? LIMITS.initMs : LIMITS.updateMs);
  let result;
  const payloadHandle = ctx.newString(JSON.stringify(payload));
  const whichHandle = ctx.newNumber(which);
  try {
    result = ctx.callFunction(fn, ctx.undefined, whichHandle, payloadHandle);
  } finally {
    payloadHandle.dispose();
    whichHandle.dispose();
  }
  if (result.error) {
    const code = guestErrorCode(result.error);
    result.error.dispose();
    throw new GuestFailure(code);
  }
  let json: string;
  try {
    json = ctx.getString(result.value);
  } catch {
    result.value.dispose();
    throw new GuestFailure('shape');
  }
  result.value.dispose();
  return checkedResult(json);
}

function checkedResult(json: string): { state: unknown; view: unknown } {
  // A guest string is already bounded by the 32 MiB heap; reject long output
  // before parsing it into the worker's own memory.
  if (json.length > 400_000) throw new GuestFailure('output');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new GuestFailure('shape');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new GuestFailure('shape');
  const result = parsed as { state?: unknown; view?: unknown };
  if (!('state' in result) || !('view' in result)) throw new GuestFailure('shape');
  if (jsonBytes(result.state) > LIMITS.maxStateBytes) throw new GuestFailure('state');
  if (jsonBytes(result.view) > LIMITS.maxViewBytes) throw new GuestFailure('output');
  try {
    measureView(result.view);
  } catch {
    throw new GuestFailure('shape');
  }
  return { state: result.state, view: result.view };
}

/** Interrupt (deadline), out-of-memory and stack exhaustion are named; the caller only needs "failed". */
function guestErrorCode(handle: QuickJSHandle): VisualFailure {
  const ctx = context;
  let message = '';
  try {
    if (ctx) {
      const dumped = ctx.dump(handle) as unknown;
      if (dumped && typeof dumped === 'object' && 'message' in dumped) message = String((dumped as { message: unknown }).message);
    }
  } catch {
    message = '';
  }
  if (Date.now() >= deadline || /interrupted/i.test(message)) return 'timeout';
  if (/out of memory/i.test(message)) return 'memory';
  if (/stack/i.test(message)) return 'stack';
  return 'program';
}

function failureCode(error: unknown): VisualFailure {
  if (error instanceof GuestFailure) return error.code;
  const text = String(error);
  if (Date.now() >= deadline) return 'timeout';
  if (/out of memory/i.test(text)) return 'memory';
  return 'error';
}

function post(reply: WorkerReply) {
  worker.postMessage(reply);
}

function dispose() {
  initialized = false;
  state = undefined;
  try {
    bridge?.dispose();
  } catch {
    /* a broken runtime may already own it */
  }
  try {
    context?.dispose();
  } catch {
    /* ignore */
  }
  try {
    runtime?.dispose();
  } catch {
    /* ignore */
  }
  bridge = null;
  context = null;
  runtime = null;
}
