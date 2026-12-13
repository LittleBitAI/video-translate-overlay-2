<!-- The app-owned companion page over the Windows site window.
     Two states, both app content:
      - band: the child webview is sized to the page's subtitle band and this page
        draws that one line, so a right-drag selects an exact UTF-16 range.
      - panel: the child webview covers the site window and the shared reader
        shows beside the (still visible) lecture.
     The page's overlay reports geometry and cue identity through P27; the app
     resolves the text and evaluates `window.vtoReport(payload)` here. The reader
     itself calls P23-P26; the site page never sees or spends anything. -->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { SUBTITLE_TEXT } from '../overlay/geometry';
  import { androidCompanion, request } from './transport';
  import Explainer from '../ui/explainer/Explainer.svelte';
  import SelectionBand from '../ui/explainer/SelectionBand.svelte';
  import type { ExplainerHost, PlayerSession, Cue } from '../ui/explainer/types';

  type Report = {
    active?: boolean;
    video_key?: string;
    title?: string;
    subtitle_version_digest?: string;
    cue_seq?: number;
    cue_start_ms?: number;
    cue_end_ms?: number;
    cue_text?: string;
    playing?: boolean;
    was_playing?: boolean | null;
    reading?: number | null;
    page?: string | null;
    ad?: boolean;
    navigation?: number;
    player?: string;
    video_rect?: { left: number; top: number; width: number; height: number } | null;
    subtitle_rect?: { left: number; top: number; width: number; height: number } | null;
    viewport?: { width: number; height: number } | null;
    dpr?: number | null;
    font_px?: number | null;
    action?: string | null;
  };

  let report = $state<Report | null>(null);
  let readerOpen = $state(false);
  // A new reader instance per account generation: a retired one never revives,
  // and the next account's first report must be able to start a session again.
  let readerKey = $state(0);
  let explainer = $state<{
    press(cue: Cue): boolean;
    explain(cue: Cue, start: number, end: number): void;
    abort(): void;
    back(): void;
    dismiss(reason?: 'account'): void;
    selectCurrent(): boolean;
    history(): boolean;
  } | null>(null);
  let cues = $state<Cue[]>([]);
  let loadedFor = '';
  let session: PlayerSession | null = null;
  /** The cue the gesture started on: a report arriving mid-drag must not move
   *  the text under the caret or change the offsets it selects. */
  let pressed = $state<Cue | null>(null);

  const cue = $derived.by<Cue | null>(() => {
    if (!report?.cue_text || report.cue_seq == null) return null;
    return { seq: report.cue_seq, start_ms: report.cue_start_ms ?? 0, end_ms: report.cue_end_ms ?? 0, text_ko: report.cue_text };
  });
  const bandCue = $derived(pressed ?? cue);
  /** Advertisement transitions, not the current flag: one seen during a
   *  reading session invalidates its pending resume for good. */
  let adEpoch = $state(0);
  let adBefore = false;
  $effect(() => {
    const now = !!report?.ad;
    if (now && !adBefore) adEpoch++;
    adBefore = now;
  });

  const bandStyle = $derived.by(() => {
    const size = report?.font_px ?? 16;
    return `font-size:${size}px;${SUBTITLE_TEXT}`;
  });

  function action(body: Record<string, unknown>): void {
    request('POST', '/companion/action', body).catch(() => {});
  }

  // This page instance and its mode sequence: the app's P28 workers run
  // independently, so an older press, release or panel update must be told
  // apart from a newer one instead of overwriting it.
  const companionPage = Math.random().toString(36).slice(2) + Date.now().toString(36);
  let modeSeq = 0;
  /** Reading sessions this companion page has started for its players. The
   *  press pause, the claim that opens its reader and its Return play all name
   *  the same one; a later press starts the next, so an earlier session's held
   *  Return cannot resume the player a later selection paused. */
  let readingSeq = 0;
  let activeReading = 0;

  /** Tell the app what the companion's own press or reader is showing. The
   *  app refuses a different player's report while this claim is active, but
   *  the claim travels on this page's channel and can lose the race to a
   *  report already in flight; show() ignores such a payload here too. */
  function announce(): void {
    modeSeq += 1;
    action({
      action: 'mode',
      page: companionPage,
      seq: modeSeq,
      panel: readerOpen,
      pressed: pressed !== null,
      player: report?.player ?? null,
      navigation: report?.navigation ?? 0,
      reading: activeReading,
    });
  }

  /** The app's own child webview: it follows the page, and the page follows it. */
  function begin(): PlayerSession | null {
    if (!report?.player) return null;
    const player = report.player;
    const navigation = report.navigation ?? 0;
    const epoch = adEpoch;
    const reading = ++readingSeq;
    activeReading = reading;
    let was = !!report.playing;
    let dead = false;
    const same = () => !!report && report.player === player && (report.navigation ?? 0) === navigation && adEpoch === epoch && !report.ad;
    const next: PlayerSession = {
      pause() {
        was = !!report?.playing;
        action({ action: 'pause', player, navigation, reading, page: companionPage });
      },
      alive() { return !dead && same(); },
      playing: () => !!report?.playing,
      wasPlaying() { return was; },
      resume() {
        if (!dead && was && same()) action({ action: 'play', player, navigation, reading, page: companionPage });
      },
      retire() { dead = true; },
      note(playing: boolean) { was = playing; },
      reading,
      page: companionPage,
    };
    session = next;
    return next;
  }

  const host: ExplainerHost = {
    request,
    videoKey: () => report?.video_key ?? null,
    digest: () => report?.subtitle_version_digest ?? null,
    currentCue: () => bandCue,
    cueStart: (seq) => cues.find((c) => c.seq === seq)?.start_ms ?? null,
    begin,
    expanded: (open) => {
      readerOpen = open;
      announce();
    },
    // The companion never shows settings itself: the app's screens window does,
    // and this reader stays loaded (window.vtoReport must keep answering P27).
    openSettings: () => { request('POST', '/settings/open').catch(() => {}); },
  };

  function loadCues(): void {
    const key = report?.video_key;
    const digest = report?.subtitle_version_digest;
    if (!key || !digest || loadedFor === `${key}:${digest}`) return;
    loadedFor = `${key}:${digest}`;
    request('GET', `/videos/${encodeURIComponent(key)}/subtitles`).then((r) => {
      if (r.status === 200 && Array.isArray(r.body?.cues)) {
        cues = [...(r.body.cues as Cue[])].sort((a, b) => a.start_ms - b.start_ms);
      }
    });
  }

  function show(next: Report | null): void {
    const previous = report;
    // The app refuses another player's report while the companion claims its
    // press or open reader, but that claim travels on this page's channel and
    // can lose the race to a report already in flight. The cue and the reading
    // session belong to the player the gesture started on, so such a payload is
    // ignored here too: it may not move the frozen cue, dismiss the reader or
    // invalidate its pending Return. A hide (active:false) is the app's own
    // verdict and still closes.
    if (next?.active !== false && previous && next && next.player && previous.player
        && next.player !== previous.player && (pressed || readerOpen)) {
      return;
    }
    // A navigation on the shown player ends the captured session; release the
    // press claim so the slot is not held for a player instance that is gone.
    if (previous && next && (previous.player !== next.player || (previous.navigation ?? 0) !== (next.navigation ?? 0)) && pressed) {
      pressed = null;
      announce();
    }
    report = next;
    if (!next?.active) {
      explainer?.dismiss();
      pressed = null;
      readerOpen = false;
      report = null;
      return;
    }
    if (readerOpen && session && (!session.alive() || (previous?.playing === false && next.playing))) session.retire();
    const action = next.action;
    // An opener that cannot show the reader (no cue to freeze, a retired
    // account) gives the companion back to the app instead of leaving an
    // invisible page over the player.
    if (action === 'open_select' && !(explainer?.selectCurrent() ?? false)) announce();
    else if (action === 'open_history' && !(explainer?.history() ?? false)) announce();
    if (next.video_key) loadCues();
  }

  function onAccount(): void {
    explainer?.dismiss('account');
    session?.retire();
    session = null;
    report = null;
    readerOpen = false;
    pressed = null;
    // The closed reader belongs to the account that just changed; the next
    // report must be able to open one for the account now in use.
    readerKey++;
  }

  /** The library entry behind the shown cue went away (the app evals this into
   *  every webview): the band, the reading session and its pending resume go
   *  with it, so a re-made video cannot reopen the old conversation. */
  function onVideoDeleted(event: Event): void {
    const key = (event as CustomEvent).detail;
    if (typeof key !== 'string' || report?.video_key !== key) return;
    explainer?.dismiss();
    session?.retire();
    session = null;
    report = null;
    readerOpen = false;
    pressed = null;
    readerKey++;
  }

  onMount(() => {
    // Android Back closes the reader before fullscreen or history navigation;
    // the reader closes without resuming, so playback stays paused.
    (window as any).vtoCompanionBack = () => explainer?.back();
    (window as any).vtoReport = (payload: Report) => {
      if (payload?.active === false) {
        show(null);
        return;
      }
      // The page confirms the companion's pause: remember whether it was
      // playing, but only for the session whose page and number the pause
      // carried. A report from an earlier session on the same player may
      // arrive after a later one started, and a reloaded companion restarts
      // its numbering while the site's reports survive, so the number alone
      // does not name the session; the page does.
      if (session && session.reading != null && session.page != null && payload.player === (report?.player ?? '')
          && payload.playing === false && typeof payload.was_playing === 'boolean'
          && payload.reading === session.reading && payload.page === session.page) {
        session.note?.(payload.was_playing);
      }
      show(payload);
    };
    window.addEventListener('vto-account-changed', onAccount);
    window.addEventListener('vto-video-deleted', onVideoDeleted);
    action({ action: 'ready' });
  });

  onDestroy(() => {
    delete (window as any).vtoReport;
    delete (window as any).vtoCompanionBack;
    window.removeEventListener('vto-account-changed', onAccount);
    window.removeEventListener('vto-video-deleted', onVideoDeleted);
    session?.retire();
    session = null;
  });

  function press(c: Cue): boolean {
    // The controller calls host.begin(), which records the session here too.
    const ok = explainer?.press(c) ?? false;
    if (ok) {
      pressed = c;
      // Claim the band for this gesture's player before the pointer can move:
      // a delayed report of the player the page replaced must not change the
      // frozen cue or take the slot while the person is selecting.
      announce();
    }
    return ok;
  }

  /** An empty or cancelled drag sends nothing and lets the live cue return. */
  function abortSelection(): void {
    explainer?.abort();
    pressed = null;
    announce();
  }

  function closed(): void {
    pressed = null;
    readerOpen = false;
    announce();
  }
</script>

<div class="vto-companion" class:panel={readerOpen}>
  {#if !androidCompanion && !readerOpen && bandCue}
    <SelectionBand
      cue={bandCue}
      interactive
      textClass="vto-cue"
      textStyle={bandStyle}
      feature="companion-subtitle"
      onfreeze={press}
      onselect={(c, start, end) => {
        explainer?.explain(c, start, end);
        pressed = null;
      }}
      onempty={abortSelection}
      oncancel={abortSelection}
    />
  {/if}
  {#key readerKey}
    <Explainer bind:this={explainer} {host} terms={androidCompanion} companion={true} onclosed={closed} />
  {/key}
</div>

<style>
  :global(:root) {
    --surface: #111418;
    --surface-1: #161b22;
    --surface-2: #1d242e;
    --surface-3: #252e3b;
    --ink: #f2f4f7;
    --ink-2: #c5cdd9;
    --ink-3: #9aa5b5;
    --border: rgba(242, 244, 247, 0.13);
    --border-strong: rgba(242, 244, 247, 0.24);
    --primary: #4f8cff;
    --primary-ink: #0c1016;
    --primary-soft: rgba(79, 140, 255, 0.16);
    --primary-border: rgba(79, 140, 255, 0.50);
    --primary-text: #9ec0ff;
    --accent: #ffd24a;
    --accent-soft: rgba(255, 210, 74, 0.12);
    --accent-border: rgba(255, 210, 74, 0.48);
    --r-lg: 14px;
    --r-md: 10px;
    --r-sm: 8px;
  }
  :global(html),
  :global(body) {
    margin: 0;
    min-height: 0;
    padding: 0;
    height: 100%;
    background: transparent !important;
    overflow: hidden;
    font-family: 'Pretendard Variable', 'Pretendard', 'Noto Sans KR', 'Apple SD Gothic Neo', 'Malgun Gothic', system-ui, sans-serif;
    letter-spacing: 0.02em;
    line-height: 1.65;
  }
  .vto-companion {
    position: relative;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: transparent;
  }
  .vto-companion.panel {
    background: transparent;
  }
  /* The desktop screen reserves a scrollbar gutter. In a non-scrolling
     WebView2 band it would take 15px from the width measured by the site. */
  :global(html:has(.vto-companion .vto-cue)) {
    scrollbar-gutter: auto;
  }
  .vto-companion :global(.vto-cue) {
    box-sizing: border-box;
    width: 100%;
    min-height: 100%;
    margin: 0;
    /* Allow for fractional CSS pixels lost when WebView2 sizes the child.
       The measured page band has 4px vertical and 10px horizontal padding. */
    padding: 3px 9px;
    border-radius: 4px;
    background: rgba(0, 0, 0, 0.78);
    color: #fff;
    user-select: none;
  }
</style>
