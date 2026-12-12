<!-- S1 `/`: open a video by its address, then 영상감지 on the overlay over it,
     its progress and cost while the job runs, and its subtitles once it is ready. -->
<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import { inApp, request } from './api';
  import Nav from './Nav.svelte';
  import type { ExplainerRef, Job, OverlayState } from './Overlay.svelte';
  import Stage from './Stage.svelte';
  import Summary from './Summary.svelte';
  import Explainer from './explainer/Explainer.svelte';
  import { timestamp } from './explainer/types';
  import { host as hostOf } from './Thumb.svelte';

  /** P9: what the app last opened (`null`: nothing yet), and its job when P9 gave it. */
  let opened = $state<string | null>(null);
  let openedJob = $state<Job | null | undefined>(undefined);
  /** The job the stage's overlay shows now, and whether it plays subtitles: 요약 is offered for a
      ready job, and for a failed re-make whose saved subtitles still play. */
  let stageJob = $state<Job | null>(null);
  let playing = $state(false);
  let screen = $state<'loading' | 'error' | 'ready'>('loading');
  let address = $state('');
  let opening = $state(false);
  let addressError = $state('');
  let generation = 0;
  let owner = $state<number>();
  let refreshPending = false;
  /** The app's ready notice for a video, while this screen is open (the OS one is shown too). */
  let readyNotice = $state<{ text: string; url: string } | null>(null);

  let stageRef = $state<{ seek(ms: number): void } | null>(null);
  let stageMeta = $state<{ title: string; durationMs: number }>({ title: '', durationMs: 0 });
  let overlayState = $state<OverlayState | null>(null);
  let railExplainer = $state<ExplainerRef | null>(null);
  let railTab = $state<'summary' | 'explain' | 'history'>('summary');
  let readerState = $state<{ open: boolean; mode: 'select' | 'history' | 'conversation'; expanded: boolean }>({
    open: false, mode: 'select', expanded: true,
  });

  function fitStage(node: HTMLElement) {
    let frame = 0;
    const resize = () => {
      const stage = node.querySelector('.video-stage');
      if (stage) node.style.setProperty('--stage-top', `${stage.getBoundingClientRect().top + scrollY}px`);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(resize); };
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    window.addEventListener('resize', schedule);
    return { destroy() { observer.disconnect(); cancelAnimationFrame(frame); window.removeEventListener('resize', schedule); } };
  }

  /** Google's account screen, shown before the first YouTube video: where it goes on to. */
  const gateNext = $derived.by(() => {
    try {
      const u = new URL(opened ?? '');
      return u.hostname === 'accounts.google.com' ? (u.searchParams.get('continue') ?? '') : null;
    } catch {
      return null;
    }
  });

  const activeTab = $derived.by(() => {
    if (readerState.open) return readerState.mode === 'history' ? 'history' : 'explain';
    return railTab;
  });

  /** Up to 3 subtitle cues around the current playback position for the desktop script dock. */
  const dockCues = $derived.by(() => {
    if (!overlayState) return [];
    const start = Math.max(0, overlayState.scriptIndex);
    return overlayState.cues.slice(start, start + 3);
  });

  const desktop = new MediaQuery('min-width: 768px');

  // A history selection made during subtitle loading belongs to this lecture.
  $effect(() => {
    if (railTab !== 'history' || readerState.open) return;
    if (!desktop.current) {
      railTab = 'summary';
      return;
    }
    const reader = railExplainer;
    if (overlayState?.ready && overlayState.videoKey && reader) untrack(() => reader.history());
  });

  function resetStudy(reason?: 'account') {
    railExplainer?.dismiss(reason);
    railTab = 'summary';
    readerState = { open: false, mode: 'select', expanded: true };
    overlayState = null;
    stageJob = null;
    playing = false;
    stageMeta = { title: '', durationMs: 0 };
  }

  function switchTab(tab: 'summary' | 'explain' | 'history') {
    if (tab === 'summary') {
      if (readerState.open) railExplainer?.closePanel();
      railTab = 'summary';
      return;
    }
    if (tab === 'explain') {
      if (readerState.open && readerState.mode !== 'history') return;
      const selected = !inApp() && overlayState?.ready && overlayState.videoKey && railExplainer?.selectCurrent();
      if (!selected && readerState.open) railExplainer?.closePanel();
      railTab = 'explain';
      return;
    }
    if (readerState.open) railExplainer?.history();
    else railTab = 'history';
  }

  /** P9; `quiet` keeps what is shown until it answers. */
  async function load(quiet = false) {
    refreshPending = false;
    const mine = ++generation;
    if (!quiet) screen = 'loading';
    const r = await request('GET', '/browser');
    if (mine !== generation) return;
    if (r.status !== 200) {
      screen = 'error';
      return;
    }
    const next = r.body.url ?? null;
    if (owner !== r.body.account_generation) resetStudy('account');
    else if (next !== opened) resetStudy();
    opened = next;
    owner = r.body.account_generation;
    openedJob = r.body.job ?? null;
    if (opened && !address) address = gateNext ?? opened;
    screen = 'ready';
  }

  async function open(url: string) {
    const mine = ++generation;
    opening = true;
    addressError = '';
    const r = await request('POST', '/browser/open', { url });
    if (mine !== generation) return;
    opening = false;
    if (r.status === 200) {
      // P9 again, for the new page's job along with it.
      await load(true);
    } else if (r.status === 400) {
      addressError = '열 수 없는 주소입니다. http:// 나 https:// 로 시작하는 영상 주소를 넣어 주세요.';
    } else {
      addressError = r.body?.message ?? `주소를 열지 못했습니다 (${r.status}).`;
    }
    if (refreshPending) await load(true);
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const url = address.trim();
    if (!url) {
      addressError = '영상 주소를 넣어 주세요.';
      return;
    }
    open(url);
  }

  onDestroy(() => { generation++; });

  onMount(() => {
    document.title = '영상 번역 오버레이';
    // The app calls this when a job's subtitles are ready.
    (window as any).vtoReady = (n: { text: string; url: string; account_generation?: number }) => {
      if (n.account_generation === owner) readyNotice = n;
    };
    load();
    const accountChanged = () => {
      resetStudy('account');
      generation++; opened = null; openedJob = undefined; readyNotice = null;
      address = ''; addressError = ''; opening = false; owner = undefined; load();
    };
    window.addEventListener('vto-account-changed', accountChanged);
    const changedLibrary = () => { if (opening) refreshPending = true; else load(true); };
    window.addEventListener('vto-library-changed', changedLibrary);
    return () => { delete (window as any).vtoReady; window.removeEventListener('vto-account-changed', accountChanged); window.removeEventListener('vto-library-changed', changedLibrary); };
  });
</script>

<div use:fitStage>
<Nav>
  <form class="flex max-w-[1180px] flex-1 items-center gap-2.5 max-md:gap-2" onsubmit={submit} novalidate>
    <label class="sr-only" for="address">영상 주소</label>
    <input
      id="address"
      data-feature="open-site"
      class="h-9 min-w-0 flex-1 rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface-1)] px-3.5 text-[14px] text-ink placeholder:text-[var(--ink-3)] max-md:h-11 max-md:px-3 max-md:text-[16px]"
      type="text"
      inputmode="url"
      autocomplete="url"
      placeholder="영상 주소를 넣으세요"
      aria-describedby="address-error"
      aria-invalid={addressError ? 'true' : undefined}
      bind:value={address}
    />
    <button
      data-feature="open-site"
      class="vto-btn vto-btn-primary shrink-0 max-md:px-3.5"
      disabled={opening}>{opening ? '여는 중' : '열기'}</button
    >
  </form>
  {#if addressError}
    <p id="address-error" role="alert" class="pt-1.5 text-sm text-accent">{addressError}</p>
  {/if}
</Nav>

{#if readyNotice}
  <div role="status" class="flex flex-wrap items-center gap-2 rounded-[10px] border border-[var(--accent-border)] bg-[var(--surface-1)] p-2.5 text-sm">
    <p class="min-w-0 flex-1 break-words">{readyNotice.text}</p>
    <button type="button" class="vto-btn vto-btn-primary !min-h-8 !px-3 !text-sm" onclick={() => (open(readyNotice!.url), (readyNotice = null))}>
      영상 열기
    </button>
  </div>
{/if}
<main class="workbench">
  {#if screen === 'loading'}
    <section class="stage-pane" aria-label="영상 재생">
      <div aria-busy="true" aria-label="불러오는 중" class="video-stage relative mx-auto aspect-video w-full overflow-hidden rounded-[14px] bg-ink/10 max-md:rounded-none">
        <div class="absolute inset-0 flex flex-col justify-between p-3.5 max-md:p-2">
          <div class="flex items-start justify-between gap-2">
            <div data-feature="job-progress" class="w-48 max-w-[60%] rounded-[10px] bg-surface/90 p-2 text-sm">
              <p class="flex justify-between gap-2"><span>진행 상태</span><span class="h-4 w-8 animate-pulse rounded bg-ink/20"></span></p>
              <div class="my-1 h-1 rounded-full bg-ink/20"></div>
              <p class="flex items-center gap-2">든 비용 <span class="h-4 w-12 animate-pulse rounded bg-ink/20"></span></p>
            </div>
            <button type="button" data-feature="detect-video" disabled class="vto-btn vto-btn-primary opacity-60">영상감지</button>
          </div>
        </div>
      </div>
    </section>
  {:else if screen === 'error'}
    <section class="stage-pane" aria-label="오류 안내">
      <div role="alert" class="rounded-[14px] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-5">
        <p class="text-base text-accent">화면을 불러오지 못했습니다. 앱이 켜져 있는지 확인하고 다시 불러와 주세요.</p>
        <button type="button" class="vto-btn vto-btn-ghost mt-4" onclick={() => load()}>다시 불러오기</button>
      </div>
    </section>
  {:else if gateNext !== null}
    <section class="stage-pane" aria-label="유튜브 계정 화면">
      <div class="rounded-[14px] border border-[var(--border)] bg-[var(--surface-1)] p-6">
        <h1 class="text-lg font-bold">유튜브 계정 화면</h1>
        <p class="mt-2 text-base text-[var(--ink-2)]">
          처음 유튜브를 열 때는 구글의 로그인 화면이 먼저 뜹니다. 로그인은 구글의 화면에서 하고, 이 앱은 비밀번호를 받지 않습니다.
        </p>
        {#if inApp()}
          <p class="mt-2 text-base text-[var(--ink-2)]">영상 창에 구글의 로그인 화면이 열렸습니다. 로그인하면 그 계정으로 영상이 열립니다.</p>
        {/if}
        <div class="mt-4 flex flex-wrap gap-2">
          {#if !inApp()}
            <a class="vto-btn vto-btn-primary" href={opened} target="_blank" rel="noopener noreferrer">구글 로그인 화면 열기</a>
          {/if}
          {#if gateNext}
            <button type="button" class="vto-btn vto-btn-ghost" onclick={() => open(gateNext)}>유튜브 영상으로 가기</button>
          {/if}
        </div>
      </div>
    </section>
  {:else if opened}
    {#key `${owner}:${opened}`}
      <section class="stage-pane" aria-label="영상 재생">
        <Stage
          bind:this={stageRef}
          url={opened}
          job={openedJob}
          docked={true}
          externalExplainer={railExplainer}
          readerMode={readerState.mode}
          onjob={(j) => (stageJob = j)}
          onplaying={(p) => (playing = p)}
          onoverlay={(s) => (overlayState = s)}
          onmeta={(m) => (stageMeta = m)}
        />

        <!-- Lower Lecture Info & Live Subtitle Script Dock (desktop only) -->
        <section class="lecture-dock" aria-label="강의 자막 흐름">
          <div class="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border)] pb-3">
            <div class="flex min-w-0 items-baseline gap-3">
              <h1 class="truncate text-[18px] font-bold leading-[1.3] text-ink">{stageMeta.title || hostOf(opened) || '강의 영상'}</h1>
              <span class="whitespace-nowrap text-[13px] text-[var(--ink-3)]">
                {hostOf(opened)}{stageMeta.durationMs > 0 ? ` · ${timestamp(stageMeta.durationMs)}` : ''}{overlayState?.ready ? ' · 저장 자막 있음' : ''}
              </span>
            </div>
            <span class="text-[13px] text-[var(--ink-3)]">
              {#if readerState.open}
                {readerState.mode === 'history' ? '저장된 설명 기록 확인 중' : overlayState?.frozenCue ? '일시정지된 자막에서 표현을 고르는 중' : '자막 설명 보는 중'}
              {:else if dockCues.length && overlayState?.canSeek}
                자막을 누르면 해당 구간을 확인합니다
              {:else if !overlayState?.ready}
                자막이 준비되면 이곳에 흐름이 표시됩니다
              {/if}
            </span>
          </div>

          {#if overlayState && dockCues.length}
            <div class="script-grid">
              {#each dockCues as item, index (item.seq)}
                {@const isActive = overlayState.canSeek && (overlayState.frozenCue ?? overlayState.cue)?.seq === item.seq}
                {@const previous = index === 0 && overlayState.scriptIndex >= 0 && !isActive}
                <button
                  type="button"
                  class="cue-card"
                  class:active={isActive}
                  disabled={!overlayState.canSeek}
                  onclick={() => stageRef?.seek(item.start_ms)}
                >
                  <span class="cue-card-head">
                    <span>{timestamp(item.start_ms)}</span>
                    {#if isActive}
                      <span>{readerState.open ? '선택된 자막' : '현재 자막'}</span>
                    {:else if overlayState.canSeek}
                      <span>{previous ? '이전' : '다음'}</span>
                    {/if}
                  </span>
                  <span class="cue-card-text">{item.text_ko}</span>
                </button>
              {/each}
            </div>
          {/if}
        </section>
      </section>

      <aside
        class="study-rail"
        class:drawer-open={readerState.open}
        class:collapsed={readerState.open && !readerState.expanded}
        aria-label="학습 패널"
      >
        <div class="rail-tabs" role="tablist" aria-label="학습 도구">
          <button type="button" class="rail-tab" role="tab" aria-selected={activeTab === 'summary'} onclick={() => switchTab('summary')}>강의 요약</button>
          <button type="button" class="rail-tab" role="tab" aria-selected={activeTab === 'explain'} onclick={() => switchTab('explain')}>설명</button>
          <button type="button" class="rail-tab" role="tab" aria-selected={activeTab === 'history'} onclick={() => switchTab('history')}>기록</button>
        </div>

        {#if overlayState}
          {#key overlayState.readerKey}
            <Explainer
              bind:this={railExplainer}
              host={overlayState.host}
              dock="rail"
              onclosed={() => {
                overlayState?.clearFrozen();
                railTab = 'summary';
              }}
              onstate={(s) => (readerState = s)}
            />
          {/key}
        {/if}

        <div class="rail-body" class:hidden={readerState.open}>
          <div class={activeTab !== 'summary' ? 'md:hidden' : ''}>
            {#if stageJob && (stageJob.stage === 'ready' || playing)}
              {#key stageJob.video_key}
                <Summary videoKey={stageJob.video_key} />
              {/key}
            {:else}
              <div class="flex flex-col gap-[18px] rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)] p-[22px] max-md:p-4">
                <div class="flex items-center justify-between gap-3">
                  <h2 class="text-[20px] font-bold leading-[1.35]">강의 요약</h2>
                </div>
                <p class="text-[16px] leading-[1.72] tracking-[0.02em] text-[var(--ink-2)]">영상감지로 자막이 준비되면 제목과 원문 자막으로 Gemini가 강의를 요약해 드립니다.</p>
                <ul class="m-0 grid list-none gap-3.5 border-t border-[var(--border)] p-0 pt-[18px]">
                  <li class="flex items-center gap-3 text-[15px] leading-[1.6] text-[var(--ink-2)]">
                    <span class="inline-flex shrink-0 items-center justify-center rounded-[6px] border border-[var(--border)] bg-[var(--surface-3)] px-2 py-0.5 text-[12px] font-semibold text-ink">구성</span>
                    <span>한 줄 요약과 핵심 내용 정리</span>
                  </li>
                  <li class="flex items-center gap-3 text-[15px] leading-[1.6] text-[var(--ink-2)]">
                    <span class="inline-flex shrink-0 items-center justify-center rounded-[6px] border border-[var(--border)] bg-[var(--surface-3)] px-2 py-0.5 text-[12px] font-semibold text-ink">주제</span>
                    <span>난이도, 선수 지식, 다음 학습 주제</span>
                  </li>
                </ul>
              </div>
            {/if}
          </div>

          <div class="max-md:hidden" class:hidden={activeTab !== 'explain'}>
            <div class="flex flex-col gap-3 rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)] p-[22px] max-md:p-4">
              <h2 class="text-[20px] font-bold leading-[1.35]">자막 설명</h2>
              <p class="text-[16px] leading-[1.72] tracking-[0.02em] text-[var(--ink-2)]">{inApp() ? '영상 창에서 현재 자막을 선택해 설명을 확인하세요.' : '영상 우상단의 설명 버튼을 누르거나 자막을 끌어 모르는 표현을 선택하면 이 자리에서 바로 설명을 볼 수 있습니다.'}</p>
            </div>
          </div>

          <div class="max-md:hidden" class:hidden={activeTab !== 'history'}>
            <div class="flex flex-col gap-3 rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)] p-[22px] max-md:p-4">
              <h2 class="text-[20px] font-bold leading-[1.35]">설명 기록</h2>
              <p class="text-[16px] leading-[1.72] tracking-[0.02em] text-[var(--ink-2)]">자막이 준비되면 이 영상의 설명 기록을 불러옵니다.</p>
            </div>
          </div>
        </div>
      </aside>
    {/key}
  {:else}
    <section class="stage-pane" aria-label="영상 대기">
      <div class="video-stage mx-auto flex aspect-video w-full items-center justify-center rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-1)] p-6 text-center max-md:rounded-none max-md:border-x-0">
        <p class="text-base text-[var(--ink-2)]">영상 주소를 넣으면 여기에서 열립니다</p>
      </div>
    </section>
    <aside class="study-rail empty-rail" aria-label="학습 패널">
      <div class="rail-body">
        <div class="flex flex-col gap-3 rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)] p-[22px]">
          <h2 class="text-[20px] font-bold leading-[1.35]">학습 패널</h2>
          <p class="text-[15px] leading-[1.7] text-[var(--ink-2)]">강의를 열면 이 자리에서 강의 요약, 자막 표현 설명, 설명 기록을 함께 볼 수 있습니다.</p>
        </div>
      </div>
    </aside>
  {/if}
</main>
</div>

<style>
  .workbench {
    display: grid;
    grid-template-columns: minmax(0, 68fr) minmax(380px, 32fr);
    min-height: calc(100dvh - 52px);
  }
  @media (min-width: 768px) {
    .workbench {
      height: calc(100dvh - 52px);
      min-height: 540px;
    }
  }
  .stage-pane {
    padding: 16px 20px 18px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
    height: 100%;
    overflow-y: auto;
  }
  .lecture-dock {
    width: min(100%, calc(max(180px, 100dvh - max(240px, var(--stage-top, 68px) + 40px)) * 16 / 9));
    margin: 0 auto;
    flex: 1;
    min-height: 0;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    padding: 16px 20px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .script-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
    align-items: stretch;
  }
  .cue-card {
    padding: 12px 14px;
    border-radius: var(--r-md);
    background: var(--surface);
    border: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 6px;
    text-align: left;
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s;
  }
  .cue-card:disabled {
    cursor: default;
  }
  .cue-card:enabled:hover {
    border-color: var(--border-strong);
    background: var(--surface-2);
  }
  .cue-card.active {
    background: var(--primary-soft);
    border-color: var(--primary-border);
  }
  .cue-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    font-weight: 700;
    color: var(--ink-3);
  }
  .cue-card.active .cue-card-head {
    color: var(--primary-text);
  }
  .cue-card-text {
    font-size: 14px;
    line-height: 1.55;
    color: var(--ink-2);
  }
  .cue-card.active .cue-card-text {
    color: var(--ink);
  }

  .study-rail {
    background: var(--surface-1);
    border-left: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .rail-tabs {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    padding: 14px 20px;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
    flex-shrink: 0;
  }
  .rail-tab {
    min-height: 36px;
    border-radius: var(--r-sm);
    border: 1px solid transparent;
    background: transparent;
    color: var(--ink-2);
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s, color 0.15s, border-color 0.15s;
  }
  .rail-tab:hover {
    color: var(--ink);
    background: var(--surface-2);
  }
  .rail-tab[aria-selected="true"] {
    background: var(--primary-soft);
    border-color: var(--primary-border);
    color: var(--ink);
  }
  .rail-body {
    flex: 1;
    padding: 20px 22px 24px;
    display: flex;
    flex-direction: column;
    gap: 18px;
    min-width: 0;
    overflow-y: auto;
  }
  .rail-body.hidden,
  .hidden {
    display: none;
  }

  @media (max-width: 1200px) {
    .script-grid {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 767px) {
    .workbench {
      display: flex;
      flex-direction: column;
      height: auto;
      min-height: auto;
    }
    .stage-pane {
      padding: 0;
      gap: 0;
      height: auto;
      overflow: visible;
    }
    .lecture-dock {
      display: none;
    }
    .empty-rail {
      display: none;
    }
    .study-rail {
      background: transparent;
      border-left: 0;
      margin-top: 14px;
    }
    .rail-tabs {
      display: none;
    }
    .rail-body {
      padding: 0 16px 20px;
      gap: 14px;
      overflow: visible;
    }
    /* Top-right collapsible overlay drawer on mobile when Explainer is open. */
    .study-rail.drawer-open {
      position: relative;
      width: calc(100% - 20px);
      margin: 0 10px 16px auto;
      border: 1px solid var(--primary-border);
      border-top: 2px solid var(--primary);
      border-radius: 0 0 16px 16px;
      background: var(--surface-1);
      box-shadow: 0 16px 36px rgba(0, 0, 0, 0.55);
    }
    .study-rail.drawer-open::before {
      content: '';
      position: absolute;
      top: -7px;
      right: 26px;
      width: 12px;
      height: 12px;
      background: var(--surface-1);
      border-left: 2px solid var(--primary);
      border-top: 2px solid var(--primary);
      transform: rotate(45deg);
    }
    .study-rail.drawer-open.collapsed {
      width: fit-content;
      min-width: 180px;
      margin-right: 10px;
      border-radius: 0 0 12px 12px;
    }
  }
</style>
