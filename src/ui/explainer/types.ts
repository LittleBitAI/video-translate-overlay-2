// The shared subtitle-explanation reader contract for app-owned screens.
//
// One module serves the app's watch screen (direct media and the YouTube
// embed) and the bundled companion over the Windows site window. A host gives
// it P23-P26 requests, the cue list with the digest P8 served, and a player it
// can pause and resume; everything else (selection, history, reading, costs,
// follow-ups, visual state) is here. See docs/design/subtitle-reader.md.

export type Reply = { status: number; body: any };

/** One event of a streamed explanation (prose_delta, diagram_loading, block_ready, slot_skipped). */
export type StreamEvent = { type: string; [key: string]: any };

/** Explainer request that receives the streamed events while it runs. */
export type ExplainerStream = (
  method: string,
  path: string,
  body: Record<string, unknown> | undefined,
  onEvent: (event: StreamEvent) => void,
) => Promise<Reply>;

export type Cue = { seq: number; start_ms: number; end_ms: number; text_ko: string };

/** P23-P26 through the host's account-scoped client. */
export type ExplainerRequest = (method: string, path: string, body?: Record<string, unknown>) => Promise<Reply>;

/** A selection is resolved by the backend: the page never sends the text. */
export type CueSelection = { cue: Cue; start: number; end: number };

/** One reading session's captured player. */
export type PlayerSession = {
  /** Pauses the captured player and records whether it was playing. */
  pause(): void;
  /** Whether the player captured for this session is still the one on screen. */
  alive(): boolean;
  /** Current playback, independent of what the original pause captured. */
  playing(): boolean;
  /** The state just before `pause()`, refined by the host while the pause lands. */
  wasPlaying(): boolean;
  /** Resumes only when it was playing and `alive()`; never used for Close or Escape. */
  resume(): void;
  /** Drops the session: a replaced player, an ad, a navigation or a retired account. */
  retire(): void;
  /** The host's page confirmed whether the player was playing when it paused.
   *  The acknowledgement belongs to `reading` on `page`; a report naming
   *  another session is not this session's. */
  note?(wasPlaying: boolean): void;
  /** The session number this player's pause and Return name, when the host
   *  numbers sessions; a page acknowledgement must carry the same number. */
  reading?: number;
  /** The host page instance those commands name, when its counter restarts
   *  with the page; an acknowledgement must carry the same one. */
  page?: string;
};

export type ExplainerHost = {
  request: ExplainerRequest;
  /** Optional streamed transport; without it the reader waits for the JSON reply. */
  stream?: ExplainerStream;
  /** The video whose subtitles P8 served, or null before a job is known. */
  videoKey(): string | null;
  /** P8's `subtitle_version_digest` for the cues shown now. */
  digest(): string | null;
  /** The cue under the player now; null between cues or in an ad. */
  currentCue(): Cue | null;
  /** Starts a reading session and pauses the playing subtitle there. */
  begin(): PlayerSession | null;
  /** Watch pins the selected cue only for the lifetime of its pause. */
  expanded(open: boolean, selected: { cue: Cue; session: PlayerSession } | null): void;
  /** Whether the reader now blocks a new subtitle drag: a gesture in flight, a
   *  paid answer streaming or the full-width reading view. A conversation left
   *  open on the desktop does not block one. */
  blockNewDrags(block: boolean): void;
  /** Opens the app's settings screen where it lives, without unloading the reader. */
  openSettings(): void;
  /** The cue start for a stored conversation; null when that version is gone. */
  cueStart(cueSeq: number): number | null;
};

/** P23 GET list entry. */
export type ConversationSummary = {
  id: string;
  subtitle_version_digest: string;
  cue_seq: number;
  start_utf16: number;
  end_utf16: number;
  selected_text: string;
  /** The first answer's generated heading; null for conversations without one. */
  topic_title?: string | null;
  created_at: string;
  updated_at: string;
  turns: number;
  cost_krw: number;
};

export type Attempt = {
  id: string;
  kind: 'initial' | 'follow_up' | string;
  state: string;
  error: string | null;
  message: string | null;
  input_amount: number | null;
  output_amount: number | null;
  cost_krw: number | null;
  created_at: string;
  updated_at: string;
};

export type Turn = { seq: number; question: string | null; blocks: { version: number; blocks: import('../visual/contract').AnswerBlock[] }; attempt_id: string; created_at: string };

export type ConversationView = {
  conversation: {
    id: string;
    video_key: string;
    subtitle_version_digest: string;
    cue_seq: number;
    start_utf16: number;
    end_utf16: number;
    selected_text: string;
    /** The first answer's generated heading; null for conversations without one. */
    topic_title?: string | null;
    /** The saved video's own title. */
    title: string;
    source_sentence: string;
    before: string[];
    after: string[];
    terms: { source: string; target: string }[];
    created_at: string;
    updated_at: string;
  };
  turns: Turn[];
  attempts: Attempt[];
  visual_state: unknown;
  cost_krw: number;
  reused: boolean;
  account_generation?: number;
};

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
/** A submission id names one person gesture; a retry is a new one. */
export function submissionId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 63];
  return `reader-${out}`;
}

/** `m:ss`, or `h:mm:ss` from an hour: the selected cue's own start. */
export function timestamp(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '';
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`;
}

/** Won with at most one decimal, as the rest of the app shows money. */
export function won(krw: number | null | undefined): string {
  return `${(krw ?? 0).toLocaleString('ko-KR', { maximumFractionDigits: 1 })}원`;
}

/**
 * The UTF-16 offsets a browser selection covers inside `node`, or null when
 * the selection is not inside that one text node. Selection APIs already
 * report UTF-16 code units, the same unit P23 names.
 */
export function offsetsInside(node: Text, selection: globalThis.Selection): { start: number; end: number } | null {
  const sel = selection;
  if (!sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const { startContainer, startOffset, endContainer, endOffset } = range;
  if (startContainer !== node || endContainer !== node) return null;
  const low = Math.min(startOffset, endOffset);
  const high = Math.max(startOffset, endOffset);
  return low === high ? null : { start: low, end: high };
}

/** The caret offset inside `node` for a pointer, clamped to the text. */
export function caretOffset(node: Text, x: number, y: number): number {
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null; caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  const length = node.data.length;
  let range: Range | null = doc.caretRangeFromPoint?.(x, y) ?? null;
  if (!range && doc.caretPositionFromPoint) {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) {
      range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
    }
  }
  if (!range) return 0;
  if (range.startContainer === node) return range.startOffset;
  // The pointer left the text (its padding or the line box): the nearest end.
  const parent = node.parentElement;
  if (parent && range.startContainer instanceof Element && parent.contains(range.startContainer)) {
    return parent.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_PRECEDING ? length : 0;
  }
  return 0;
}

/** A trimmed chip still points into the unmodified cue. */
export type SubtitleTerm = { text: string; start_utf16: number; end_utf16: number };

/** A stored conversation's total, or null when any dispatched attempt's cost is unknown. */
export function conversationCost(view: ConversationView): number | null {
  if (view.attempts.some((a) => a.cost_krw == null)) return null;
  return view.cost_krw;
}

/** Whether the conversation has an attempt that failed without a stored turn. */
export function failedAttempts(view: ConversationView): Attempt[] {
  const answered = new Set(view.turns.map((t) => t.attempt_id));
  return view.attempts.filter((a) => !answered.has(a.id) && a.state !== 'succeeded');
}

/** P26 stores at most 16 KiB for the whole conversation. */
export const VISUAL_STATE_BYTES = 16 * 1024;
