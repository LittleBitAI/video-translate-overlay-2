<script lang="ts" module>
  const studyPage = crypto.randomUUID();
  let studySequence = 0;
  type StudyReport = {
    job?: Job; active: boolean; ownership: { stage: string; account: number; document: number; session: number };
    video_key: string; subtitle_version_digest: string; player: string; navigation: number;
    playing: boolean; ad: boolean; cue_seq: number; cue_text: string; cue_start_ms: number; cue_end_ms: number;
    duration_ms: number; position_ms: number; title: string; clock: number;
    reading: number; was_playing: boolean; page: string; receiver?: string;
    action?: string; start_utf16: number; end_utf16: number;
  };
  /** The job's stage as the progress panel names it. */
  export const STAGE: Record<string, string> = {
    downloading: '내려받는 중',
    writing: 'write 중',
    translating: '번역 중',
  };
  /** The downloading stage while it fetches the speech model, once per device. */
  export const MODEL_STAGE = '음성 인식 모델 준비 중';

  export type Job = { stage: string; percent: number; cost_krw: number; failure_reason: string | null; video_key: string; preparing_model?: boolean };

  /** Why a job stopped (P7's `failure_reason`). */
  export const STOPPED: Record<string, string> = {
    download_failed: '오디오를 내려받거나 읽지 못했습니다.',
    no_speech: '영상에서 말소리를 찾지 못했습니다.',
    unsupported_cpu: '이 휴대폰의 CPU로는 기기 안에서 말을 글로 옮길 수 없습니다.',
    key_rejected: 'Gemini가 개인키를 받아 주지 않았습니다. 설정에서 개인키를 확인해 주세요.',
    cost_limit: '비용 한도(1시간에 1,000원 안팎)를 넘어 번역을 멈췄습니다.',
    translate_failed: '번역하지 못했습니다. 잠시 뒤에 영상감지를 다시 눌러 주세요.',
    quota_exceeded: 'Gemini 할당량을 초과해 번역을 멈췄습니다. 할당량을 확인한 뒤 다시 눌러 주세요.',
    translation_rejected: 'Gemini가 번역 요청을 받아 주지 않았습니다. 모델 사용 가능 여부와 요청을 확인해 주세요.',
  };

  /** The YouTube embed's own player, which the app screen cannot read as a <video>. */
  export type EmbedPlayer = {
    pause(): void;
    play(): void;
    playing(): boolean;
    alive(): boolean;
  };

  export type ExplainerRef = {
    press(cue: import('../overlay/index').Cue): boolean;
    explain(cue: import('../overlay/index').Cue, start: number, end: number): void;
    abort(): void;
    dismiss(reason?: 'account'): void;
    selectCurrent(): boolean;
    history(): boolean;
    closePanel(): void;
    toggleSheet(): void;
  };


  export type OverlayState = {
    host: import('./explainer/types').ExplainerHost;
    readerKey: number;
    scriptIndex: number;
    canSeek: boolean;
    cues: import('../overlay/index').Cue[];
    cue: import('../overlay/index').Cue | undefined;
    frozenCue: import('../overlay/index').Cue | null;
    ready: boolean;
    videoKey: string | undefined;
    active: boolean;
    readerOpen: boolean;
    detect: () => void;
  };
</script>

<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { cueIndexAtOrBefore, findCue, type Cue } from '../overlay/index';
  import { videoArea, SUBTITLE_SIZE, SUBTITLE_TEXT } from '../overlay/geometry';
  import { request, streamRequest, won } from './api';
  import Link from './Link.svelte';
  import { go } from './router.svelte';
  import Explainer from './explainer/Explainer.svelte';
  import SelectionBand from './explainer/SelectionBand.svelte';
  import type { ExplainerHost, PlayerSession } from './explainer/types';

  type Props = {
    /** The page the video is on: the job is made and looked up by it. */
    pageUrl: string;
    title?: string;
    mediaUrl?: string | null;
    /** Where the stage's player is and how long it plays, in ms (0: not known yet). */
    timeMs?: number;
    playEpoch?: number;
    canSeek?: boolean;
    durationMs?: number;
    video?: HTMLVideoElement;
    /** A YouTube embed's player, when the stage shows one instead of a <video>. */
    embed?: EmbedPlayer;
    /** The local browser can show the opening line before playback starts. */
    preview?: boolean;
    /** Loads the player when it is not yet, and gives its length (0 when it cannot). */
    prepare?: () => Promise<number>;
    /** In the app 영상감지 is on the site's own overlay; this one only follows the job. */
    remote?: boolean;
    owner?: number;
    onclock?: (time: number, duration: number, title: string) => void;
    /** The page's job as P9 gave it (`null`: none yet); left out, P7 is asked. */
    initial?: Job | null;
    /** When true, the host renders Explainer in its own study rail instead of over the frame. */
    docked?: boolean;
    externalExplainer?: ExplainerRef | null;
    /** Told the job this overlay shows each time it changes (`null`: none). */
    onjob?: (job: Job | null) => void;
    /** Told whether this overlay plays the video's subtitles: a ready job's, or a failed job's saved ones. */
    onplaying?: (playing: boolean) => void;
    onoverlay?: (state: OverlayState) => void;
  };
  let {
    pageUrl, title = '', mediaUrl = null, timeMs = 0, playEpoch = 0, canSeek = false, durationMs = 0, video, embed, preview = false, prepare,
    owner, onclock, remote = false, initial, docked = false, externalExplainer = null,
    onjob, onplaying, onoverlay,
  }: Props = $props();

  let overlay = $state<HTMLDivElement>();
  /** The video image's width: the top panel moves below the frame when it is too narrow for both. */
  let areaWidth = $state(0);
  $effect(() => {
    const node = overlay;
    const player = video;
    if (!node?.parentElement) return;
    const parent = node.parentElement;
    const place = () => {
      const box = parent.getBoundingClientRect();
      const area = player ? videoArea(player) : new DOMRect(box.left, box.top, box.width, box.width * 9 / 16);
      node.style.cssText = `left:${area.left - box.left}px;top:${area.top - box.top}px;width:${area.width}px;height:${area.height}px;--w:${area.width}px;--h:${area.height}px`;
      areaWidth = area.width;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(parent);
    if (player) observer.observe(player);
    player?.addEventListener('loadedmetadata', place);
    player?.addEventListener('resize', place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      player?.removeEventListener('loadedmetadata', place);
      player?.removeEventListener('resize', place);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  });

  const POLL_MS = 1_000;
  /** A player length this far from the lecture's is an ad's. */
  const AD_TOLERANCE_MS = 1_000;

  let job = $state<Job | null>(null);
  /** `checking`: the first P7 has not answered; `failed`: it answered with an error. */
  let look = $state<'checking' | 'done' | 'failed'>('checking');
  let starting = $state(false);
  let notice = $state<{ text: string; settings?: boolean } | null>(null);
  let cues = $state<Cue[]>([]);
  /** A ready job's subtitles (P8): asked for and not answered yet, or answered with an error. */
  let subs = $state<'none' | 'loading' | 'failed'>('none');
  let subsError = $state('');
  let mainMs = $state(0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  let accountRetired = $state(false);
  let generation = 0;
  let loadedJob = '';
  let videoKey = $state<string | undefined>(undefined);
  // A deletion can arrive before the first job response identifies this video.
  const deletedKeys = new Set<string>();
  let deletionToken = $state<string | null>(null);

  $effect(() => onjob?.(job));
  const active = $derived(!!job && job.stage in STAGE);
  const ready = $derived((job?.stage === 'ready' || job?.stage === 'failed') && cues.length > 0);
  $effect(() => onplaying?.(ready));
  const ad = $derived(remote ? !!nativeReport?.ad : mainMs > 0 && durationMs > 0 && Math.abs(durationMs - mainMs) > AD_TOLERANCE_MS);
  const canSelect = $derived(!remote && !!(video || embed || preview));
  const cue = $derived(!ready || ad ? undefined : remote
    ? cues.find(c => c.seq === nativeReport?.cue_seq && nativeReport.subtitle_version_digest === digest)
    : findCue(cues, timeMs));
  /** Counts advertisement transitions: once one happens, a reading session's
   *  pending resume is dead for good, even after the lecture comes back. */
  let adEpoch = $state(0);
  let adBefore = false;
  $effect(() => {
    if (ad && !adBefore) adEpoch++;
    adBefore = ad;
  });

  // ---- the shared explanation reader
  let digest = $state<string | null>(null);
  // Keep a drag stable until release. An open reader pins the band only during its captured pause.
  let pin = $state.raw<{ cue: Cue; session?: PlayerSession } | null>(null);
  const frozenCue = $derived(pin?.session && !pin.session.alive() ? null : pin?.cue ?? null);
  const scriptIndex = $derived(ready && !ad && (!remote || !!nativeReport)
    ? cueIndexAtOrBefore(cues, frozenCue?.start_ms ?? timeMs) : -1);
  /** The reader currently blocks a new subtitle drag: a gesture in flight, a
   *  paid answer streaming or the full-width reading view. A finished
   *  conversation left open on the desktop keeps the band usable. */
  let readerBlocking = $state(false);
  /** A fresh reader for the account now in use; a retired one never revives. */
  let readerKey = $state(0);
  let localExplainer = $state<ExplainerRef | null>(null);
  const activeExplainer = $derived(docked ? externalExplainer : localExplainer);

  /** The reading session's captured player: this <video>, or the YouTube embed. */
  function beginSession(): PlayerSession | null {
    if (remote) return nativeSession();
    // A static opening line cannot pause or resume a player started later.
    if (preview) return {
      pause() {}, resume() {}, retire() {},
      playing: () => false,
      wasPlaying: () => false,
      alive: () => preview,
    };
    // An advertisement before this point has already been counted into the epoch.
    const epoch = adEpoch;
    const playback = playEpoch;
    const same = () => adEpoch === epoch && !ad && playEpoch === playback;
    const el = video;
    if (el) {
      let was = false;
      let dead = false;
      return {
        pause() {
          was = !el.paused;
          try { el.pause(); } catch { /* already gone */ }
        },
        alive() { return !dead && el.isConnected && video === el && same(); },
        playing: () => !el.paused,
        wasPlaying() { return was; },
        resume() { if (!dead && was && el.isConnected && video === el && same()) el.play().catch(() => {}); },
        retire() { dead = true; },
      };
    }
    const e = embed;
    if (e?.alive()) {
      let was = false;
      let dead = false;
      return {
        pause() { was = e.playing(); e.pause(); },
        alive() { return !dead && e.alive() && same(); },
        playing: () => e.playing(),
        wasPlaying() { return was; },
        resume() { if (!dead && was && e.alive() && same()) e.play(); },
        retire() { dead = true; },
      };
    }
    return null;
  }

  let nativeReport = $state.raw<StudyReport | null>(null);
  let handoff: StudyReport | null = null;
  let clock = 0;
  let transferredReading = 0;
  let playbackGeneration = $state(0);
  let pendingStudy = Promise.resolve();
  let retryMode = false;
  let pendingReport: StudyReport | null = null;
  let pendingOpener: StudyReport | null = null;
  let retrySubtitlesAt = 0;
  let acknowledge: ((r: StudyReport) => void) | undefined;
  const sameOwner = (a: StudyReport, b: StudyReport) => JSON.stringify(a.ownership) === JSON.stringify(b.ownership);
  function sendStudy(r: StudyReport, action: string, extra: object = {}) {
    const payload = { action, page: studyPage, ownership: r.ownership, player: r.player,
      navigation: r.navigation, reading: clock, ...extra };
    pendingStudy = pendingStudy.then(async () => {
      if (gone || accountRetired || !nativeReport || !sameOwner(nativeReport, r)) return;
      const reply = await request('POST', '/companion/action', payload);
      if (gone || accountRetired || !nativeReport || !sameOwner(nativeReport, r)) return;
      if (action === 'mode' && (extra as {seq:number}).seq === studySequence) {
        retryMode = reply.status !== 200;
        if (retryMode && clock > payload.reading) announce();
      }
      if (reply.status !== 200 && action === 'pause' && clock === payload.reading) playbackGeneration++;
    });
  }
  function announce() {
    retryMode = false;
    if (nativeReport) sendStudy(nativeReport, 'mode', { seq: ++studySequence, panel: false, pressed: false, reader_open: readerBlocking });
  }
  export function seekNative(ms: number) {
    if (!nativeReport || ad) return;
    playbackGeneration++;
    sendStudy(nativeReport, 'seek', { position_ms: ms });
  }
  function nativeSession(): PlayerSession | null {
    const captured = nativeReport;
    if (!captured || ad) return null;
    const transferred = handoff;
    const reading = transferred?.reading ?? clock + 1;
    clock = reading;
    const epoch = playbackGeneration;
    let dead = false;
    let was = transferred?.was_playing ?? captured.playing;
    const alive = () => !dead && !gone && !accountRetired && epoch === playbackGeneration &&
      !!nativeReport && sameOwner(captured, nativeReport) && !ad && clock === reading;
    acknowledge = r => {
      if (alive() && r.reading === reading && r.page === (transferred?.page ?? studyPage) &&
          typeof r.was_playing === 'boolean') was = r.was_playing;
    };
    return {
      alive, playing: () => !!nativeReport?.playing, wasPlaying: () => was,
      pause() { if (!transferred) sendStudy(captured, 'pause', { reading }); },
      resume() { if (alive() && was) sendStudy(captured, 'play', { reading }); },
      retire() { dead = true; },
    };
  }
  onMount(() => {
    if (!remote) return;
    const account = owner;
    function accept(r: StudyReport) {
      if (r.action === 'select') {
        if (!ready || videoKey !== r.video_key || r.receiver !== studyPage || !nativeReport || !sameOwner(nativeReport, r) || r.reading < clock || r.reading <= transferredReading) return;
        const selected = { seq: r.cue_seq, start_ms: r.cue_start_ms, end_ms: r.cue_end_ms, text_ko: r.cue_text };
        transferredReading = r.reading;
        // A band release can win the turn while a History mode update
        // is still in flight. Its trusted selection owns the pause.
        if (readerBlocking) dismissReader();
        handoff = r;
        if (activeExplainer?.press(selected)) activeExplainer.explain(selected, r.start_utf16, r.end_utf16);
        handoff = null;
        return;
      }
      const changed = !nativeReport || !sameOwner(nativeReport, r);
      if (changed || r.playing && !nativeReport?.playing) playbackGeneration++;
      clock = Math.max(clock, r.clock);
      nativeReport = r;
      acknowledge?.(r);
      onclock?.(r.position_ms ?? r.cue_start_ms, r.duration_ms ?? mainMs, r.title);
      if (changed || retryMode) announce();
      if (r.action === 'open_select' && !readerBlocking && cue) activeExplainer?.selectCurrent();
    }

    // The native host has already resolved the player and the library job.
    // Coalesce heartbeats while loading this version, retaining a one-shot opener.
    async function receive(event: Event) {
      const r: StudyReport = (event as CustomEvent).detail;
      if (gone || accountRetired || !r?.ownership || r.ownership.stage !== pageUrl || r.ownership.account !== account) return;
      if (!r.active) {
        if (pendingReport && sameOwner(pendingReport, r)) {
          generation++;
          pendingReport = pendingOpener = null;
          subs = 'none';
        }
        if (nativeReport && sameOwner(nativeReport, r)) {
          playbackGeneration++;
          nativeReport = null;
          dismissReader();
        }
        return;
      }
      if (deletedKeys.has(r.video_key)) return;
      if (r.action === 'select' && r.receiver !== studyPage) return;
      if (pendingReport && sameOwner(pendingReport, r) &&
          (r.action === 'select' || pendingReport.subtitle_version_digest === r.subtitle_version_digest)) {
        if (r.action !== 'select') pendingReport = r;
        if (r.action === 'select' || r.action === 'open_select') pendingOpener = r;
        return;
      }
      if (r.action === 'select') return accept(r);
      if (pendingReport || !ready || videoKey !== r.video_key || digest !== r.subtitle_version_digest) {
        if (!r.job || r.job.video_key !== r.video_key || !['ready', 'failed'].includes(r.job.stage)) return;
        if (videoKey === r.video_key && performance.now() < retrySubtitlesAt) return;
        const mine = ++generation;
        if (timer) clearTimeout(timer);
        timer = undefined;
        if (!nativeReport || !sameOwner(nativeReport, r)) {
          nativeReport = null;
          playbackGeneration++;
          dismissReader();
        }
        pendingReport = r;
        pendingOpener = r.action === 'open_select' ? r : null;
        job = r.job;
        videoKey = r.video_key;
        look = 'done';
        cues = [];
        digest = null;
        await loadSubtitles(r.video_key);
        await tick();
        if (gone || accountRetired || generation !== mine) return;
        const latest = pendingReport;
        const opener = pendingOpener as StudyReport | null;
        pendingReport = pendingOpener = null;
        if (!latest || !ready || digest !== latest.subtitle_version_digest) {
          retrySubtitlesAt = performance.now() + POLL_MS;
          return;
        }
        retrySubtitlesAt = 0;
        if (opener?.action === 'open_select') accept({...opener, clock: latest.clock});
        if (latest !== opener) accept({...latest, action: undefined});
        if (opener?.action === 'select') accept(opener);
        return;
      }
      accept(r);
    }
    window.addEventListener('vto-study', receive);
    return () => window.removeEventListener('vto-study', receive);
  });

  const host: ExplainerHost = {
    request,
    stream: streamRequest,
    videoKey: () => videoKey ?? null,
    digest: () => handoff?.subtitle_version_digest ?? digest,
    currentCue: () => (cue ?? null),
    cueStart: (seq) => cues.find((c) => c.seq === seq)?.start_ms ?? null,
    begin: beginSession,
    expanded(_open, selected) {
      pin = preview ? null : selected;
    },
    blockNewDrags(block) {
      readerBlocking = block;
    },
    openSettings: () => go('/preferences'),
  };

  /** Tell the Windows companion and the site when the reader starts or stops blocking drags. */
  let announcedBlocking: boolean | null = null;
  $effect(() => {
    const block = readerBlocking;
    if (!remote || !nativeReport) return;
    if (announcedBlocking === block) return;
    announcedBlocking = block;
    announce();
  });

  $effect(() => {
    onoverlay?.({
      host,
      readerKey,
      cues: ready && !ad && (!remote || !!nativeReport) ? cues : [],
      scriptIndex,
      canSeek: !ad && (remote ? !!nativeReport?.duration_ms : canSeek),
      cue,
      frozenCue,
      ready,
      videoKey,
      active,
      readerOpen: readerBlocking,
      detect,
    });
  });

  function dismissReader(reason?: 'account') {
    activeExplainer?.dismiss(reason);
    pin = null;
    readerBlocking = false;
  }

  /** An empty or cancelled drag: no reader, and the band follows the live cue again. */
  function abortSelection() {
    activeExplainer?.abort();
    pin = null;
  }

  async function loadSubtitles(videoKey: string) {
    const mine = generation;
    subs = 'loading';
    const r = await request('GET', `/videos/${encodeURIComponent(videoKey)}/subtitles`);
    if (gone || accountRetired || mine !== generation) return;
    if (r.status === 200) {
      subs = 'none';
      cues = [...(r.body.cues as Cue[])].sort((a, b) => a.start_ms - b.start_ms);
      mainMs = r.body.duration_ms || 0;
      digest = r.body.subtitle_version_digest ?? null;
      if (!cues.length) notice = { text: '자막으로 옮길 말이 없었습니다.' };
    } else if (job?.stage === 'failed') {
      subs = 'none';
    } else {
      subs = 'failed';
      subsError = r.body?.message ?? '저장해 둔 자막을 읽지 못했습니다. 영상감지 버튼을 다시 눌러 주세요.';
    }
  }

  /** Shows a job's state: its progress, or its subtitles once it is ready. */
  async function follow(j: Job | null) {
    const mine = generation;
    look = 'done';
    job = j;
    if (j) videoKey = j.video_key;
    const id = j ? `${(j as any).job_id ?? j.video_key}:${j.stage}` : '';
    if ((j?.stage === 'ready' || j?.stage === 'failed') && loadedJob !== id) {
      loadedJob = id;
      await loadSubtitles(j.video_key);
    }
    if (!gone && mine === generation && j) timer = setTimeout(poll, POLL_MS);
  }

  /** One look at the job (P7). */
  async function poll() {
    const mine = generation;
    timer = undefined;
    const r = await request('GET', '/jobs', { page_url: pageUrl });
    if (gone || mine !== generation) return;
    if (r.status === 200 && deletedKeys.has(r.body.video_key)) {
      videoKey = r.body.video_key;
      timer = setTimeout(poll, POLL_MS);
      return;
    }
    if (r.status === 404 || r.status === 410) {
      generation++; cues = []; loadedJob = ''; subs = 'none'; digest = null;
      dismissReader();
      deletionToken = r.body?.deletion_token ?? null;
      if (r.status === 410) notice = { text: r.body.message };
      return follow(null);
    }
    if (r.status === 200 || r.status === 404) return follow(r.status === 200 ? r.body : null);
    look = job ? 'done' : 'failed';
    if (job) timer = setTimeout(poll, POLL_MS);
  }

  export async function detect() {
    if (accountRetired) return;
    if (deletionToken && !confirm('삭제한 영상의 자막을 새로 만듭니다. 추가 API 비용이 발생할 수 있습니다. 번역을 시작할까요?')) return;
    const mine = ++generation;
    pendingReport = pendingOpener = null;
    // Consent starts a new attempt even when the earlier video's key is unknown.
    deletedKeys.clear();
    if (timer) clearTimeout(timer);
    loadedJob = '';
    starting = true;
    notice = null;
    subs = 'none';
    const length = durationMs > 0 ? durationMs : ((await prepare?.()) ?? 0);
    if (gone || mine !== generation) return;
    const r = await request('POST', '/jobs', { page_url: pageUrl, media_url: mediaUrl, title, duration_ms: Math.round(length), ...(deletionToken ? {deletion_token:deletionToken} : {}) });
    if (gone || mine !== generation) return;
    starting = false;
    if (r.status === 200) {
      videoKey = r.body.video_key;
      if (deletedKeys.has(r.body.video_key)) return poll();
      generation++;
      job = { stage: r.body.stage, percent: 0, cost_krw: 0, failure_reason: null, video_key: r.body.video_key };
      if (r.body.stage === 'ready') await poll();
      else timer = setTimeout(poll, POLL_MS);
    } else if (r.status === 410) {
      deletionToken = r.body?.deletion_token ?? null;
      notice = { text: r.body.message };
    } else if (r.status === 428) {
      notice = { text: '개인키가 없어 작업을 시작하지 않았습니다. 설정에서 Gemini 개인키를 넣어 주세요.', settings: true };
    } else if (r.status === 409) {
      notice = { text: r.body?.message ?? '다른 영상의 작업이 돌고 있습니다. 그 작업이 끝난 뒤에 다시 눌러 주세요.' };
    } else {
      notice = { text: r.body?.message ?? `작업을 시작하지 못했습니다 (${r.status}).` };
    }
  }

  onMount(() => {
    const invalidate = (event: Event) => {
      const key = event instanceof MessageEvent ? event.data : (event as CustomEvent).detail;
      if (typeof key !== 'string' || !key || (videoKey && key !== videoKey)) return;
      deletedKeys.add(key);
      if (pendingReport?.video_key === key) pendingReport = pendingOpener = null;
      if (!videoKey) return;
      generation++; job = null; cues = []; loadedJob = ''; starting = false; digest = null;
      dismissReader();
      if (timer) clearTimeout(timer);
      poll();
    };
    const channel = new BroadcastChannel('vto-library');
    channel.onmessage = invalidate;
    window.addEventListener('vto-video-deleted', invalidate);
    const accountChanged = () => {
      accountRetired = true;
      generation++; job = null; cues = []; loadedJob = ''; starting = false; digest = null;
      deletionToken = null; subs = 'none'; look = 'failed';
      notice = { text:'계정 상태가 바뀌었습니다. 앱에서 영상을 다시 열어 주세요.' };
      dismissReader('account');
      readerKey++;
      if (timer) clearTimeout(timer);
    };
    window.addEventListener('vto-account-changed', accountChanged);
    initial === undefined ? poll() : follow(initial);
    return () => { channel.close(); window.removeEventListener('vto-video-deleted', invalidate); window.removeEventListener('vto-account-changed', accountChanged); };
  });

  let fullscreen = $state(false);
  onMount(() => {
    let native = false;
    const sync = () => { fullscreen = native || !!(document.fullscreenElement || (document as any).webkitFullscreenElement); };
    const stage = (event: Event) => {
      native = (event as CustomEvent).detail === true;
      sync();
    };
    window.addEventListener('vto-stage-fullscreen', stage);
    sync();
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      window.removeEventListener('vto-stage-fullscreen', stage);
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  });

  const box = 'rounded-[12px] bg-[#0c1016]/85 border border-ink/16 backdrop-blur-md p-2.5 text-sm';
  const label = 'text-[13px] text-[var(--ink-3)]';
  const value = 'font-semibold text-ink';
  /** The subtitle line: a dark band and a shadow, so it reads over a bright scene too; a cue of two lines gets two of about the same length. */
  const line = 'mx-auto mb-[max(48px,calc(var(--h)*0.1))] max-w-full rounded-[8px] border border-ink/14 bg-[#090b0f]/84 px-[18px] py-2 text-center text-balance whitespace-pre-wrap wrap-anywhere [text-shadow:0_0_4px_rgb(0_0_0/0.9),0_1px_2px_#000]';
  /** A button in a notice: 44 px high, so a thumb finds it. */
  const action = 'pointer-events-auto mt-2 inline-flex min-h-11 items-center rounded-[10px] px-4';
  // Below this image width the cost pill would overlap the player actions.
  const compact = $derived(areaWidth < 340);
  const readyInline = $derived(!compact && ready && job?.stage === 'ready' && !subsError && !notice && subs !== 'loading' && look !== 'failed');
  onDestroy(() => {
    gone = true;
    generation++;
    if (timer) clearTimeout(timer);
  });
</script>

{#snippet progress(stage: string, percent: number, cost: number)}
  <div data-feature="job-progress" role="status" class="{box} w-full sm:w-56">
    <p class={label}>진행 상태</p>
    <p class="flex justify-between gap-2 text-base font-semibold"><span>{stage}</span><span>{percent}%</span></p>
    <div class="my-1 h-1.5 rounded-full bg-ink/25">
      <div class="h-1.5 rounded-full bg-primary" style:width="{Math.min(100, Math.max(0, percent))}%"></div>
    </div>
    {#if !fullscreen}<p><span class={label}>든 비용</span> <span class={value}>{won(cost)}</span></p>{/if}
  </div>
{/snippet}

<!-- The job's state: over the video on wider screens (and compact ready pill on every width); detailed progress/alerts below on narrow phones. -->
{#snippet panel()}
  {#if look === 'checking'}
    <div class="h-6"></div>
  {:else if active && job}
    {@render progress(job.preparing_model ? MODEL_STAGE : STAGE[job.stage], job.percent, job.cost_krw)}
  {:else if subs === 'loading' && job}
    <!-- The job is done; only its subtitles are on their way (there is no stage or percent left to show). -->
    <div data-feature="job-progress" role="status" class="{box} w-full sm:w-56">
      <p><span class={value}>자막 불러오는 중</span> {#if !fullscreen}<span class={label}>· {won(job.cost_krw)}</span>{/if}</p>
      <div class="mt-1 h-1.5 overflow-hidden rounded-full bg-ink/25"><div class="vto-indeterminate h-1.5 w-1/3 rounded-full bg-primary"></div></div>
    </div>
  {:else if ready && job?.stage === 'ready'}
    <div data-feature="job-progress" role="status" class="inline-flex w-fit items-center gap-[7px] rounded-full border border-ink/16 bg-[#0c1016]/80 px-[11px] py-[5px] text-[13px] font-semibold text-[var(--ink-2)] backdrop-blur-md whitespace-nowrap max-md:px-2 max-md:py-1 max-md:text-[11px]">
      <span class="size-[7px] shrink-0 rounded-full bg-primary" aria-hidden="true"></span>
      <span>자막 준비됨{fullscreen ? '' : ' · ' + won(job.cost_krw)}</span>
    </div>
  {:else if subs === 'failed' || notice || look === 'failed' || job?.stage === 'failed'}
    <!-- The reason; trying again is 영상감지, or the settings when the key is missing. -->
    <div data-feature="job-progress" role="alert" class="{box} pointer-events-auto w-full border border-[var(--accent-border)] sm:w-auto">
      {#if subs === 'failed'}
        <p class="text-accent">{subsError}</p>
      {:else if notice}
        <p class="text-accent">{notice.text}</p>
        {#if notice.settings}
          <Link href="/preferences" class="{action} bg-primary font-bold text-[var(--primary-ink)]">설정으로 가기</Link>
        {/if}
      {:else if look === 'failed'}
        <p class="text-accent">진행 상태를 불러오지 못했습니다. 영상감지 버튼을 다시 눌러 주세요.</p>
      {:else if job}
        <p class="text-accent">작업이 멈췄습니다. {STOPPED[job.failure_reason ?? ''] ?? job.failure_reason ?? ''}</p>
        {#if ready}
          <!-- A failed re-make: the saved subtitles still play, and the video's cost (its summary's included) is P7's. -->
          {#if !fullscreen}<p><span class={label}>든 비용</span> <span class={value}>{won(job.cost_krw)}</span></p>{/if}
        {/if}
      {/if}
    </div>
  {:else if look === 'done'}
    <!-- No job yet: where its progress and cost will show. -->
    <div data-feature="job-progress" role="status" class="{box} w-full sm:w-44">
      <p><span class={label}>진행 상태</span> <span class={value}>작업 전</span></p>
      {#if !fullscreen}<p><span class={label}>든 비용</span> <span class={value}>{won(0)}</span></p>{/if}
    </div>
  {/if}
{/snippet}

{#if !remote}
<div bind:this={overlay} class="pointer-events-none absolute top-0 flex aspect-video flex-col justify-between {compact ? 'gap-1 p-1' : 'gap-2 p-3.5 max-md:p-2'}">
  <div class="flex items-start justify-end gap-2.5 max-md:items-center max-md:gap-1.5">
    {#if areaWidth >= 480 || readyInline}
      <div class="mr-auto min-w-0 {readyInline ? '' : 'hidden sm:block sm:max-w-[70%]'}">{@render panel()}</div>
    {/if}

      <div class="pointer-events-auto inline-flex flex-wrap items-center justify-end gap-1.5 rounded-[12px] border border-ink/18 bg-[#0c1016]/80 p-1 backdrop-blur-md max-md:gap-0.5 max-md:rounded-[10px] max-md:p-0.5" aria-label="영상 도구">
        <!-- Always on the overlay on desktop; on narrow phones folds when the explainer drawer is open. -->
        <button
          type="button"
          data-feature="detect-video"
          class="pointer-events-auto inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[8px] px-3 text-[13px] font-semibold transition-colors max-md:px-2 max-md:text-[12px] disabled:opacity-50 {readerBlocking ? 'max-md:hidden' : ''} {ready
            ? 'border border-transparent bg-transparent text-ink hover:bg-ink/12'
            : 'bg-primary text-[var(--primary-ink)] font-bold shadow'}"
          disabled={accountRetired || starting || look === 'checking' || active || subs === 'loading'}
          onclick={detect}>{starting ? '확인하는 중' : '영상감지'}</button
        >
      </div>
  </div>

  {#if frozenCue || cue}
    <SelectionBand
      cue={frozenCue ?? cue ?? null}
      interactive={canSelect && ready && !!videoKey}
      textClass="{line} text-ink {areaWidth < 480 ? '!px-2 !py-0.5' : ''}"
      textStyle="font-size:{SUBTITLE_SIZE};{SUBTITLE_TEXT}"
      onfreeze={(c) => {
        const ok = activeExplainer?.press(c) ?? false;
        if (ok) pin = { cue: c };
        return ok;
      }}
      onselect={(c, start, end) => activeExplainer?.explain(c, start, end)}
      onempty={abortSelection}
      oncancel={abortSelection}
    />
  {:else if !ready && look === 'done' && subs === 'none'}
    <!-- Where the subtitles will be; they come only once the whole job is done (R11). -->
    <p data-feature="watch-subtitles" class="{line} text-sm text-[var(--ink-2)]">
      {active ? '자막은 작업이 다 끝나면 여기에 뜹니다' : '한국어 자막이 여기에 뜹니다'}
    </p>
  {/if}

  {#if !docked}
    {#key readerKey}
      <Explainer bind:this={localExplainer} {host} />
    {/key}
  {/if}
</div>
<!-- A narrow video image cannot hold a multi-line status panel and the controls on one row: it goes below the frame, as on a phone. -->
{#if !readyInline}
  <div class="mt-2 {areaWidth >= 480 ? 'sm:hidden' : ''}">{@render panel()}</div>
{/if}
{/if}
