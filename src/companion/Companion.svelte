<!-- Trusted Windows selection band. Only Watch owns a reader or submits a request. -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { SUBTITLE_TEXT } from '../overlay/geometry';
  import { request } from '../ui/api';
  import SelectionBand from '../ui/explainer/SelectionBand.svelte';
  import type { Cue } from '../ui/explainer/types';

  type Report = {
    active: boolean; player: string; navigation: number; clock: number; ownership: object;
    band_document: number; reader_open: boolean; ad: boolean; playing: boolean;
    video_key: string; subtitle_version_digest: string; cue_seq: number;
    cue_start_ms: number; cue_end_ms: number; cue_text: string; font_px?: number;
    reading?: number; page?: string; was_playing?: boolean;
  };
  const page = crypto.randomUUID();
  let seq = 0;
  let reading = 0;
  let report = $state.raw<Report | null>(null);
  let held = $state.raw<Report | null>(null);
  let wasPlaying = false;
  const shown = $derived(held ?? report);
  const cue = $derived(shown?.cue_text && shown.cue_seq != null ? {
    seq: shown.cue_seq, start_ms: shown.cue_start_ms, end_ms: shown.cue_end_ms, text_ko: shown.cue_text
  } : null);
  let pending = Promise.resolve();
  function send(r: Report, action: string, extra: object = {}) {
    const body = { action, page, reading, player: r.player, navigation: r.navigation,
      ownership: r.ownership, band_document: r.band_document, video_key: r.video_key,
      subtitle_version_digest: r.subtitle_version_digest, cue_seq: r.cue_seq, ...extra };
    pending = pending.then(async () => {
      const result = await request('POST', '/companion/action', body);
      if (result.status !== 200 && held === r) held = null;
    });
  }
  function press() {
    if (held || !report || report.reader_open || report.ad || !cue) return false;
    held = report;
    reading = Math.max(reading, report.clock ?? 0) + 1;
    wasPlaying = report.playing;
    send(held, 'pause');
    send(held, 'mode', { panel: false, pressed: true, seq: ++seq });
    return true;
  }
  function abort() {
    if (!held) return;
    if (wasPlaying) send(held, 'play');
    send(held, 'mode', { panel: false, pressed: false, seq: ++seq });
    held = null;
  }
  function select(_: Cue, start: number, end: number) {
    if (!held) return;
    send(held, 'select', { start_utf16: start, end_utf16: end, was_playing: wasPlaying });
    held = null;
  }
  onMount(() => {
    (window as any).vtoReport = (next: Report) => {
      if (held && next.active && next.player !== held.player) return;
      if (!next.active || next.ad || next.reader_open || held && JSON.stringify(next.ownership) !== JSON.stringify(held.ownership)) held = null;
      if (held && next.page === page && next.reading === reading && typeof next.was_playing === 'boolean') wasPlaying = next.was_playing;
      report = next.active ? next : null;
    };
    void request('POST', '/companion/action', { action: 'ready' });
    return () => { delete (window as any).vtoReport; };
  });
</script>

<div class="vto-companion">
  {#if cue}
    <SelectionBand {cue} interactive={!report?.reader_open} textClass="vto-cue"
      textStyle={`font-size:${shown?.font_px ?? 16}px;${SUBTITLE_TEXT}`}
      feature="companion-subtitle" onfreeze={press} onselect={select} onempty={abort} oncancel={abort} />
  {/if}
</div>

<style>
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
