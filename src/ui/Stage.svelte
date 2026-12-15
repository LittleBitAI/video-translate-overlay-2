<script lang="ts" module>
  let sequence = 0;
  function stageSequence() {
    sequence = Math.max(sequence + 1, Math.floor((performance.timeOrigin + performance.now()) * 1000));
    return sequence;
  }
  const MEDIA = /\.(mp4|m4v|m4a|mov|webm|mkv|mp3|aac|wav|ogg|oga|opus|m3u8)$/i;

  /** How the first screen shows a page: a media file in its own player, a YouTube video in its embed, or neither. */
  export function stageKind(url: string): { kind: 'video' } | { kind: 'youtube'; id: string } | { kind: 'page' } {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return { kind: 'page' };
    }
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    const id =
      host === 'youtu.be'
        ? u.pathname.slice(1)
        : host === 'youtube.com'
          ? (u.searchParams.get('v') ?? /^\/(?:shorts|embed|live)\/([^/]+)/.exec(u.pathname)?.[1] ?? '')
          : '';
    if (/^[\w-]{11}$/.test(id)) return { kind: 'youtube', id };
    return MEDIA.test(u.pathname) ? { kind: 'video' } : { kind: 'page' };
  }
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { inApp } from './api';
  import Overlay, { type EmbedPlayer, type ExplainerRef, type Job, type OverlayState } from './Overlay.svelte';

  let {
    url, owner, job, docked = false, externalExplainer = null,
    onjob, onplaying, onoverlay, onmeta,
  }: {
    url: string;
    owner?: number;
    job?: Job | null;
    docked?: boolean;
    externalExplainer?: ExplainerRef | null;
    onjob?: (job: Job | null) => void;
    onplaying?: (playing: boolean) => void;
    onoverlay?: (state: OverlayState) => void;
    onmeta?: (meta: { title: string; durationMs: number }) => void;
  } = $props();

  // Watch keys this mount by the P9 account and URL. Geometry carries that
  // ticket for its entire lifetime. Only the newest measurement may be applied.
  function host(node: HTMLElement) {
    const accountGeneration = owner;
    const page = url;
    const invoke = (window as any).__TAURI_INTERNALS__.invoke;
    const pane = node.closest<HTMLElement>('.stage-pane');
    const header = document.querySelector<HTMLElement>('[data-app-header]');
    const menu = header?.querySelector('nav');
    let previous = '';
    let frame = 0;
    function publish(bounds: number[] | null) {
      const key = JSON.stringify(bounds);
      if (key === previous) return;
      previous = key;
      invoke('stage_bounds', { accountGeneration, page, bounds, sequence: stageSequence() })
        .catch((error: unknown) => console.error('stage_bounds', error));
    }
    function update() {
      const rect = node.getBoundingClientRect();
      // Native children sit above CSS stacking and overflow. Intersect with
      // the pane's scrollport and reserve the actual bars, including safe areas.
      const clip = pane && getComputedStyle(pane).overflowY !== 'visible'
        ? pane.getBoundingClientRect() : null;
      const menuTop = menu && getComputedStyle(menu).position === 'fixed'
        ? menu.getBoundingClientRect().top : innerHeight;
      const dpr = devicePixelRatio;
      const left = Math.ceil(Math.max(0, rect.left, clip?.left ?? 0) * dpr);
      const top = Math.ceil(Math.max(0, rect.top, clip?.top ?? 0, header?.getBoundingClientRect().bottom ?? 0) * dpr);
      const right = Math.floor(Math.min(innerWidth, rect.right, clip && pane ? clip.left + pane.clientWidth : innerWidth) * dpr);
      const bottom = Math.floor(Math.min(innerHeight, rect.bottom, menuTop, clip && pane ? clip.top + pane.clientHeight : innerHeight) * dpr);
      publish(right > left && bottom > top && !document.hidden ? [left, top, right, bottom] : null);
      frame = requestAnimationFrame(update);
    }
    function visibility() {
      cancelAnimationFrame(frame);
      update();
    }
    function resize() {
      previous = '';
      visibility();
    }
    window.addEventListener('vto-stage-resize', resize);
    document.addEventListener('visibilitychange', visibility);
    update();
    return { destroy() {
      cancelAnimationFrame(frame);
      window.removeEventListener('vto-stage-resize', resize);
      document.removeEventListener('visibilitychange', visibility);
      publish(null);
    }};
  }

  const shown = $derived(stageKind(url));
  let overlayRef = $state<{ seekNative(ms: number): void }>();
  let timeMs = $state(0);
  // A manual play followed by pause supersedes the reader's earlier pause.
  let playEpoch = $state(0);
  let durationMs = $state(0);
  let title = $state('');

  $effect(() => {
    onmeta?.({ title, durationMs });
  });

  // ---- a media file
  let video = $state<HTMLVideoElement>();
  let ticker: ReturnType<typeof setInterval> | undefined;
  /** timeupdate comes about 4 times a second; while playing the time is read every 100 ms. */
  function track() {
    if (!video) return;
    timeMs = video.currentTime * 1000;
    if (Number.isFinite(video.duration)) durationMs = video.duration * 1000;
    if (!video.paused && !ticker) ticker = setInterval(track, 100);
    if (video.paused && ticker) {
      clearInterval(ticker);
      ticker = undefined;
    }
  }

  // ---- a YouTube embed, read through its postMessage API (`listening` / `infoDelivery`)
  let frame = $state<HTMLIFrameElement>();
  let embed = $state(false);
  let embedReady = $state(false);
  const canSeek = $derived((!!video && durationMs > 0) || (!!frame && embedReady));
  let yt = { at: 0, ms: 0, playing: false };
  function listen() {
    frame?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), 'https://www.youtube-nocookie.com');
  }
  /** The embed's own player API: the reader pauses and resumes it, never speeds it up. */
  function command(func: string, args: unknown[] = []) {
    frame?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args }), 'https://www.youtube-nocookie.com');
  }
  const embedPlayer: EmbedPlayer = {
    pause: () => command('pauseVideo'),
    play: () => command('playVideo'),
    playing: () => yt.playing,
    alive: () => !!frame?.isConnected,
  };
  function fromYoutube(e: MessageEvent) {
    if (!frame || e.source !== frame.contentWindow) return;
    if (e.origin !== 'https://www.youtube-nocookie.com' || typeof e.data !== 'string') return;
    let m: any;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    const info = m?.info;
    if (!info || (m.event !== 'infoDelivery' && m.event !== 'initialDelivery')) return;
    if (typeof info.duration === 'number' && info.duration > 0) durationMs = info.duration * 1000;
    if (typeof info.videoData?.title === 'string') title = info.videoData.title;
    if (typeof info.playerState === 'number') {
      if (info.playerState === 1 && !yt.playing) playEpoch++;
      yt.playing = info.playerState === 1;
    }
    if (Number.isFinite(info.currentTime)) {
      timeMs = info.currentTime * 1000;
      yt = { ...yt, at: performance.now(), ms: timeMs };
      embedReady = true;
    }
  }
  addEventListener('message', fromYoutube);
  const ytTicker = setInterval(() => {
    if (embedReady) timeMs = yt.playing ? yt.ms + (performance.now() - yt.at) : yt.ms;
  }, 100);

  /** Seek playback when a cue card in the lecture script dock is clicked. */
  export function seek(ms: number) {
    if (inApp()) return overlayRef?.seekNative(ms);
    if (!canSeek) return;
    if (video) {
      video.currentTime = ms / 1000;
      timeMs = ms;
    } else if (shown.kind === 'youtube' && embed) {
      command('seekTo', [ms / 1000, true]);
      yt = { ...yt, at: performance.now(), ms };
      timeMs = ms;
    }
  }

  /** 영상감지 before the player knows its length: load it and wait for the length (up to 15 s). */
  async function prepare(): Promise<number> {
    if (shown.kind === 'page') return 0;
    if (shown.kind === 'youtube') embed = true;
    for (let waited = 0; durationMs <= 0 && waited < 15_000; waited += 250) await new Promise((r) => setTimeout(r, 250));
    return durationMs;
  }

  onDestroy(() => {
    removeEventListener('message', fromYoutube);
    clearInterval(ytTicker);
    if (ticker) clearInterval(ticker);
  });
</script>

<!-- The overlay lies over the frame; on a phone a multi-line status panel goes under it. -->
<div class="video-stage relative mx-auto w-full flex-none">
  <div class="relative aspect-video w-full overflow-hidden rounded-[14px] border border-[var(--border)] bg-[radial-gradient(circle_at_50%_42%,#181f29_0%,#090b0f_75%)] shadow-[0_18px_42px_rgba(0,0,0,0.45)] max-md:rounded-none max-md:border-x-0 max-md:shadow-none">
    {#if inApp()}
      <div use:host class="absolute inset-0"></div>
    {:else if shown.kind === 'video'}
      <!-- svelte-ignore a11y_media_has_caption: the Korean subtitles are drawn over it by the overlay -->
      <video
        bind:this={video}
        src={url}
        controls
        playsinline
        preload="metadata"
        class="absolute inset-0 h-full w-full"
        ontimeupdate={track}
        onplay={() => { playEpoch++; track(); }}
        onpause={track}
        onseeked={track}
        onloadedmetadata={track}
        ondurationchange={track}
      ></video>
    {:else if shown.kind === 'youtube'}
      {#if embed}
        <iframe
          bind:this={frame}
          title="유튜브 영상"
          src="https://www.youtube-nocookie.com/embed/{shown.id}?enablejsapi=1&autoplay=1&playsinline=1&origin={encodeURIComponent(location.origin)}"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          class="absolute inset-0 h-full w-full border-0"
          onload={listen}
        ></iframe>
      {:else}
        <button type="button" class="absolute inset-0 flex items-center justify-center text-ink" onclick={() => (embed = true)}>
          <span class="inline-flex min-h-[52px] items-center justify-center gap-2.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface)]/90 px-6 text-[17px] font-semibold shadow-[0_8px_24px_rgba(0,0,0,0.45)] transition hover:border-[var(--primary-border)] hover:bg-[var(--surface-2)] max-md:min-h-11 max-md:px-[18px] max-md:text-[15px]">▶ 유튜브 영상 재생</span>
        </button>
      {/if}
    {:else}
      <div class="absolute inset-0 flex items-center justify-center p-6 text-center text-base text-[var(--ink-2)]">
        <p>이 화면에서는 유튜브 영상과 영상 파일 주소만 재생합니다. 다른 사이트의 영상은 앱에서 열어 주세요.</p>
      </div>
    {/if}
  </div>

  <Overlay
    bind:this={overlayRef}
    {owner}
    onclock={(time, duration, name) => { timeMs = time; durationMs = duration; title = name; }}
    pageUrl={url}
    {title}
    mediaUrl={shown.kind === 'video' ? url : null}
    {timeMs}
    {playEpoch}
    {canSeek}
    {durationMs}
    {video}
    preview={shown.kind === 'youtube' && !inApp() && !embed}
    embed={frame && embedReady ? embedPlayer : undefined}
    {prepare}
    remote={inApp()}
    initial={job}
    {docked}
    {externalExplainer}
    {onjob}
    {onplaying}
    {onoverlay}
  />
</div>
