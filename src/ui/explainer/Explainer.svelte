<!-- The shared subtitle-explanation reader (docs/design/subtitle-reader.md).
     A host gives it P23-P26 requests, the cue list with the digest P8 served,
     and a player it can pause and resume. Selection, history, follow-ups,
     costs and visual state live here. Watch mounts it in the study rail. -->
<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import Answer from '../visual/Answer.svelte';
  import { jsonBytes, type AnswerBlock } from '../visual/contract';
  import {
    VISUAL_STATE_BYTES, conversationCost, failedAttempts, submissionId, type SubtitleTerm,
    timestamp, won, type ConversationSummary, type ConversationView, type Cue, type CueSelection,
    type ExplainerHost, type PlayerSession, type Reply, type StreamEvent,
  } from './types';

  type Content = 'select' | 'conversation';
  type Mode = 'select' | 'history' | 'conversation';
  type LiveItem =
    | { kind: 'prose'; block: number; text: string; open: boolean }
    | { kind: 'loading'; slot: number; id: string; caption: string }
    | { kind: 'block'; block: AnswerBlock };

  let {
    host,
    terms = false,
    dock = 'overlay',
    tab = 'explain',
    ontab = () => {},
    onclosed = () => {},
    onstate = () => {},
  }: {
    host: ExplainerHost;
    terms?: boolean;
    dock?: 'overlay' | 'rail';
    /** The rail tab this reader answers to; the desktop rail decides what it shows. */
    tab?: 'summary' | 'explain' | 'history';
    /** Asks the rail to show another tab, as opening a history entry does. */
    ontab?: (tab: 'explain' | 'history') => void;
    onclosed?: () => void;
    onstate?: (state: { open: boolean; mode: Mode; expanded: boolean; zoomed: boolean; hasContent: boolean }) => void;
  } = $props();

  let open = $state(false);
  /** What 설명 shows: the selection step or the active conversation. */
  let content = $state<Content>('select');
  /** The overlay dock's own screen; the rail's tabs decide theirs. */
  let localScreen = $state<'explain' | 'history'>('explain');
  /** The cue of the selection step (keyboard, touch and the token picker). */
  let keyboardCue = $state<Cue | null>(null);
  /** The cue of the gesture in flight, from the right-press until its release. */
  let dragCue = $state<Cue | null>(null);
  /** A right-press is held and its release has not arrived yet. */
  let pressed = $state(false);
  /** The cue range submitted for the explanation now being created. */
  let selection = $state<CueSelection | null>(null);
  let session: PlayerSession | null = null;
  /** The video and version the press captured: a report naming a replacement
   *  version must not change what a release of that gesture submits. */
  let pressedIdentity: { key: string; digest: string } | null = null;
  let view = $state<ConversationView | null>(null);
  let list = $state<ConversationSummary[] | null>(null);
  let listBusy = $state(false);
  let listError = $state<{ text: string } | null>(null);
  let busy = $state(false);
  let deleting = $state(false);
  let confirmingDelete = $state(false);
  /** Why the last confirmed delete failed, naming the conversation it belongs to: the
   *  conversation stays on screen with a retry, and another one never inherits it. */
  let deleteError = $state<{ id: string; text: string } | null>(null);
  let error = $state<{ text: string; retry?: 'create' | 'turn'; settings?: boolean; stale?: boolean } | null>(null);
  let follow = $state('');
  let sending = $state(false);
  /** The answer arriving now: streamed prose, inline diagram loaders and ready blocks. */
  let live = $state<{ question: string | null; items: LiveItem[] } | null>(null);
  /** The topic title streamed before the blocks of a first answer. */
  let liveTitle = $state<string | null>(null);
  let followError = $state<{ text: string; retry: boolean } | null>(null);
  let visualStates = $state<Record<string, unknown>>({});
  let visualNotice = $state('');
  let retired = $state(false);
  let generation = 0;
  let listToken = 0;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingVisual: { id: string; state: Record<string, unknown> } | null = null;
  let previousFocus: HTMLElement | null = null;
  let panel = $state<HTMLElement>();
  let closeButton = $state<HTMLButtonElement>();
  let sheetExpanded = $state(true);
  /** The full-width reading view, explained by the 확대/축소 header control. */
  let zoomed = $state(false);
  /** Whether the conversation's original subtitle quote is shown under its heading. */
  let quoteOpen = $state(false);
  /** The history rows whose original subtitle quote is shown. */
  let openedQuotes = $state<Record<string, boolean>>({});
  /** Touch selection: tapping one term explains it; phrase mode picks a range first. */
  let phraseMode = $state(false);
  let phraseAnchor = $state(-1);
  let phraseStart = $state(0);
  let phraseEnd = $state(0);
  /** Web token chip selection in select mode, synced alongside #vto-keyboard-cue. */
  let pickedTokenIndices = $state<number[]>([]);

  let tokens = $state<SubtitleTerm[]>([]);
  let tokenNotice = $state('');

  async function loadTokens(cue: Cue) {
    const mine = generation;
    tokens = [];
    tokenNotice = '낱말을 분석하는 중입니다.';
    const r = await host.request('POST', '/subtitles/tokenize', { text: cue.text_ko });
    if (mine !== generation || retired || handleReply(r)) return;
    if (r.status === 200 && Array.isArray(r.body?.tokens)) {
      tokens = r.body.tokens;
      tokenNotice = tokens.length ? '' : '선택할 낱말이 없습니다.';
    } else {
      tokenNotice = r.body?.message || '낱말을 불러오지 못했습니다. 자막 전체를 설명할 수 있습니다.';
    }
  }

  const phrase = $derived.by(() => {
    if (!keyboardCue || phraseEnd <= phraseStart) return null;
    return { start: phraseStart, end: phraseEnd, text: keyboardCue.text_ko.slice(phraseStart, phraseEnd) };
  });
  const chipSelection = $derived.by(() => {
    if (!keyboardCue || !pickedTokenIndices.length) return null;
    const picked = pickedTokenIndices.map((i) => tokens[i]).filter(Boolean);
    if (!picked.length) return null;
    const start = Math.min(...picked.map((t) => t.start_utf16));
    const end = Math.max(...picked.map((t) => t.end_utf16));
    return end > start ? { start, end } : null;
  });
  const pickedRange = $derived(chipSelection);
  const activeSelectPreview = $derived(pickedRange
    ? keyboardCue?.text_ko.slice(pickedRange.start, pickedRange.end) : '');

  /** The whole-window side panel from 768 px in landscape; a bottom sheet/drawer otherwise. */
  let wide = $state(false);
  let media: MediaQueryList | undefined;
  const onMedia = (e: MediaQueryListEvent) => (wide = e.matches);
  if (typeof window !== 'undefined') {
    media = window.matchMedia(untrack(() => dock) === 'rail' ? '(min-width: 768px)' : '(min-width: 768px) and (min-aspect-ratio: 1/1)');
    wide = media.matches;
    media.addEventListener('change', onMedia);
  }

  /** The desktop rail keeps its own tab bar and drops the panel-only controls. */
  const desktopRail = $derived(dock === 'rail' && wide);
  /** What the reader shows now: the 설명 step or the 기록 list. */
  const screen = $derived<'explain' | 'history'>(dock === 'rail' ? (tab === 'history' ? 'history' : 'explain') : localScreen);
  const mode = $derived<Mode>(screen === 'history' ? 'history' : content);
  /** The rail keeps the reader mounted on 요약 but hides it: not the reader's own screen. */
  const hidden = $derived(dock === 'rail' && tab === 'summary');
  /** The conversation's follow-up form is on screen. */
  const showingConversation = $derived(screen === 'explain' && content === 'conversation' && !!view);
  /** The 설명 step holds something of its own: a conversation, a selection step, a request or an error. */
  const hasContent = $derived(!!view || !!selection || !!keyboardCue || !!live || !!error || busy || sending);
  /** A gesture in flight, a paid answer streaming or the full-width view blocks a
   *  new drag; a finished conversation left open on the desktop does not. */
  const blocking = $derived(pressed || busy || sending || deleting || zoomed || (open && (dock === 'overlay' || !wide)));
  const canStartNew = $derived(!!host.currentCue());

  $effect(() => {
    host.blockNewDrags(blocking);
  });

  // Switching away from 설명 restores the split view.
  $effect(() => {
    if (!desktopRail || tab !== 'explain') zoomed = false;
  });

  $effect(() => {
    onstate({ open, mode, expanded: sheetExpanded, zoomed, hasContent });
  });

  const conversationCostText = $derived.by(() => {
    if (!view) return '';
    const cost = conversationCost(view);
    return cost == null ? '든 비용 일부를 알 수 없음' : `든 비용 ${won(cost)}`;
  });

  const cueTime = $derived.by(() => {
    if (!view) return selection ? timestamp(selection.cue.start_ms) : '';
    return timestamp(host.cueStart(view.conversation.cue_seq));
  });

  /** The conversation's heading is its topic title, falling back to the selected wording. */
  const heading = $derived.by(() => {
    if (screen === 'history') return '설명 기록';
    if (view) return view.conversation.topic_title || view.conversation.selected_text;
    return liveTitle || '자막 설명';
  });

  /** The quote of the selection step: the submitted range, else the pressed or picked cue. */
  const selectionQuote = $derived.by(() => {
    if (selection) {
      return { text: selection.cue.text_ko.slice(selection.start, selection.end), time: timestamp(selection.cue.start_ms) };
    }
    const cue = dragCue ?? keyboardCue;
    return cue ? { text: cue.text_ko, time: timestamp(cue.start_ms) } : null;
  });

  /** Captures the player for a gesture or the explicit selection action, and
   *  pauses it on the version the person is looking at. */
  function capture(): boolean {
    const key = host.videoKey();
    const digest = host.digest();
    if (retired || !key || !digest) return false;
    const next = host.begin();
    if (!next) return false;
    session?.retire();
    next.pause();
    session = next;
    pressedIdentity = { key, digest };
    if (!open) previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return true;
  }

  /** Right-press: capture and pause the player and freeze this cue, before any panel shows. */
  export function press(cue: Cue): boolean {
    if (retired || pressed) return false;
    if (busy || sending || deleting || zoomed) return false;
    // Only the desktop rail lets a new gesture start while a reader is shown.
    if (open && (dock === 'overlay' || !wide)) return false;
    if (!capture()) return false;
    dragCue = cue;
    selection = null;
    resetPhrase();
    pressed = true;
    return true;
  }

  function resetPhrase(): void {
    phraseMode = false;
    phraseAnchor = -1;
    phraseStart = 0;
    phraseEnd = 0;
    pickedTokenIndices = [];
  }

  function openShell(): void {
    open = true;
    sheetExpanded = true;
    tick().then(() => closeButton?.focus());
  }

  /** Clears the active explanation step without closing the account or the tab. */
  function clearStep(): void {
    generation++;
    content = 'select';
    view = null;
    live = null;
    liveTitle = null;
    error = null;
    deleteError = null;
    followError = null;
    follow = '';
    selection = null;
    dragCue = null;
    keyboardCue = null;
    tokens = [];
    tokenNotice = '';
    resetPhrase();
    visualStates = {};
    visualNotice = '';
    quoteOpen = false;
    confirmingDelete = false;
  }

  /** An open reader that holds nothing but the 기록 list parks, so the rail's own
   *  guide stands in instead of an empty selection step. */
  function parkIfEmpty(): void {
    if (!open || view || selection || keyboardCue || live || error || busy || sending) return;
    clearReader();
    host.expanded(false, null);
  }

  /** The keyboard, + 새 대화 or open_select action: the current cue, selectable
   *  inside the reader. The earlier conversation stays in 기록. */
  export function selectCurrent(): boolean {
    if (retired || pressed || busy || sending || deleting) return false;
    const cue = host.currentCue();
    if (!cue) {
      parkIfEmpty();
      return false;
    }
    // The explicit action leaves the expanded reading view, whose video stage is hidden.
    if (zoomed) zoomed = false;
    // Only an uninterrupted pause can carry its original Return behavior through history.
    if (session && (!session.alive() || session.playing())) {
      session.retire();
      session = null;
      pressedIdentity = null;
    }
    if (session) {
      if (!pressedIdentity || pressedIdentity.key !== host.videoKey() || pressedIdentity.digest !== host.digest()) return false;
    } else if (!capture()) {
      parkIfEmpty();
      return false;
    }
    if (!open) openShell();
    flushVisual();
    clearStep();
    keyboardCue = cue;
    pressed = false;
    host.expanded(true, session ? { cue, session } : null);
    ontab('explain');
    void loadTokens(cue);
    return true;
  }

  /** The 기록 tab: show the stored conversations without touching the open explanation. */
  export function history(): boolean {
    if (retired || !host.videoKey()) return false;
    if (!open) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      open = true;
      sheetExpanded = true;
    }
    if (dock !== 'rail') localScreen = 'history';
    ontab('history');
    void loadList();
    return true;
  }

  /** A cancelled or empty drag: the person did not select anything, so the player resumes. */
  export function abort(): void {
    pressed = false;
    dragCue = null;
    if (session?.alive() && session.wasPlaying()) session.resume();
    session?.retire();
    session = null;
    pressedIdentity = null;
    if (!open) keyboardCue = null;
  }

  /** Android Back: close the reader without resuming playback. */
  export function back(): void {
    if (open) close(false);
  }

  /** Retire before close can flush a save through the replacement account. */
  export function dismiss(reason?: 'account'): void {
    if (reason === 'account') retired = true;
    generation++;
    session?.retire();
    session = null;
    close(false, true);
  }

  /** Close the reader without resuming playback (called by 닫기). */
  export function closePanel(): void {
    if (open) close(false);
  }

  function clearReader(): void {
    generation++;
    session?.retire();
    session = null;
    pressedIdentity = null;
    pressed = false;
    open = false;
    content = 'select';
    localScreen = 'explain';
    list = null;
    listBusy = false;
    listError = null;
    busy = false;
    sending = false;
    deleting = false;
    zoomed = false;
    openedQuotes = {};
    // A queued visual save names a conversation that is closing or being deleted.
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = undefined;
    pendingVisual = null;
    clearStep();
    sheetExpanded = true;
  }

  function close(resume: boolean, silent = false): void {
    flushVisual();
    if (resume && session?.alive() && session.wasPlaying()) session.resume();
    const wasOpen = open;
    clearReader();
    if (wasOpen) host.expanded(false, null);
    if (!silent) {
      const back = previousFocus;
      previousFocus = null;
      if (back?.isConnected) tick().then(() => back.focus());
    }
    if (wasOpen) onclosed();
  }

  /** A band selection: explain exactly this UTF-16 range of the frozen cue. A
   *  conversation already open stays in 기록 while this one is made. */
  export function explain(cue: Cue, start: number, end: number): void {
    if (busy || sending || deleting) return;
    if (!session && !press(cue)) return;
    if (!open) openShell();
    flushVisual();
    clearStep();
    selection = { cue, start, end };
    pressed = false;
    host.expanded(true, session ? { cue, session } : null);
    ontab('explain');
    create();
  }

  async function create(): Promise<void> {
    // The pressed version, not the latest report: the backend resolves the
    // offsets against the digest the person actually selected from.
    const key = pressedIdentity?.key ?? host.videoKey();
    const digest = pressedIdentity?.digest ?? host.digest();
    if (!selection || !key || !digest) return;
    const mine = ++generation;
    busy = true;
    error = null;
    content = 'select';
    liveTitle = null;
    const r = await streamInto(mine, 'POST', `/videos/${encodeURIComponent(key)}/explanations`, {
      subtitle_version_digest: digest,
      cue_seq: selection.cue.seq,
      start_utf16: selection.start,
      end_utf16: selection.end,
      submission_id: submissionId(),
    }, null);
    if (mine !== generation || retired) return;
    busy = false;
    if (r.status === 200 && r.body?.conversation) {
      show(r.body);
      return;
    }
    live = null;
    liveTitle = null;
    failure(r, 'create');
  }

  async function streamInto(
    mine: number,
    method: string,
    path: string,
    body: Record<string, unknown>,
    question: string | null,
  ): Promise<Reply> {
    live = { question, items: [] };
    const onEvent = (event: StreamEvent) => {
      if (mine !== generation || retired) return;
      applyStreamEvent(event);
    };
    try {
      return host.stream ? await host.stream(method, path, body, onEvent) : await host.request(method, path, body);
    } catch {
      // Every transport failure becomes an ordinary failed reply so the
      // reader clears its busy state and shows the error.
      return { status: 0, body: { error: 'unreachable', message: '앱에 닿지 않습니다. 잠시 뒤에 다시 해 주세요.' } };
    }
  }

  function applyStreamEvent(event: StreamEvent): void {
    if (!live) return;
    const items = live.items;
    const text = typeof event.text === 'string' ? event.text : '';
    const block = typeof event.block === 'number' && Number.isInteger(event.block) ? event.block : null;
    const proseItem = () => block === null
      ? [...items].reverse().find((item) => item.kind === 'prose')
      : items.find((item) => item.kind === 'prose' && item.block === block);
    const openProse = () => {
      const found = proseItem();
      if (found && found.kind === 'prose') return found;
      const fresh: LiveItem = { kind: 'prose', block: block ?? items.filter((item) => item.kind === 'prose').length, text: '', open: true };
      items.push(fresh);
      return items[items.length - 1] as Extract<LiveItem, { kind: 'prose' }>;
    };
    switch (event.type) {
      case 'prose_delta': {
        const item = openProse();
        item.text += text;
        break;
      }
      case 'title': {
        const title = typeof event.title === 'string' ? event.title.trim() : '';
        if (title) liveTitle = title;
        break;
      }
      case 'prose_replace': {
        const item = openProse();
        item.text = text;
        break;
      }
      case 'prose_end': {
        const item = proseItem();
        if (item && item.kind === 'prose') item.open = false;
        break;
      }
      case 'diagram_loading':
        items.push({ kind: 'loading', slot: Number(event.slot), id: String(event.id ?? ''), caption: String(event.caption ?? '') });
        break;
      case 'block_ready': {
        const block = event.block as AnswerBlock | undefined;
        if (!block) break;
        if (typeof event.slot === 'number') {
          const at = items.findIndex((item) => item.kind === 'loading' && item.slot === event.slot);
          if (at >= 0) items[at] = { kind: 'block', block };
          else items.push({ kind: 'block', block });
        } else {
          items.push({ kind: 'block', block });
        }
        break;
      }
      case 'slot_skipped': {
        const at = items.findIndex((item) => item.kind === 'loading' && item.slot === Number(event.slot));
        if (at >= 0) items.splice(at, 1);
        break;
      }
    }
  }

  function handleReply(r: Reply): boolean {
    if (r.body?.error === 'account_changed') {
      dismiss('account');
      return true;
    }
    return false;
  }

  function failure(r: Reply, retry: 'create' | 'turn'): void {
    if (handleReply(r)) return;
    const code = r.body?.error ?? '';
    const message = r.body?.message as string | undefined;
    if (r.status === 428 || code === 'no_key') {
      error = { text: message ?? '개인키가 없어 설명을 시작하지 않았습니다. 설정에서 Gemini 개인키를 넣어 주세요.', settings: true };
    } else if (code === 'stale_version') {
      error = { text: '자막이 바뀌었습니다. 지금 보이는 자막에서 다시 선택해 주세요.', stale: true };
    } else if (code === 'context_too_large') {
      error = { text: '이 대화가 너무 길어 설명을 이어 갈 수 없습니다. 자막에서 새로 설명을 시작해 주세요.', stale: true };
    } else if (!message) {
      error = { text: `설명하지 못했습니다 (${r.status || '연결 실패'}). 다시 시도해 주세요.`, retry };
    } else {
      error = { text: message, retry };
    }
  }

  function show(body: ConversationView): void {
    generation++;
    view = body;
    live = null;
    liveTitle = null;
    content = 'conversation';
    selection = null;
    keyboardCue = null;
    dragCue = null;
    pressed = false;
    busy = false;
    sending = false;
    error = null;
    followError = null;
    deleteError = null;
    quoteOpen = false;
    confirmingDelete = false;
    visualStates = body.visual_state && typeof body.visual_state === 'object' && !Array.isArray(body.visual_state)
      ? { ...(body.visual_state as Record<string, unknown>) }
      : {};
    visualNotice = '';
    ontab('explain');
  }

  async function loadList(): Promise<void> {
    const key = host.videoKey();
    if (!key) return;
    const mine = ++listToken;
    listBusy = true;
    listError = null;
    const r = await host.request('GET', `/videos/${encodeURIComponent(key)}/explanations`);
    if (mine !== listToken || retired) return;
    listBusy = false;
    if (r.status === 200) {
      list = Array.isArray(r.body?.conversations) ? r.body.conversations : [];
      return;
    }
    if (handleReply(r)) return;
    listError = { text: r.body?.message ?? '저장된 설명 기록을 불러오지 못했습니다.' };
  }

  async function read(id: string): Promise<void> {
    const mine = ++generation;
    busy = true;
    sending = false;
    error = null;
    deleteError = null;
    listError = null;
    const r = await host.request('GET', `/explanations/${id}`);
    if (mine !== generation || retired) return;
    busy = false;
    if (r.status === 200 && r.body?.conversation) {
      show(r.body);
      return;
    }
    if (handleReply(r)) return;
    listError = { text: r.body?.message ?? '저장된 설명을 읽지 못했습니다.' };
  }

  function retry(): void {
    if (!error) return;
    if (error.retry === 'create') create();
    else if (error.retry === 'turn') send(follow);
  }

  /** Deletes the conversation shown on its inline confirmation. The list is
   *  re-read so it never shows the deleted entry again. A failure keeps the
   *  conversation on screen with its message and a retry.
   *  `target` is the conversation a retry named: it only runs while that one is
   *  still on screen, so a stale retry can never delete another conversation. */
  async function remove(target?: string): Promise<void> {
    const id = view?.conversation.id;
    if (!id || (target && target !== id) || deleting || busy || sending) return;
    const mine = ++generation;
    deleting = true;
    confirmingDelete = false;
    deleteError = null;
    const r = await host.request('DELETE', `/explanations/${id}`);
    if (mine !== generation || retired) {
      deleting = false;
      return;
    }
    deleting = false;
    if (r.status === 200 || r.status === 404) {
      const wasOpen = open;
      clearReader();
      if (wasOpen) host.expanded(false, null);
      void loadList();
      return;
    }
    if (handleReply(r)) return;
    deleteError = { id, text: r.body?.message ?? '설명을 삭제하지 못했습니다. 다시 시도해 주세요.' };
  }

  function toggleQuote(id: string): void {
    openedQuotes = { ...openedQuotes, [id]: !openedQuotes[id] };
  }

  async function send(message = follow): Promise<void> {
    const text = message.trim();
    if (!view || !text || sending) return;
    const id = view.conversation.id;
    const mine = ++generation;
    sending = true;
    // A pending delete question does not survive a follow-up: the turn comes first.
    confirmingDelete = false;
    deleteError = null;
    error = null;
    followError = null;
    const r = await streamInto(mine, 'POST', `/explanations/${id}/turns`, { message: text, submission_id: submissionId() }, text);
    if (mine !== generation || retired) return;
    sending = false;
    if (r.status === 200 && r.body?.conversation) {
      view = r.body;
      live = null;
      follow = '';
      return;
    }
    live = null;
    if (handleReply(r)) return;
    // The stored turns stay on screen; only this question failed.
    followError = { text: r.body?.message ?? `질문을 보내지 못했습니다 (${r.status || '연결 실패'}).`, retry: r.status !== 409 && r.body?.error !== 'context_too_large' };
    if (r.body?.error === 'context_too_large') {
      followError = { text: '대화가 너무 길어 이어서 물을 수 없습니다. 자막에서 새로 설명을 시작해 주세요.', retry: false };
    }
    // A provider may charge an attempt that still fails; the stored conversation
    // is the record of it, so its attempts and cost are read again while the
    // earlier successful answers and this failure stay on screen.
    const refresh = await host.request('GET', `/explanations/${id}`);
    if (mine !== generation || retired) return;
    if (refresh.status === 200 && refresh.body?.conversation?.id === id) view = refresh.body;
  }

  /** A visual id is unique only inside its answer, so the stored map is keyed by
   *  the turn as well: two turns may both have `v1` and each keeps its state. */
  const visualKey = (turn: number, id: string) => `${turn}:${id}`;

  /** The stored entries one answer owns, under the ids its blocks use. */
  function statesFor(turn: number): Record<string, unknown> {
    const prefix = `${turn}:`;
    const states: Record<string, unknown> = Object.create(null);
    for (const [key, state] of Object.entries(visualStates)) {
      if (key.startsWith(prefix)) states[key.slice(prefix.length)] = state;
    }
    return states;
  }

  function onVisual(turn: number, id: string, state: unknown): void {
    if (!view) return;
    const next = { ...visualStates, [visualKey(turn, id)]: state };
    if (jsonBytes(next) > VISUAL_STATE_BYTES) return; // P26 keeps at most 16 KiB.
    visualStates = next;
    pendingVisual = { id: view.conversation.id, state: next };
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(flushVisual, 500);
  }

  function flushVisual(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = undefined;
    const pending = pendingVisual;
    pendingVisual = null;
    if (!pending || retired) return;
    const { id, state } = pending;
    const mine = generation;
    host.request('PUT', `/explanations/${id}/visual-state`, { state }).then((r) => {
      if (r.status !== 200 && mine === generation && !retired && view?.conversation.id === id) visualNotice = '그림 상태를 저장하지 못했습니다.';
    });
  }

  function chipKey(e: KeyboardEvent, index: number) {
    if (!['ArrowRight', 'ArrowLeft'].includes(e.key)) return;
    e.preventDefault();
    const next = index + (e.key === 'ArrowRight' ? 1 : -1);
    if (!tokens[next]) return;
    if (e.shiftKey) {
      if (phraseAnchor < 0) phraseAnchor = index;
      const first = Math.min(phraseAnchor, next);
      pickedTokenIndices = Array.from({ length: Math.abs(next - phraseAnchor) + 1 }, (_, i) => first + i);
    } else phraseAnchor = -1;
    const node = e.currentTarget as HTMLButtonElement;
    (node.parentElement?.children[next] as HTMLButtonElement)?.focus();
  }

  function toggleChip(index: number): void {
    if (pickedTokenIndices.includes(index)) {
      pickedTokenIndices = pickedTokenIndices.filter((i) => i !== index);
    } else {
      pickedTokenIndices = [...pickedTokenIndices, index].sort((a, b) => a - b);
    }
  }

  function explainPicked(): void {
    const range = pickedRange;
    if (keyboardCue && range) explain(keyboardCue, range.start, range.end);
  }

  function explainWhole(): void {
    if (!keyboardCue) return;
    const length = keyboardCue.text_ko.length;
    if (length > 0) explain(keyboardCue, 0, length);
  }

  /** Touch: a term explains itself at once, or joins the phrase being picked. */
  function tapTerm(index: number): void {
    const cue = keyboardCue;
    const token = tokens[index];
    if (!cue || !token || busy) return;
    if (!phraseMode) {
      explain(cue, token.start_utf16, token.end_utf16);
      return;
    }
    if (phraseAnchor < 0) {
      phraseAnchor = index;
      phraseStart = token.start_utf16;
      phraseEnd = token.end_utf16;
      return;
    }
    const low = Math.min(phraseAnchor, index);
    const high = Math.max(phraseAnchor, index);
    phraseStart = tokens[low].start_utf16;
    phraseEnd = tokens[high].end_utf16;
  }

  function togglePhrase(): void {
    phraseMode = !phraseMode;
    phraseAnchor = -1;
    phraseStart = 0;
    phraseEnd = 0;
  }

  function inPhrase(index: number): boolean {
    const token = tokens[index];
    return !!token && phraseEnd > phraseStart && token.start_utf16 >= phraseStart && token.end_utf16 <= phraseEnd;
  }

  function explainPhrase(): void {
    if (keyboardCue && phrase) explain(keyboardCue, phrase.start, phrase.end);
  }

  function escape(e: KeyboardEvent): void {
    // On 요약 the rail keeps the reader mounted but hidden: Escape there is not the reader's.
    if (!open || hidden || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close(false);
  }

  export function toggleSheet(): void {
    sheetExpanded = !sheetExpanded;
  }

  onDestroy(() => {
    media?.removeEventListener('change', onMedia);
    session?.retire();
    session = null;
    flushVisual();
    generation++;
  });
</script>

<svelte:window onkeydown={escape} />

{#snippet liveAnswer()}
  {#if live}
    <div class="vto-live" data-feature="explanation-stream" aria-live="polite">
      {#if live.question}<p class="vto-question">{live.question}</p>{/if}
      <ol class="vto-live-blocks">
        {#each live.items as item, index (index)}
          <li class="vto-live-block">
            {#if item.kind === 'prose'}
              <Answer blocks={[{ kind: 'prose', text: item.text }]} />
            {:else if item.kind === 'loading'}
              <p role="status" class="vto-muted vto-diagram-loading" data-feature="diagram-loading">
                그림을 준비하는 중입니다.{#if item.caption} {item.caption}{/if}
              </p>
            {:else}
              <Answer blocks={[item.block]} />
            {/if}
          </li>
        {/each}
      </ol>
    </div>
  {/if}
{/snippet}

{#snippet readerContent()}
  <header class="vto-reader-head">
    {#if !wide}
      <button
        type="button"
        class={dock === 'rail' ? 'vto-rail-toggle' : 'vto-sheet-handle'}
        aria-expanded={sheetExpanded}
        aria-label={sheetExpanded ? '설명 접기' : '설명 펼치기'}
        onclick={toggleSheet}
      >
        {#if dock === 'overlay'}
          <span class="vto-handle-bar" aria-hidden="true"></span>
        {/if}
        <svg class="vto-handle-chevron" class:rotated={!sheetExpanded} width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 10l4-4 4 4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
    {/if}

    <div class="min-w-0 flex-1">
      <div class="vto-head-line">
        <h2 class="vto-reader-title" data-feature="explanation-title">{heading}</h2>
        {#if screen === 'explain' && view}
          <button
            type="button"
            class="vto-quote-chip"
            data-feature="explanation-original"
            aria-expanded={quoteOpen}
            onclick={() => (quoteOpen = !quoteOpen)}
          >{cueTime ? `${cueTime} · ` : ''}원문</button>
        {/if}
      </div>
      {#if screen === 'history'}
        {#if list && (wide || sheetExpanded)}
          <p class="vto-count-meta">최근 설명 {list.length}개</p>
        {/if}
      {:else if view}
        {#if quoteOpen && (wide || sheetExpanded)}
          <p class="vto-selected" data-feature="explanation-selection">
            <span class="vto-quote">“{view.conversation.selected_text}”</span>
            {#if cueTime}<span class="vto-time">{cueTime}</span>{/if}
          </p>
        {/if}
      {:else if selectionQuote && (wide || sheetExpanded)}
        <p class="vto-selected" data-feature="explanation-selection">
          <span class="vto-quote">“{selectionQuote.text}”</span>
          <span class="vto-time">{selectionQuote.time}</span>
        </p>
      {/if}
    </div>

    {#if desktopRail}
      {#if screen === 'explain'}
        <div class="vto-head-actions">
          {#if confirmingDelete}
            <span class="vto-confirm-text">이 설명을 지울까요?</span>
            <button type="button" class="vto-head-btn danger" data-feature="explanation-delete-confirm" disabled={busy || sending || deleting} onclick={() => remove()}>{deleting ? '지우는 중' : '삭제'}</button>
            <button type="button" class="vto-head-btn" onclick={() => (confirmingDelete = false)}>취소</button>
          {:else}
            <button type="button" class="vto-head-btn" data-feature="explanation-zoom" aria-pressed={zoomed} onclick={() => (zoomed = !zoomed)}>{zoomed ? '축소' : '확대'}</button>
            {#if view}
              <button type="button" class="vto-head-btn" data-feature="explanation-new" disabled={busy || sending || deleting || !canStartNew} onclick={() => selectCurrent()}>+ 새 대화</button>
              <button type="button" class="vto-head-btn" data-feature="explanation-delete" disabled={busy || sending || deleting} onclick={() => (confirmingDelete = true)}>삭제</button>
            {/if}
          {/if}
        </div>
      {/if}
    {:else}
      <button bind:this={closeButton} type="button" class="vto-close" aria-label="설명 닫기" onclick={() => close(false)}>닫기</button>
    {/if}
  </header>

  {#if sheetExpanded || dock === 'rail'}
    <div class="vto-reader-body">
      {#if screen === 'history'}
        {#if !desktopRail}
          <div class="vto-row">
            <button type="button" class="vto-btn vto-btn-ghost" onclick={() => close(false)}>← 자막으로</button>
          </div>
        {/if}
        {#if listBusy && !list}
          <p role="status" class="vto-muted">저장된 설명을 불러오는 중입니다.</p>
        {:else if listError}
          <div role="alert" class="vto-error">
            <p>{listError.text}</p>
            <button type="button" class="vto-action" onclick={() => loadList()}>다시 시도</button>
          </div>
        {:else if list && list.length === 0}
          <p class="vto-muted">이 영상에서 설명한 자막이 아직 없습니다. 자막을 끌어 선택하면 설명을 볼 수 있습니다.</p>
        {:else if list}
          <ul class="vto-history" aria-label="설명 기록">
            {#each list as item (item.id)}
              <li class="vto-history-row">
                <button type="button" class="vto-history-item" data-feature="explanation-history-entry" onclick={() => read(item.id)}>
                  <span class="vto-history-text">{item.topic_title || item.selected_text}</span>
                  <span class="vto-history-meta">질문 {item.turns}개 · {won(item.cost_krw)}</span>
                </button>
                <button
                  type="button"
                  class="vto-quote-chip"
                  data-feature="explanation-history-original"
                  aria-expanded={!!openedQuotes[item.id]}
                  onclick={() => toggleQuote(item.id)}
                >{timestamp(host.cueStart(item.cue_seq))} · 원문</button>
                {#if openedQuotes[item.id]}
                  <p class="vto-history-quote" data-feature="explanation-history-quote">“{item.selected_text}”</p>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      {:else if content === 'select' && !selection}
        {#if tokenNotice}
          <p role="status" class="vto-muted">{tokenNotice}</p>
        {/if}
        {#if terms}
          <!-- Touch: the frozen cue enlarged, each term a 44 px target. A tap
               explains that term at once; phrase mode picks a range first. -->
          <p class="vto-muted">
            {phraseMode
              ? '설명할 구간의 처음 낱말과 끝 낱말을 차례로 누르세요.'
              : '설명할 낱말을 누르면 바로 설명합니다.'}
          </p>
          <div class="vto-terms" data-feature="explanation-terms" role="group" aria-label="자막 낱말">
            {#each tokens as token, index (index)}
              <button
                type="button"
                class="vto-term"
                class:on={inPhrase(index)}
                aria-pressed={inPhrase(index)}
                data-feature="explanation-term"
                onclick={() => tapTerm(index)}
              >{token.text}</button>
            {/each}
          </div>
          {#if phraseMode && phrase}
            <p class="vto-muted" data-feature="explanation-phrase">선택한 구간: “{phrase.text}”</p>
          {/if}
          <div class="vto-actions">
            {#if phraseMode}
              <button
                type="button"
                class="vto-btn vto-btn-primary"
                data-feature="explanation-explain-phrase"
                disabled={!phrase || busy}
                onclick={explainPhrase}
              >선택한 부분 설명</button>
              <button type="button" class="vto-btn vto-btn-ghost" aria-pressed="true" onclick={togglePhrase}>구간 선택 취소</button>
            {:else}
              <button type="button" class="vto-btn vto-btn-ghost" data-feature="explanation-phrase-mode" aria-pressed="false" onclick={togglePhrase}>구간 선택</button>
              <button type="button" class="vto-btn vto-btn-ghost" onclick={explainWhole}>자막 전체 설명</button>
            {/if}
          </div>
        {:else}
          <p class="vto-select-guide">
            {wide
              ? '설명할 낱말을 눌러 고른 뒤 아래 버튼을 누르세요. Shift+방향키로도 선택할 수 있습니다.'
              : '설명할 낱말을 탭해 선택하세요.'}
          </p>
          <div id="vto-keyboard-cue" data-feature="explanation-keyboard-selection" class="vto-cue-selector" role="group" aria-label="자막 낱말 선택">
            {#each tokens as token, index (index)}
              <button
                type="button"
                class="vto-cue-token"
                aria-pressed={pickedTokenIndices.includes(index)}
                onkeydown={(e) => chipKey(e, index)}
                onclick={() => toggleChip(index)}
              >{token.text}</button>
            {/each}
          </div>
          <p class="vto-selection-preview">
            {activeSelectPreview ? `선택한 표현: “${activeSelectPreview}”` : '낱말을 선택하거나 자막 전체 설명을 누르세요.'}
          </p>
          <div class="vto-select-actions">
            <button type="button" class="vto-btn vto-btn-primary" data-feature="explanation-explain-selection" disabled={!pickedRange} onclick={explainPicked}>선택한 부분 설명</button>
            <button type="button" class="vto-btn vto-btn-ghost" onclick={explainWhole}>자막 전체 설명</button>
          </div>
        {/if}
      {:else if busy}
        {#if live && live.items.length}
          {@render liveAnswer()}
        {:else}
          <p role="status" class="vto-muted" aria-busy="true">설명을 준비하는 중입니다.</p>
          {#if selection}
            <p class="vto-muted">선택한 표현: “{selection.cue.text_ko.slice(selection.start, selection.end)}”</p>
          {/if}
        {/if}
      {:else if error}
        <div role="alert" class="vto-error">
          <p>{error.text}</p>
          <div class="vto-actions">
            {#if error.retry}<button type="button" class="vto-action" onclick={retry}>다시 시도</button>{/if}
            {#if error.settings}<button type="button" class="vto-action" data-feature="explanation-settings" onclick={() => host.openSettings()}>설정으로 가기</button>{/if}
            {#if error.stale}<button type="button" class="vto-action" onclick={() => close(false)}>닫고 다시 선택</button>{/if}
          </div>
        </div>
      {:else if view}
        {#if deleteError && deleteError.id === view.conversation.id}
          <div role="alert" class="vto-error" data-feature="explanation-delete-error">
            <p>{deleteError.text}</p>
            <button type="button" class="vto-action" disabled={busy || sending || deleting} onclick={() => remove(deleteError?.id)}>다시 시도</button>
            <button type="button" class="vto-action" onclick={() => (deleteError = null)}>닫기</button>
          </div>
        {/if}
        <ol class="vto-turns">
          {#each view.turns as turn (turn.seq)}
            <li class="vto-turn">
              {#if turn.question}
                <p class="vto-question" data-feature="explanation-question">{turn.question}</p>
              {/if}
              {#if turn.blocks?.version === 1}
                <Answer
                  blocks={turn.blocks.blocks}
                  visualStates={statesFor(turn.seq)}
                  onvisualstate={(id, state) => onVisual(turn.seq, id, state)}
                />
              {:else}
                <p class="vto-muted">저장된 답변의 형식을 읽지 못했습니다.</p>
              {/if}
            </li>
          {/each}
        </ol>
        {#if live}
          {@render liveAnswer()}
        {/if}
        {#if failedAttempts(view).length}
          <ul class="vto-failed" aria-label="실패한 시도">
            {#each failedAttempts(view) as attempt (attempt.id)}
              <li>{attempt.message ?? '설명하지 못했습니다.'}{#if attempt.cost_krw != null} · {won(attempt.cost_krw)}{/if}</li>
            {/each}
          </ul>
        {/if}
        <p class="vto-cost" data-feature="explanation-cost">{conversationCostText}</p>
        {#if visualNotice}<p role="status" class="vto-muted">{visualNotice}</p>{/if}
      {/if}
    </div>
  {/if}

  {#if (dock === 'rail' || sheetExpanded) && (!desktopRail || showingConversation)}
    <div class="vto-reader-dock">
      {#if showingConversation}
        <form
          class="vto-follow"
          onsubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <label class="sr-only" for="vto-follow-up">이어서 묻기</label>
          <textarea
            id="vto-follow-up"
            data-feature="explanation-follow-up"
            class="vto-follow-input"
            rows="1"
            maxlength="16384"
            placeholder="이어서 묻기"
            bind:value={follow}
            disabled={sending}
            onfocus={(e) => (e.currentTarget as HTMLElement).scrollIntoView({ block: 'nearest' })}
          ></textarea>
          <button type="submit" class="vto-btn vto-btn-primary" data-feature="explanation-send" disabled={sending || !follow.trim()}>
            {sending ? '보내는 중' : '보내기'}
          </button>
        </form>
        {#if sending}<p role="status" class="vto-muted">답변을 기다리는 중입니다.</p>{/if}
        {#if followError}
          <div role="alert" class="vto-error">
            <p>{followError.text}</p>
            {#if followError.retry && !sending}
              <button type="button" class="vto-action" onclick={() => send(follow)}>다시 시도</button>
            {/if}
          </div>
        {/if}
      {/if}
      {#if !desktopRail}
        <footer class="vto-reader-foot">
          <button type="button" class="vto-btn vto-btn-primary w-full" data-feature="explanation-return" onclick={() => close(true)}>영상으로 돌아가기</button>
        </footer>
      {/if}
    </div>
  {/if}
{/snippet}

{#if open && !hidden}
  {#if dock === 'rail'}
    <div
      class="vto-rail-shell"
      class:collapsed={!sheetExpanded}
      class:zoomed
      role="dialog"
      aria-label={mode === 'history' ? '설명 기록' : '자막 설명'}
      data-feature="explanation-reader"
    >
      {@render readerContent()}
    </div>
  {:else}
    <div
      class="vto-explainer"
      class:vto-sheet={!wide}
      role="dialog"
      aria-label="자막 설명"
      data-feature="explanation-reader"
    >
      <section bind:this={panel} class="vto-reader" class:sheet={!wide} class:collapsed={!sheetExpanded && (!wide)}>
        {@render readerContent()}
      </section>
    </div>
  {/if}
{/if}

<style>
  .vto-live {
    display: grid;
    gap: 10px;
    margin-top: 10px;
  }
  .vto-live-blocks {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 12px;
  }
  .vto-live-block {
    min-width: 0;
  }
  .vto-diagram-loading {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border: 1px dashed var(--border-strong, #39414c);
    border-radius: 10px;
  }
  .vto-diagram-loading::before {
    content: '';
    width: 14px;
    height: 14px;
    border: 2px solid var(--border-strong, #39414c);
    border-top-color: #9ec0ff;
    border-radius: 50%;
    animation: vto-spin 0.9s linear infinite;
  }
  @keyframes vto-spin {
    to { transform: rotate(360deg); }
  }
  @media (prefers-reduced-motion: reduce) {
    .vto-diagram-loading::before { animation: none; }
  }
  /* Docked inside Study Rail on Watch (`/`). */
  .vto-rail-shell {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  /* 확대: the reading column keeps a page-like width on the full-width rail. */
  .vto-rail-shell.zoomed .vto-reader-head,
  .vto-rail-shell.zoomed .vto-reader-body,
  .vto-rail-shell.zoomed .vto-reader-dock {
    width: min(100%, 920px);
    margin-inline: auto;
  }

  /* Overlay / Companion host. */
  .vto-explainer {
    position: absolute;
    inset: 0;
    z-index: 40;
    pointer-events: none;
    font-family: 'Pretendard Variable', 'Pretendard', 'Noto Sans KR', 'Apple SD Gothic Neo', 'Malgun Gothic', system-ui, sans-serif;
  }
  .vto-explainer.vto-sheet {
    position: fixed;
  }
  .vto-reader {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    display: flex;
    flex-direction: column;
    width: min(30rem, 48%);
    min-width: 18rem;
    border-left: 1px solid var(--border, rgba(242, 244, 247, 0.13));
    background: var(--surface-1, #161b22);
    color: var(--ink, #f2f4f7);
    pointer-events: auto;
    overflow: hidden;
  }
  .vto-reader.sheet {
    top: auto;
    left: 0;
    right: 0;
    bottom: 0;
    width: 100%;
    min-width: 0;
    max-height: 82dvh;
    border-left: 0;
    border-top: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    border-top-left-radius: 18px;
    border-top-right-radius: 18px;
    box-shadow: 0 -14px 36px rgba(0, 0, 0, 0.65);
  }
  .vto-reader.sheet.collapsed {
    max-height: 40dvh;
  }
  .vto-reader.sheet .vto-reader-head {
    flex-wrap: wrap;
    padding: 0 16px 12px;
  }
  .vto-sheet-handle {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 44px;
    border: 0;
    background: transparent;
    color: var(--ink-2, #c5cdd9);
    cursor: pointer;
    flex-shrink: 0;
  }
  .vto-reader.sheet .vto-sheet-handle {
    order: -1;
    width: 100%;
    height: 36px;
    min-height: 36px;
  }
  .vto-reader.sheet .vto-handle-chevron {
    display: none;
  }
  .vto-handle-bar {
    display: block;
    width: 44px;
    height: 4px;
    border-radius: 999px;
    background: rgba(242, 244, 247, 0.35);
  }
  .vto-rail-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    min-height: 44px;
    border-radius: 8px;
    border: 1px solid var(--primary-border, rgba(79, 140, 255, 0.50));
    background: var(--primary-soft, rgba(79, 140, 255, 0.16));
    color: var(--primary-text, #9ec0ff);
    cursor: pointer;
    flex-shrink: 0;
  }
  .vto-handle-chevron {
    transition: transform 0.18s ease;
  }
  .vto-handle-chevron.rotated {
    transform: rotate(180deg);
  }

  .vto-reader-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 18px 22px 14px;
    border-bottom: 1px solid var(--border, rgba(242, 244, 247, 0.13));
    background: var(--surface, #111418);
    flex-shrink: 0;
  }
  .vto-rail-shell.collapsed .vto-reader-body,
  .vto-rail-shell.collapsed .vto-reader-dock {
    display: none;
  }
  .vto-rail-shell.collapsed .vto-reader-head {
    padding: 8px 12px;
    border-bottom: 0;
    align-items: center;
  }
  .vto-reader-title {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
    line-height: 1.35;
    letter-spacing: 0.01em;
    overflow-wrap: anywhere;
  }
  .vto-head-line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .vto-quote-chip {
    flex: none;
    min-height: 30px;
    padding: 2px 10px;
    border: 1px solid var(--border, rgba(242, 244, 247, 0.13));
    border-radius: 999px;
    background: transparent;
    color: var(--ink-2, #c5cdd9);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }
  .vto-quote-chip:hover {
    background: var(--surface-2, #1d242e);
    border-color: var(--border-strong, rgba(242, 244, 247, 0.24));
  }
  .vto-quote-chip[aria-expanded="true"] {
    background: var(--primary-soft, rgba(79, 140, 255, 0.16));
    border-color: var(--primary-border, rgba(79, 140, 255, 0.50));
    color: var(--primary-text, #9ec0ff);
  }
  .vto-head-actions {
    flex: none;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }
  .vto-head-btn {
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    border-radius: 10px;
    background: transparent;
    color: var(--ink, #f2f4f7);
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }
  .vto-head-btn:hover {
    background: var(--surface-2, #1d242e);
  }
  .vto-head-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .vto-head-btn.danger {
    border-color: var(--accent-border, rgba(255, 210, 74, 0.48));
    color: var(--accent, #ffd24a);
  }
  .vto-confirm-text {
    font-size: 13px;
    color: var(--ink-2, #c5cdd9);
  }
  .vto-count-meta {
    margin-top: 2px;
    font-size: 13px;
    color: var(--ink-3, #9aa5b5);
  }
  .vto-selected {
    margin-top: 6px;
    font-size: 14px;
    line-height: 1.5;
    color: var(--ink-2, #c5cdd9);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    overflow-wrap: anywhere;
  }
  .vto-quote {
    color: var(--ink, #f2f4f7);
    font-weight: 700;
  }
  .vto-time {
    padding: 2px 9px;
    border-radius: 6px;
    background: var(--primary-soft, rgba(79, 140, 255, 0.16));
    color: var(--primary-text, #9ec0ff);
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
  }
  .vto-close {
    flex: none;
    min-height: 40px;
    min-width: 44px;
    padding: 0 14px;
    border: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    border-radius: 10px;
    background: transparent;
    color: var(--ink, #f2f4f7);
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }
  .vto-close:hover {
    background: var(--surface-2, #1d242e);
  }

  .vto-reader-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 20px 22px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .vto-reader-dock {
    flex-shrink: 0;
    border-top: 1px solid var(--border, rgba(242, 244, 247, 0.13));
    background: var(--surface, #111418);
    padding: 14px 22px 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .vto-reader.sheet .vto-reader-dock {
    padding-bottom: calc(16px + env(safe-area-inset-bottom));
  }
  .vto-reader-foot {
    display: flex;
    justify-content: flex-end;
  }
  .vto-row {
    display: flex;
    justify-content: flex-start;
  }
  .vto-select-guide,
  .vto-muted {
    margin: 0;
    font-size: 15px;
    line-height: 1.7;
    letter-spacing: 0.02em;
    color: var(--ink-2, #c5cdd9);
  }
  .vto-error {
    padding: 12px 14px;
    border: 1px solid var(--accent-border, rgba(255, 210, 74, 0.48));
    border-radius: 10px;
    background: var(--accent-soft, rgba(255, 210, 74, 0.12));
    font-size: 14px;
    line-height: 1.55;
    color: var(--accent, #ffd24a);
  }
  .vto-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 8px;
  }
  .vto-action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 8px 16px;
    border-radius: 10px;
    border: 1px solid var(--accent-border, rgba(255, 210, 74, 0.48));
    background: transparent;
    color: var(--accent, #ffd24a);
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  .vto-cue-selector {
    background: var(--surface, #111418);
    border: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    border-radius: 14px;
    padding: 14px;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .vto-cue-token {
    min-height: 44px;
    padding: 8px 16px;
    border-radius: 10px;
    border: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    background: var(--surface-2, #1d242e);
    color: var(--ink, #f2f4f7);
    font: inherit;
    font-size: 17px;
    font-weight: 600;
    cursor: pointer;
  }
  .vto-cue-token:hover {
    border-color: var(--primary-border, rgba(79, 140, 255, 0.50));
    background: var(--surface-3, #252e3b);
  }
  .vto-cue-token[aria-pressed="true"] {
    background: var(--primary-soft, rgba(79, 140, 255, 0.16));
    border-color: var(--primary, #4f8cff);
    color: var(--ink, #f2f4f7);
    box-shadow: inset 0 0 0 1px var(--primary, #4f8cff);
  }
  .vto-selection-preview {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    color: var(--primary-text, #9ec0ff);
  }
  .vto-select-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }

  .vto-terms {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .vto-term {
    min-height: 44px;
    padding: 8px 14px;
    border: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    border-radius: 10px;
    background: var(--surface-2, #1d242e);
    color: var(--ink, #f2f4f7);
    font: inherit;
    font-size: 17px;
    font-weight: 600;
    cursor: pointer;
  }
  .vto-term.on {
    border-color: var(--primary, #4f8cff);
    background: var(--primary-soft, rgba(79, 140, 255, 0.16));
  }

  .vto-turns {
    display: flex;
    flex-direction: column;
    gap: 18px;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .vto-question {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 700;
    line-height: 1.5;
    color: var(--primary-text, #9ec0ff);
    overflow-wrap: anywhere;
  }
  .vto-failed {
    margin: 0;
    padding-left: 16px;
    font-size: 14px;
    color: var(--accent, #ffd24a);
  }
  .vto-cost {
    margin: 0;
    font-size: 13px;
    color: var(--ink-3, #9aa5b5);
  }
  .vto-follow {
    display: flex;
    align-items: flex-end;
    gap: 8px;
  }
  .vto-follow-input {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    max-height: 120px;
    padding: 10px 14px;
    border: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    border-radius: 10px;
    background: var(--surface-1, #161b22);
    color: var(--ink, #f2f4f7);
    font: inherit;
    font-size: 15px;
    line-height: 1.45;
    resize: none;
  }
  .vto-follow-input::placeholder {
    color: var(--ink-3, #9aa5b5);
  }

  .vto-history {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .vto-history-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .vto-history-row .vto-history-item {
    flex: 1 1 220px;
    width: auto;
  }
  .vto-history-quote {
    flex-basis: 100%;
    margin: 0;
    font-size: 14px;
    line-height: 1.5;
    color: var(--ink-2, #c5cdd9);
    overflow-wrap: anywhere;
  }
  .vto-history-item {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
    min-height: 44px;
    padding: 14px 16px;
    border: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    border-radius: 14px;
    background: var(--surface-2, #1d242e);
    color: var(--ink, #f2f4f7);
    font: inherit;
    text-align: start;
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s;
  }
  .vto-history-item:hover {
    border-color: var(--primary-border, rgba(79, 140, 255, 0.50));
    background: var(--surface-3, #252e3b);
  }
  .vto-history-text {
    font-size: 16px;
    font-weight: 700;
    overflow-wrap: anywhere;
  }
  .vto-history-meta {
    font-size: 13px;
    color: var(--ink-3, #9aa5b5);
  }

  @media (max-width: 767px) {
    .vto-reader-head {
      padding: 12px 16px;
      align-items: center;
    }
    .vto-reader-body {
      padding: 14px 16px;
      gap: 14px;
      overflow: visible;
    }
    .vto-reader.sheet .vto-reader-body {
      overflow-y: auto;
    }
    .vto-reader-dock {
      padding: 12px 16px 14px;
    }
    .vto-select-actions {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .vto-select-actions :global(.vto-btn) {
      width: 100%;
      padding: 0 8px;
      font-size: 14px;
    }
    .vto-follow-input {
      font-size: 16px;
    }
  }
</style>
