// The envelope-v1 visual contract shared by the answer renderer, the sandbox
// worker and the reader screen (docs/design/visual-runtime.md). Everything here
// is inert data: the program runs only in the QuickJS worker and the view tree
// is validated again at the DOM boundary in tree.ts.

export type ProseBlock = { kind: 'prose'; text: string };
export type CodeBlock = { kind: 'code'; language: string; text: string };
export type EquationBlock = { kind: 'equation'; text: string };
export type VisualBlock = {
  kind: 'visual';
  id: string;
  caption: string;
  fallback: string;
  program: string;
  initial_state: unknown;
};
export type DiagramNode = {
  id: string;
  label: string;
  tone: 'neutral' | 'primary' | 'accent';
  value?: string | number;
};
export type DiagramEdge = { from: string; to: string; label?: string };
export type DiagramStep = { note: string; active: string[]; values?: Record<string, string | number> };
export type DiagramAttribute = { label: string; values: Record<string, string> };
export type MatrixColumn = { id: string; label: string };
export type MatrixCell = { row: string; column: string; value: string | number; tone: 'neutral' | 'primary' | 'accent' };
export type PlotAxis = { label: string; min?: number; max?: number };
export type PlotNode = DiagramNode & { x: number; value: number };
export type DiagramBlock = {
  kind: 'diagram';
  id: string;
  caption: string;
  steps?: DiagramStep[];
} & (
  | { layout: 'flow'; nodes: DiagramNode[]; edges: DiagramEdge[] }
  | { layout: 'sequence'; nodes: DiagramNode[] }
  | { layout: 'bars'; nodes: (DiagramNode & { value: number })[] }
  | { layout: 'compare'; nodes: DiagramNode[]; attributes: DiagramAttribute[] }
  | { layout: 'matrix'; nodes: DiagramNode[]; columns: MatrixColumn[]; cells: MatrixCell[] }
  | { layout: 'plot'; nodes: PlotNode[]; axes: { x: PlotAxis; y: PlotAxis } }
);
export type AnswerBlock = ProseBlock | CodeBlock | EquationBlock | VisualBlock | DiagramBlock;

/** The only event a generated control can emit: a bound name and a bounded scalar. */
export type GuestEvent = { name: string; value: string | number | boolean | null };

/** Limits from the visual sandbox contract. Bytes are UTF-8 JSON bytes. */
export const LIMITS = Object.freeze({
  heapBytes: 32 * 1024 * 1024,
  stackBytes: 512 * 1024,
  initMs: 2000,
  updateMs: 250,
  // The main thread's independent watchdog; a wedged worker is terminated.
  initWatchdogMs: 6000,
  updateWatchdogMs: 1000,
  maxNodes: 512,
  maxDepth: 32,
  maxViewBytes: 256 * 1024,
  maxStateBytes: 64 * 1024,
  maxProgramBytes: 65_536,
  maxInitialStateBytes: 65_536,
  maxTextChars: 4096,
  maxEventName: 64,
  maxControlText: 1024,
});

export type VisualFailure = 'timeout' | 'memory' | 'stack' | 'program' | 'shape' | 'state' | 'view' | 'output' | 'watchdog' | 'worker' | 'error';

export class VisualError extends Error {
  readonly code: VisualFailure;
  constructor(code: VisualFailure) {
    super(code);
    this.code = code;
  }
}

/** Bytes of a JSON value as UTF-8; a value JSON cannot hold counts as unbounded. */
export function jsonBytes(value: unknown): number {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
  return text === undefined ? 0 : new TextEncoder().encode(text).length;
}

/**
 * Node count and depth of a raw view tree, for the worker's pre-check before a
 * result crosses to the main thread. Shapes other than objects with an optional
 * children array are rejected; tag/attribute validation happens in tree.ts.
 */
export function measureView(view: unknown): { nodes: number; depth: number } {
  let nodes = 0;
  let depth = 0;
  const walk = (value: unknown, level: number): void => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new VisualError('shape');
    if (level > LIMITS.maxDepth) throw new VisualError('shape');
    if (++nodes > LIMITS.maxNodes) throw new VisualError('shape');
    depth = Math.max(depth, level);
    const children = (value as { children?: unknown }).children;
    if (children === undefined) return;
    if (!Array.isArray(children)) throw new VisualError('shape');
    for (const child of children) walk(child, level + 1);
  };
  walk(view, 1);
  return { nodes, depth };
}

export function isVisualBlock(block: AnswerBlock | undefined): block is VisualBlock {
  return block?.kind === 'visual';
}

export function checkEvent(event: GuestEvent): boolean {
  if (typeof event.name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(event.name)) return false;
  const value = event.value;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= LIMITS.maxControlText;
  return false;
}

export type WorkerRequest =
  | { seq: number; kind: 'init'; program: string; input: unknown; saved: unknown }
  | { seq: number; kind: 'update'; event: GuestEvent };

export type WorkerReply =
  | { seq: number; ok: true; state: unknown; view: unknown }
  | { seq: number; ok: false; code: VisualFailure };
