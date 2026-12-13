import { won } from '../ui/api';
// The overlay the in-app browser attaches to video pages: the 영상감지 button,
// the job's progress while it runs, and the Korean subtitle of the moment.
//
// It reads the player and may resume once at a saved position when first opened.
// It never changes speed, plays, pauses or touches ad controls. Cues are on the main
// video's timeline, so while an ad plays (another duration, or YouTube's
// `ad-showing` class) nothing is shown and the lecture's cue returns with it.

export type Reply = { status: number; body: any };
import { watchPlayback } from './playback';
import { videoArea, SUBTITLE_SIZE, SUBTITLE_TEXT } from './geometry';
export type Request = (method: string, path: string, body?: unknown) => Promise<Reply>;
export type Cue = { seq: number; start_ms: number; end_ms: number; text_ko: string };

export interface OverlayOptions {
  video: HTMLVideoElement;
  pageUrl: string;
  title: string;
  /** A function is read when 영상감지 is pressed: sites often set the media after the player appears. */
  mediaUrl: string | null | (() => string | null | Promise<string | null>);
  /** P6, P7 and P8 of docs/design/api.yaml (Tauri `invoke` in the app). */
  request: Request;
}

const POLL_MS = 1_000;
const AD_TOLERANCE_MS = 1_000;
/** How often a report repeats while nothing changes; a change goes at once. */
const REPORT_MS = 1_000;

const STAGE_KO: Record<string, string> = {
  downloading: '오디오 내려받는 중',
  writing: '말을 글로 옮기는 중',
  translating: '한국어로 번역하는 중',
  ready: '자막 준비 완료',
  failed: '작업 실패',
};
const MODEL_KO = '음성 인식 모델 준비 중(처음 한 번)';

// The `failure_reason` values (E2), plus the 428 reply's missing key.
const FAILURE_KO: Record<string, string> = {
  download_failed: '오디오를 내려받거나 읽지 못했습니다.',
  no_speech: '영상에서 말소리를 찾지 못했습니다.',
  unsupported_cpu: '이 휴대폰의 CPU로는 기기 안에서 말을 글로 옮길 수 없습니다.',
  key_rejected: 'Gemini가 API 키를 받아 주지 않았습니다.',
  cost_limit: '비용 한도(1시간에 1,000원)를 넘어 번역을 멈췄습니다.',
  translate_failed: '번역하지 못했습니다. Gemini 응답이나 연결에 문제가 있습니다. 잠시 뒤에 다시 눌러 주세요.',
  quota_exceeded: 'Gemini 할당량을 초과해 번역을 멈췄습니다. 할당량을 확인한 뒤 다시 눌러 주세요.',
  translation_rejected: 'Gemini가 번역 요청을 받아 주지 않았습니다. 모델 사용 가능 여부와 요청을 확인해 주세요.',
  no_key: '설정에서 Gemini API 키를 넣어 주세요.',
};

// The root lies over the video's box (the part of it on screen): the button at
// its top left, the subtitle low in it, above where players put their controls.
// `--w`/`--h` are that box's size. A video with too little of it on screen gets
// the root across the bottom of the screen instead, so the button is never lost.
const CSS = `
:host { all: initial; }
.root { position: fixed; z-index: 2147483647; pointer-events: none; box-sizing: border-box;
  display: flex; flex-direction: column; justify-content: space-between; gap: 8px; padding: 8px;
  font-family: system-ui, "Noto Sans KR", sans-serif; }
.root.loose { justify-content: flex-end; align-items: center; padding: 0 16px; }
.sub { pointer-events: none; align-self: center; max-width: 100%; box-sizing: border-box; padding: 4px 10px; border-radius: 4px;
  margin-bottom: max(48px, calc(var(--h, 0px) * 0.1));
  background: rgba(0, 0, 0, 0.78); color: #fff; font-size: ${SUBTITLE_SIZE}; ${SUBTITLE_TEXT} }
.loose .sub { order: -1; margin-bottom: 0; }
/* A touch on the subtitle would otherwise land on the video's own media
   controls, whose native handling never reaches the page, so the two taps
   the reader needs are lost before the page sees them. A coarse pointer
   makes the subtitle the target; a mouse keeps passing to the player. */
@media (pointer: coarse) { .sub { pointer-events: auto; } }
.bar { pointer-events: auto; align-self: flex-start; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; max-width: 100%; }
.loose .bar { align-self: center; }
button { font: inherit; font-size: 14px; padding: 6px 12px; border: 0; border-radius: 16px; background: #e53935;
  color: #fff; cursor: pointer; flex: none; }
button:disabled { background: #757575; cursor: default; }
button[data-vto="explain"], button[data-vto="history"] { min-height: 44px; border-radius: 8px;
  background: rgba(0, 0, 0, 0.72); border: 1px solid rgba(255, 255, 255, 0.35); }
button[data-vto="explain"]:disabled { background: rgba(0, 0, 0, 0.4); color: rgba(255, 255, 255, 0.6); }
.status { font-size: 13px; color: #fff; background: rgba(0, 0, 0, 0.6); padding: 3px 8px; border-radius: 4px;
  overflow-wrap: anywhere; min-width: 0; }
.compact .bar { gap: 4px; }
.compact button { padding-inline: 5px; }
.compact [data-vto="cost"] { padding-inline: 3px; }
.status:empty { display: none; }
`;

export function mountOverlay({ video, pageUrl, title, mediaUrl, request }: OverlayOptions): { destroy(): void } {
  const host = document.createElement('div');
  host.setAttribute('data-vto', 'overlay');
  // Inside a site's player (in full screen) its rules must not reach the host either.
  host.style.setProperty('all', 'initial', 'important');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = el('style');
  style.textContent = CSS;
  shadow.append(style);
  const root = el('div', 'root');
  const sub = el('div', 'sub');
  sub.dataset.vto = 'subtitle';
  sub.dataset.feature = 'watch-subtitles';
  sub.hidden = true;
  const bar = el('div', 'bar');
  const button = el('button') as HTMLButtonElement;
  button.dataset.vto = 'detect';
  button.dataset.feature = 'detect-video';
  button.type = 'button';
  button.textContent = '영상감지';
  const fullscreen = el('button') as HTMLButtonElement;
  fullscreen.dataset.vto = 'fullscreen';
  fullscreen.type = 'button';
  fullscreen.textContent = '전체화면';
  fullscreen.setAttribute('aria-label', '영상과 자막 전체화면');
  const cost = el('span', 'status');
  cost.dataset.vto = 'cost';
  const status = el('div', 'status');
  status.dataset.vto = 'status';
  status.dataset.feature = 'job-progress';
  status.setAttribute('role', 'status');
  // The app-owned companion's entries: a keyboard path to selection and history.
  const explain = el('button') as HTMLButtonElement;
  explain.dataset.vto = 'explain';
  explain.dataset.feature = 'explain-selection';
  explain.type = 'button';
  explain.textContent = '자막 설명';
  explain.hidden = true;
  const history = el('button') as HTMLButtonElement;
  history.dataset.vto = 'history';
  history.dataset.feature = 'explain-history';
  history.type = 'button';
  history.textContent = '설명 기록';
  history.hidden = true;
  bar.append(cost, button, fullscreen, explain, history, status);
  root.append(bar, sub);
  shadow.append(root);

  let placed = '';
  // The first tap of a possible double-tap on the subtitle, and where it was.
  let lastTap: { at: number; x: number; y: number } | null = null;
  /** Over the video, inside the full-screen element when the player is in full screen. */
  const place = () => {
    const d = document as Document & { webkitFullscreenElement?: Element | null };
    const full = d.fullscreenElement ?? d.webkitFullscreenElement ?? null;
    cost.hidden = !!full;
    fullscreen.textContent = full ? '화면복귀' : '전체화면';
    // Request the player container from our button: video-only fullscreen cannot paint sibling subtitles.
    const parent = full && full !== video && full.contains(video) ? full : document.body ?? document.documentElement;
    if (host.parentNode !== parent) parent.append(host);
    const { left, top, width: w, height: h } = videoArea(video);
    root.classList.toggle('compact', w < 480);
    const loose = !(w >= 160 && h >= 90);
    const key = loose ? 'loose' : `${left},${top},${w},${h}`;
    if (key === placed) return;
    placed = key;
    // The line moved: a tap on where it used to be is no half of a double-tap.
    lastTap = null;
    root.classList.toggle('loose', loose);
    const s = root.style;
    if (loose) {
      s.cssText = `left:0;right:0;bottom:16px;--w:${innerWidth}px;--h:${innerHeight}px`;
    } else {
      s.cssText = `left:${left}px;top:${top}px;width:${w}px;height:${h}px`;
      s.setProperty('--w', `${w}px`);
      s.setProperty('--h', `${h}px`);
    }
  };
  place();
  // Poll for geometry changes and heartbeat reports between cue changes.
  const placer = setInterval(() => report(), 250);
  const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
  resized?.observe(video);
  const moves: [EventTarget, string][] = [
    [window, 'resize'],
    [window, 'scroll'],
    [document, 'fullscreenchange'],
    [document, 'webkitfullscreenchange'],
  ];
  moves.forEach(([t, e]) => t.addEventListener(e, place, { capture: true, passive: true }));

  let cues: Cue[] = [];
  let ready = false;
  let mainMs = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let destroyed = false;
  let generation = 0;
  let creating: number | undefined;
  let loadedJob = '';
  let videoKey: string | undefined;
  let digest: string | null = null;
  // A deletion can arrive before the first job response identifies this video.
  const deletedKeys = new Set<string>();
  let deletionToken: string | null = null;

  // ---- P27: the narrow report that lets the app-owned companion follow this player
  let playerId = `${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  let navigation = 0;
  let lastHref = location.href;
  let wasPlaying: boolean | null = null;
  // The reading session and companion page the last pause command named. The
  // acknowledgement travels back with both, so a delayed report from an
  // earlier session — or from a companion document whose counter has since
  // restarted — cannot be taken as the later session's playback state.
  let playbackReading: number | null = null;
  let playbackPage: string | null = null;
  let overlaySubtitles = true;
  let reportSeq = 0;
  let lastSignature = '';
  let lastReportAt = 0;
  let reporterOff = false;

  const adShowing = () => !!(video.closest('.ad-showing') || document.querySelector('.html5-video-player.ad-showing'));
  const isAd = () => {
    if (adShowing()) return true;
    const d = video.duration;
    return mainMs > 0 && Number.isFinite(d) && Math.abs(d * 1000 - mainMs) > AD_TOLERANCE_MS;
  };

  const rectOf = (r: { left: number; top: number; width: number; height: number }) => ({ left: r.left, top: r.top, width: r.width, height: r.height });
  // `bare` sends the player's lifecycle without a served job or cue: a video
  // whose subtitles are not made yet still tells the companion to stand down,
  // and reporting stays on for the job that may come later.
  const report = (action?: string, force = false, bare = false): void => {
    sendReport(syncBand(), action, force, bare);
  };
  const sendReport = (band: ReturnType<typeof syncBand>, action?: string, force = false, bare = false): void => {
    if (reporterOff || destroyed) return;
    if (!bare && (!ready || !videoKey)) return;
    if (location.href !== lastHref) { lastHref = location.href; navigation++; }
    const subRect = band.cue?.text_ko ? sub.getBoundingClientRect() : null;
    const area = videoArea(video);
    const body = {
      page_url: pageUrl,
      navigation,
      player: playerId,
      playing: !video.paused && !video.ended,
      ad: band.ad,
      cue_seq: band.cue?.seq ?? null,
      subtitle_version_digest: digest,
      video_rect: rectOf(area),
      subtitle_rect: subRect ? rectOf(subRect) : null,
      viewport: { width: innerWidth, height: innerHeight },
      dpr: devicePixelRatio,
      font_px: subRect ? parseFloat(getComputedStyle(sub).fontSize) || null : null,
      was_playing: wasPlaying,
      reading: playbackReading,
      page: playbackPage,
      ...(action ? { action } : {}),
    };
    const signature = JSON.stringify(body);
    if (!force && signature === lastSignature && performance.now() - lastReportAt < REPORT_MS) return;
    lastSignature = signature;
    lastReportAt = performance.now();
    const mine = ++reportSeq;
    request('POST', '/player/report', body)
      .then((r) => {
        if (destroyed || mine !== reportSeq) return;
        // A refused or missing report is not the page's retirement: before the
        // person confirms an embedded player the command answers 403, and the
        // reports after the confirmed job must still arrive. Only the page
        // leaving its document or the account changing ends reporting.
        if (r.status === 403 || r.status === 404) return;
        if (r.body?.error === 'account_changed') { retireAccount(); return; }
        if (r.status !== 200) return;
        // The companion owns the band once it is ready; if it cannot be made,
        // the page keeps drawing its ordinary subtitles.
        const keep = r.body?.overlay_subtitles !== false;
        if (keep !== overlaySubtitles) {
          overlaySubtitles = keep;
          render();
        }
      })
      .catch(() => {});
  };
  const retireReport = () => {
    if (reporterOff) return;
    reporterOff = true;
    request('POST', '/player/report', { page_url: pageUrl, navigation, player: playerId, action: 'retire' }).catch(() => {});
  };
  const onPlayback = (e: MessageEvent) => {
    const m = (e.data as any)?.__vtoPlayback;
    if (!m) return;
    // Pass it on to deeper frames; only the player this companion captured acts.
    document.querySelectorAll('iframe').forEach((f) => f.contentWindow?.postMessage(e.data, '*'));
    if (m.player !== playerId || m.navigation !== navigation) return;
    if (m.action === 'pause') {
      wasPlaying = !video.paused;
      playbackReading = Number.isSafeInteger(m.reading) && m.reading > 0 ? m.reading : null;
      playbackPage = typeof m.page === 'string' && m.page ? m.page : null;
      try { video.pause(); } catch { /* gone */ }
    } else if (m.action === 'play') {
      wasPlaying = null;
      playbackReading = null;
      playbackPage = null;
      video.play().catch(() => {});
    }
    report(undefined, true);
  };
  window.addEventListener('message', onPlayback);
  explain.addEventListener('click', () => report('open_select', true));
  history.addEventListener('click', () => report('open_history', true));

  // Touch: two taps on the displayed subtitle open the app-owned reader with
  // this cue frozen and the player paused. A single tap is left to the player,
  // and nothing is sent while the companion draws the subtitle itself.
  const tap = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' || !e.isPrimary) return;
    if (!ready || !overlaySubtitles || sub.hidden || !sub.textContent) { lastTap = null; return; }
    const r = sub.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
      lastTap = null;
      return;
    }
    const now = performance.now();
    if (lastTap && now - lastTap.at <= 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) <= 24) {
      lastTap = null;
      report('open_select', true);
      return;
    }
    lastTap = { at: now, x: e.clientX, y: e.clientY };
  };
  const tapCancelled = () => { lastTap = null; };
  window.addEventListener('pointerdown', tap, true);
  window.addEventListener('pointercancel', tapCancelled, true);

  // A timer, playback acknowledgement or reader gesture can report between
  // renders. Lay out the cue from the same clock sample that names it.
  function syncBand() {
    place();
    const ad = isAd();
    const cue = cues.length && !ad ? findCue(cues, video.currentTime * 1000) : undefined;
    const text = cue?.text_ko ?? '';
    const changed = sub.textContent !== text;
    if (changed) {
      sub.textContent = text;
      // A new line under the clock is not the line being tapped twice.
      lastTap = null;
    }
    sub.hidden = !text;
    // The companion draws the band itself once it is ready; the page keeps the
    // element laid out (visibility, not display) so its reported box stays right.
    sub.style.visibility = overlaySubtitles ? '' : 'hidden';
    explain.hidden = !ready;
    history.hidden = !ready;
    explain.disabled = !cue;
    return { ad, cue, changed };
  }

  const render = () => {
    const band = syncBand();
    if (band.changed) sendReport(band);
    // timeupdate fires only ~4 times a second; tick faster while playing so cues land on time.
    if (!video.paused && cues.length && !ticker) ticker = setInterval(render, 100);
    if ((video.paused || !cues.length) && ticker) {
      clearInterval(ticker);
      ticker = undefined;
    }
  };
  const events = ['timeupdate', 'seeked', 'seeking', 'play', 'playing', 'pause', 'loadedmetadata', 'durationchange', 'emptied'];
  events.forEach((e) => video.addEventListener(e, render));

  const say = (text: string) => {
    status.textContent = text;
  };

  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        const player = video.closest<HTMLElement>('.html5-video-player') ?? video.parentElement;
        if (!player?.requestFullscreen) throw new Error('Fullscreen unavailable');
        // Put both video and subtitles in the same fullscreen element.
        if (!player.contains(host)) player.append(host);
        await player.requestFullscreen();
      }
    } catch {
      say('전체화면을 열지 못했습니다. 다시 눌러 주세요.');
    }
  });

  const loadSubtitles = async (videoKey: string) => {
    const mine = generation;
    const r = await request('GET', `/videos/${encodeURIComponent(videoKey)}/subtitles`);
    if (destroyed || mine !== generation) return;
    if (r.status === 200) {
      cues = [...(r.body.cues as Cue[])].sort((a, b) => a.start_ms - b.start_ms);
      mainMs = r.body.duration_ms || 0;
      digest = (r.body.subtitle_version_digest as string | undefined) ?? null;
      ready = true;
      button.textContent = '다시 번역';
      button.title = '저장된 원문과 시각을 유지해 다시 번역합니다. 추가 API 비용이 발생합니다.';
      say('');
      button.disabled = false;
      render();
      report();
    } else {
      say(r.body?.message ?? '자막을 아직 받을 수 없습니다.');
    }
  };

  const stopPolling = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };

  const retireAccount = () => {
    cost.textContent = '';
    generation++; cues = []; ready = false; loadedJob = ''; deletionToken = null; digest = null;
    overlaySubtitles = true;
    stopPolling(); button.disabled = true; render();
    say('계정 상태가 바뀌었습니다. 앱에서 영상을 다시 열어 주세요.');
    retireReport();
  };

  /** One look at the job: shows its progress, or loads the subtitles once ready. */
  const poll = async () => {
    // Explicit creation owns progress until preparation and its request finish.
    if (creating === generation || document.visibilityState === 'hidden') return;
    const mine = generation;
    const r = await request('GET', '/jobs', { page_url: pageUrl });
    if (destroyed || mine !== generation) return;
    if (r.body?.error === 'account_changed') { retireAccount(); return; }
    if (r.status === 404 || r.status === 410) {
      cost.textContent = '';
      generation++; cues = []; ready = false; loadedJob = ''; digest = null; render();
      // No job yet is not a retired page: the missing job hides the companion
      // through the report itself, and a job made later reports again.
      report(undefined, true, true);
      deletionToken = r.body?.deletion_token ?? null;
      button.disabled = false; button.textContent = '영상감지';
      if (r.status === 410) say(r.body.message);
      return;
    }
    if (r.status !== 200) return;
    const j = r.body;
    videoKey = j.video_key;
    if (deletedKeys.has(j.video_key)) return;
    cost.textContent = Number.isFinite(j.cost_krw) ? won(j.cost_krw) : '';
    const version = `${j.job_id}:${j.stage}`;
    if (j.stage === 'ready') {
      if (loadedJob !== version) { loadedJob = version; await loadSubtitles(j.video_key); }
    } else if (j.stage === 'failed') {
      if (loadedJob !== version) {
        button.disabled = false;
        ready = false;
        button.textContent = '영상감지';
        loadedJob = version;
        await loadSubtitles(j.video_key);
      }
      if (destroyed || mine !== generation) return;
      say(`${STAGE_KO.failed}: ${FAILURE_KO[j.failure_reason] ?? j.failure_reason ?? ''}`);
    } else {
      button.disabled = true;
      // The download stage fetches the speech model first, once per device (A4).
      say(`${j.preparing_model ? MODEL_KO : STAGE_KO[j.stage] ?? j.stage} ${j.percent ?? 0}%`);
      if (!timer) timer = setInterval(poll, POLL_MS);
    }
  };

  button.addEventListener('click', async () => {
    if (deletionToken && !confirm('삭제한 영상의 자막을 새로 만듭니다. 추가 API 비용이 발생할 수 있습니다. 번역을 시작할까요?')) return;
    const mine = ++generation;
    // Consent starts a new attempt even when the earlier video's key is unknown.
    deletedKeys.clear();
    creating = mine;
    try {
      button.disabled = true;
      if (ready) {
        say('저장된 원문을 다시 번역하는 중… (API 비용 발생)');
        const r = await request('POST', '/jobs', { page_url: pageUrl, retranslate: true });
        if (destroyed || mine !== generation) return;
        if (r.status !== 200) {
          button.disabled = false;
          say(r.body?.message ?? '다시 번역을 시작하지 못했습니다.');
          return;
        }
        generation++;
        ready = false;
        loadedJob = '';
        if (!timer) timer = setInterval(poll, POLL_MS);
        await poll();
        return;
      }
      // While an ad plays, the player's length and media are the ad's: start once it is over.
      if (adShowing()) {
        say('광고가 끝나면 작업을 시작합니다.');
        // Then up to 10 s for the lecture's length to be known (the backend refuses an unknown one).
        let left = 10_000;
        while (adShowing() || (!(video.duration > 0) && (left -= 250) > 0)) {
          await new Promise((r) => setTimeout(r, 250));
          if (destroyed || mine !== generation) return;
        }
      }
      say('작업을 만드는 중…');
      const durationMs = Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0;
      const media = typeof mediaUrl === 'function' ? await mediaUrl() : mediaUrl;
      if (destroyed || mine !== generation) return;
      const r = await request('POST', '/jobs', { page_url: pageUrl, media_url: media, title, duration_ms: durationMs, ...(deletionToken ? {deletion_token:deletionToken} : {}) });
      if (destroyed || mine !== generation) return;
      if (r.status === 200) {
        videoKey = r.body.video_key;
        if (deletedKeys.has(r.body.video_key)) return;
        generation++;
        if (r.body.stage === 'ready') {
          await loadSubtitles(r.body.video_key);
        } else {
          say(`${STAGE_KO[r.body.stage] ?? r.body.stage} 0%`);
          if (!timer) timer = setInterval(poll, POLL_MS);
        }
        return;
      }
      button.disabled = false;
      if (r.status === 410) deletionToken = r.body?.deletion_token ?? null;
      if (r.status === 428) say(FAILURE_KO.no_key);
      else if (r.status === 409) say('다른 영상의 작업이 돌고 있습니다. 끝난 뒤에 다시 눌러 주세요.');
      else say(r.body?.message ?? `작업을 시작하지 못했습니다 (${r.status}).`);
    } catch {
      if (!destroyed && mine === generation) {
        button.disabled = false;
        say('작업을 시작하지 못했습니다. 다시 눌러 주세요.');
      }
    } finally {
      if (creating === mine) creating = undefined;
    }
  });

  const onVisible = () => {
    if (document.visibilityState === 'visible') poll();
  };
  document.addEventListener('visibilitychange', onVisible);
  const playback = watchPlayback(video, pageUrl, request, isAd);

  poll(); // a job may already exist for this page (made earlier, or still running)
  if (!timer) timer = setInterval(poll, POLL_MS);
  const invalidate = (event: Event) => {
    const key = (event as CustomEvent).detail;
    if (typeof key !== 'string' || !key || (videoKey && key !== videoKey)) return;
    cost.textContent = '';
    deletedKeys.add(key);
    if (!videoKey) return;
    // A deleted video can be made again from this page, so the companion stands
    // down through the report, not through a permanent retirement.
    generation++; cues = []; ready = false; loadedJob = ''; digest = null; render(); report(undefined, true, true); poll();
  };
  window.addEventListener('vto-video-deleted', invalidate);
  window.addEventListener('vto-account-changed', retireAccount);

  return {
    destroy() {
      destroyed = true;
      playback.stop();
      generation++;
      stopPolling();
      if (ticker) clearInterval(ticker);
      clearInterval(placer);
      resized?.disconnect();
      moves.forEach(([t, e]) => t.removeEventListener(e, place, { capture: true }));
      events.forEach((e) => video.removeEventListener(e, render));
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('vto-video-deleted', invalidate);
      window.removeEventListener('vto-account-changed', retireAccount);
      window.removeEventListener('message', onPlayback);
      window.removeEventListener('pointerdown', tap, true);
      window.removeEventListener('pointercancel', tapCancelled, true);
      retireReport();
      host.remove();
    },
  };
}

function el(tag: string, cls?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

/**
 * The video's media as of now. A blob: (MediaSource) player such as hls.js plays
 * a playlist its script fetched; Resource Timing saw that fetch, so a playlist
 * the page loaded at or after `since` (when its URL last changed) stands in for
 * it: the one as long as the video (an ad's playlist loaded first is passed
 * over), and none when none is (an ad's audio must never become the
 * lecture's subtitles). The backend probes master playlists and their variants
 * itself. YouTube's player API is requested in the page's session; the native
 * worker downloads the resulting signed audio URL without needing the page.
 */
export async function videoMediaUrl(video: HTMLVideoElement, since = 0, pageUrl = location.href): Promise<string | null> {
  const page = new URL(pageUrl);
  if (page.hostname === 'youtube.com' || page.hostname.endsWith('.youtube.com')) {
    return youtubeAudioUrl(page, video.duration);
  }
  const src = video.currentSrc || video.src || video.querySelector('source')?.src || '';
  if (/^https?:/.test(src)) return src;
  if (!src.startsWith('blob:')) return null;
  const found = performance
    .getEntriesByType('resource')
    .filter((e) => e.startTime >= since && /^https?:/.test(e.name) && /\.(m3u8|mpd)$/i.test(new URL(e.name).pathname))
    .map((e) => e.name);
  const candidates = [...new Set(found)];
  if (!candidates.length) return null;
  const want = video.duration * 1000;
  // A live stream (or one not loaded yet): nothing to match; the backend refuses those itself.
  if (!(want > 0) || !Number.isFinite(want)) return candidates[0];
  const lengths = await Promise.all(candidates.map((u) => playlistMs(u).catch(() => null)));
  // ponytail: playlists this page cannot read again (CORS, one-time tokens) give no length;
  // when none gives one, the first is sent as before. Upgrade path: hook MediaSource.
  if (lengths.every((l) => l === null)) return candidates[0];
  const tolerance = Math.max(2_000, want * 0.02);
  let best: string | null = null;
  let off = Infinity;
  for (const [i, u] of candidates.entries()) {
    const l = lengths[i];
    if (l !== null && Math.abs(l - want) <= tolerance && Math.abs(l - want) < off) {
      best = u;
      off = Math.abs(l - want);
    }
  }
  return best;
}

/** Reuse the WebView session instead of making an anonymous native player request. */
async function youtubeAudioUrl(page: URL, duration: number): Promise<string | null> {
  const id = page.searchParams.get('v') ?? /^\/(?:shorts|embed|live)\/([\w-]{11})(?:\/|$)/.exec(page.pathname)?.[1];
  if (!id || !/^[\w-]{11}$/.test(id) || !Number.isFinite(duration) || duration <= 0) return null;
  try {
    // shortcut: this undocumented client can change; update it when YouTube stops serving audio.
    const client = {
      clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1',
      osName: 'visionOS', osVersion: '26.5.23O471', hl: 'en',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
      visitorData: (window as any).ytcfg?.get?.('VISITOR_DATA'),
    };
    const response = await fetch('/youtubei/v1/player?prettyPrint=false', {
      method: 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json', 'X-YouTube-Client-Name': '101', 'X-YouTube-Client-Version': '1.02' },
      body: JSON.stringify({ videoId: id, context: { client }, contentCheckOk: true, racyCheckOk: true }),
    });
    if (!response.ok) return null;
    const player = await response.json();
    if (player.playabilityStatus?.status !== 'OK' || player.videoDetails?.videoId !== id
      || player.videoDetails?.isLive || player.videoDetails?.isUpcoming || player.playabilityStatus?.liveStreamability) return null;
    const formats = (player.streamingData?.adaptiveFormats ?? []).filter((f: any) =>
      typeof f.url === 'string' && f.mimeType?.startsWith('audio/') && f.audioTrack?.audioIsDefault !== false);
    formats.sort((a: any, b: any) => Number(b.mimeType.includes('mp4a')) - Number(a.mimeType.includes('mp4a'))
      || (b.bitrate ?? 0) - (a.bitrate ?? 0));
    for (const format of formats) {
      const u = new URL(format.url);
      const seconds = Number(u.searchParams.get('dur'));
      if (u.protocol === 'https:' && u.hostname.endsWith('.googlevideo.com') && u.pathname === '/videoplayback'
        && u.searchParams.get('source') === 'youtube' && u.searchParams.get('mime')?.startsWith('audio/')
        && Number.isFinite(seconds) && seconds > 0 && Math.abs(seconds - duration) <= Math.max(2, duration * 0.02)) return u.href;
    }
  } catch { /* A network/player failure falls back to the native extractor. */ }
  return null;
}

/** How long an HLS playlist (a master's first variant) or a DASH manifest plays, in ms. */
async function playlistMs(url: string, depth = 0): Promise<number | null> {
  // As players fetch it (hls.js and dash.js send no cookies to another origin).
  const r = await fetch(url);
  if (!r.ok) return null;
  const text = await r.text();
  if (/\.mpd$/i.test(new URL(url).pathname) || text.includes('<MPD')) {
    const m = /mediaPresentationDuration="P(?:(\d+(?:\.\d+)?)D)?T?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?"/.exec(text);
    if (!m) return null;
    const [d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0));
    return (((d * 24 + h) * 60 + min) * 60 + s) * 1000;
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const variant = lines.findIndex((l) => l.startsWith('#EXT-X-STREAM-INF'));
  if (variant >= 0) {
    const uri = lines.slice(variant + 1).find((l) => l && !l.startsWith('#'));
    return uri && depth === 0 ? playlistMs(new URL(uri, url).href, 1) : null;
  }
  let ms = 0;
  for (const l of lines) {
    const m = /^#EXTINF:\s*([\d.]+)/.exec(l);
    if (m) ms += Number(m[1]) * 1000;
  }
  return ms > 0 ? ms : null;
}

/** Last cue to start by this position, including during the silence after it. */
export function cueIndexAtOrBefore(cues: Cue[], ms: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start_ms <= ms) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi;
}

/** The cue under `ms` (cues sorted by start, not overlapping). */
export function findCue(cues: Cue[], ms: number): Cue | undefined {
  const c = cues[cueIndexAtOrBefore(cues, ms)];
  return c && ms < c.end_ms ? c : undefined;
}
