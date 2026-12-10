<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { request, won } from './api';
  import { go } from './router.svelte';
  import Thumb from './Thumb.svelte';

  type Card = {
    video_id: string; title: string; channel: string; subscribers: number;
    duration_seconds: number; grade: string; reason: string; builds_on_title: string;
    evidence_quote: string; credential: { note: string; url: string } | null;
  };
  type Last = { summarized: number; left_out: number; cost_krw: number; cards?: Card[]; failure?: string; previous?: { cards: Card[] } };
  type Snapshot = { pending: boolean; guidance: string | null; summarized: number; left_out: number; last: Last | null };

  let { playlistId, owner, locked, onadded, oncount }: {
    playlistId: string; owner?: number; locked: boolean; onadded: () => void; oncount?: (count: number) => void;
  } = $props();
  let snapshot = $state<Snapshot>();
  let running = $state(false);
  let error = $state('');
  let failedAction = $state<'read'|'run'>();
  let pendingCard = $state('');
  let cardError = $state('');
  let sequence = 0;
  let accountTicket: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const endpoint = '/library/recommendations';
  const ids = () => ({ playlist_id: playlistId, account_generation: accountTicket });
  const url = (id: string) => 'https://www.youtube.com/watch?v=' + encodeURIComponent(id);

  function formatDuration(sec: number) {
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  $effect(() => {
    const cards = snapshot?.last?.cards ?? snapshot?.last?.previous?.cards;
    oncount?.(cards?.length ?? 0);
  });

  async function load() {
    clearTimeout(timer);
    const mine = ++sequence;
    const r = await request('GET', endpoint, ids());
    if (mine !== sequence) return;
    if (r.status === 200) {
      snapshot = r.body;
      running = r.body.pending;
      error = '';
      failedAction = undefined;
    } else {
      error = r.body?.message ?? '추천을 불러오지 못했습니다.';
      failedAction = 'read';
    }
    if (running) timer = setTimeout(load, 1000);
  }

  async function start() {
    if (!snapshot || snapshot.guidance || running || locked) return;
    const mine = ++sequence;
    running = true;
    error = '';
    failedAction = undefined;
    cardError = '';
    const r = await request('POST', endpoint, { ...ids(), recommendation_action: 'run' });
    if (mine !== sequence) return;
    if (r.status !== 200 && r.body?.error !== 'recommendation_pending') {
      running = false;
      error = r.body?.message ?? '추천을 만들지 못했습니다.';
      failedAction = 'run';
      return;
    }
    await load();
  }

  async function act(card: Card, action: 'add'|'dismiss') {
    if (pendingCard || running || locked) return;
    const mine = ++sequence;
    pendingCard = card.video_id;
    cardError = '';
    const r = action === 'add'
      ? await request('POST', '/library/data', {
          ...ids(), action: 'add_entry', page_url: url(card.video_id), title: card.title,
        })
      : await request('POST', endpoint, { ...ids(), recommendation_action: 'dismiss', video_id: card.video_id });
    if (mine !== sequence) return;
    pendingCard = '';
    if (r.status !== 200) {
      cardError = r.body?.message ?? '변경하지 못했습니다. 다시 시도해 주세요.';
      return;
    }
    if (action === 'add') onadded();
    await load();
  }

  onMount(() => { accountTicket = owner; load(); });
  onDestroy(() => { sequence++; clearTimeout(timer); });
</script>

<section id="rec-block" class="rec-section" aria-label="재생목록 추천" data-feature="playlist-recommendations" aria-busy={running}>
  <div class="rec-header">
    <div class="rec-title-group">
      {#if !running && snapshot?.last && (snapshot.last.cards ?? snapshot.last.previous?.cards)}
        {@const last = snapshot.last}
        {@const cards = last.cards ?? last.previous?.cards ?? []}
        <h3 class="rec-title">{last.failure ? '이전 ' : ''}추천 영상 {cards.length}개</h3>
        <p class="rec-cost">요약 사용 {last.summarized}개 · 요약 없음 {last.left_out}개 · 추천 비용 {won(last.cost_krw)} (응답에 보고된 검색어 기준 추정)</p>
      {:else}
        <h3 class="rec-title">재생목록 추천</h3>
      {/if}
    </div>
    <button type="button" class="vto-btn vto-btn-tinted" disabled={!snapshot || !!snapshot.guidance || running || locked || !!pendingCard} onclick={start}>
      {running ? '추천하는 중' : '추천'}
    </button>
  </div>

  {#if snapshot?.guidance}
    <p class="min-w-0 text-sm text-[var(--ink-2)]">
      {snapshot.guidance}
      {#if snapshot.guidance.startsWith('설정에서')}
        <a href="/preferences" class="inline-flex min-h-11 items-center px-2 font-semibold text-[var(--primary-text)] underline underline-offset-4" onclick={e => { e.preventDefault(); go('/preferences'); }}>설정 열기</a>
      {/if}
    </p>
  {/if}

  {#if running}
    <p role="status" class="rounded-[12px] border border-[var(--border)] bg-[var(--surface-1)] p-4 text-sm text-[var(--ink-2)]">강의 요약으로 관련 영상을 찾고 있습니다. 다른 화면을 열어도 추천은 계속됩니다.</p>
  {:else if error || snapshot?.last?.failure}
    <div class="flex flex-wrap items-center gap-3 rounded-[12px] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3.5" role="alert">
      <p class="min-w-0 flex-1 text-sm text-accent">{error || snapshot?.last?.failure}</p>
      <button type="button" class="vto-btn vto-btn-ghost" disabled={locked || (failedAction !== 'read' && !!snapshot?.guidance)} onclick={() => failedAction === 'read' ? load() : start()}>다시 시도</button>
    </div>
  {/if}

  {#if !running && snapshot?.last}
    {@const last = snapshot.last}
    {@const cards = last.cards ?? last.previous?.cards}
    {#if cards && (!last.failure || cards.length)}
      {#if !cards.length}
        <p class="text-sm text-[var(--ink-2)]">조건을 통과한 새 영상이 없습니다.</p>
      {/if}
      {#if cardError}<p role="alert" class="text-sm text-accent">{cardError}</p>{/if}
      <ul class="rec-grid">
        {#each cards as card (card.video_id)}
          <li class="rec-card">
            <a class="rec-thumb-link" href={url(card.video_id)} target="_blank" rel="noopener noreferrer" aria-hidden="true" tabindex="-1">
              <Thumb videoKey={card.video_id} pageUrl={url(card.video_id)} />
              <span class="rec-grade-overlay" class:grade-a={card.grade === 'A'}>{card.grade} 등급</span>
              <span class="duration-badge">{formatDuration(card.duration_seconds)}</span>
            </a>
            <div class="rec-body">
              <div class="rec-card-top">
                <a href={url(card.video_id)} target="_blank" rel="noopener noreferrer" class="rec-link">{card.title}</a>
              </div>
              <p class="rec-channel">{card.channel} · 구독자 {card.subscribers.toLocaleString('ko-KR')}명 · {Math.floor(card.duration_seconds / 60)}분 · {card.grade} 등급</p>
              <p class="rec-reason">{card.reason}</p>
              <div class="rec-meta-lines">
                <p class="rec-builds">이어 보기 · {card.builds_on_title}</p>
                {#if card.evidence_quote}
                  <blockquote class="m-0 border-l-2 border-[var(--border-strong)] pl-3 text-[13px] leading-[1.55] text-[var(--ink-3)]">{card.evidence_quote}</blockquote>
                {/if}
                <p class="rec-cred">
                  {#if card.credential}
                    <span>{card.credential.note}</span>
                    <a class="cred-link" href={card.credential.url} target="_blank" rel="noopener noreferrer">출처</a>
                  {:else}
                    <span class="rec-cred-muted">강연자 자격 미확인</span>
                  {/if}
                </p>
              </div>
              <div class="rec-actions">
                <button type="button" class="vto-btn vto-btn-tinted" disabled={locked || !!pendingCard} onclick={() => act(card, 'add')}>재생목록에 추가</button>
                <button type="button" class="vto-btn vto-btn-ghost" disabled={locked || !!pendingCard} onclick={() => act(card, 'dismiss')}>숨기기</button>
              </div>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

<style>
  .rec-section {
    display: flex;
    flex-direction: column;
    gap: 20px;
    padding-top: 20px;
    border-top: 1px solid var(--border);
  }
  .rec-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
  }
  .rec-title-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .rec-title {
    margin: 0;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: 0.01em;
    color: var(--ink);
  }
  .rec-cost {
    margin: 0;
    font-size: 14px;
    color: var(--ink-2);
    line-height: 1.6;
  }
  .rec-grid {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 24px 26px;
  }
  .rec-card {
    background: var(--surface-1);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-xl);
    padding: 18px 20px;
    display: grid;
    grid-template-columns: 248px minmax(0, 1fr);
    gap: 20px;
    align-items: start;
    min-width: 0;
    transition: border-color 0.16s, background 0.16s;
  }
  .rec-card:hover {
    border-color: var(--primary-border);
    background: var(--surface-2);
  }
  .rec-thumb-link {
    position: relative;
    display: block;
    width: 100%;
    text-decoration: none;
  }
  .rec-grade-overlay {
    position: absolute;
    left: 8px;
    top: 8px;
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 700;
    background: rgba(17, 20, 24, 0.90);
    border: 1px solid var(--border-strong);
    color: var(--ink);
  }
  .rec-grade-overlay.grade-a {
    background: rgba(17, 20, 24, 0.92);
    border-color: var(--accent-border);
    color: var(--accent);
  }
  .duration-badge {
    position: absolute;
    right: 7px;
    bottom: 7px;
    padding: 2px 7px;
    border-radius: 5px;
    background: rgba(12, 16, 22, 0.92);
    border: 1px solid rgba(242, 244, 247, 0.14);
    font-size: 12px;
    font-weight: 700;
    color: var(--ink);
  }
  .rec-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    height: 100%;
  }
  .rec-card-top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
  }
  .rec-link {
    font-size: 18px;
    font-weight: 700;
    line-height: 1.42;
    letter-spacing: 0.015em;
    color: var(--ink);
    text-decoration: none;
    overflow-wrap: break-word;
  }
  .rec-link:hover {
    color: var(--primary-text);
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  .rec-channel {
    margin: 0;
    font-size: 14px;
    line-height: 1.55;
    color: var(--ink-2);
  }
  .rec-reason {
    margin: 0;
    font-size: 15px;
    line-height: 1.7;
    letter-spacing: 0.02em;
    color: var(--ink);
  }
  .rec-meta-lines {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 4px;
  }
  .rec-builds {
    margin: 0;
    font-size: 13px;
    line-height: 1.55;
    color: var(--primary-text);
    font-weight: 600;
  }
  .rec-cred {
    margin: 0;
    font-size: 13px;
    line-height: 1.6;
    color: var(--ink-2);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .rec-cred-muted {
    color: var(--ink-3);
  }
  .cred-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: var(--primary-text);
    font-weight: 700;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .rec-actions {
    margin-top: auto;
    padding-top: 10px;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }

  @media (max-width: 1440px) {
    .rec-grid {
      grid-template-columns: 1fr;
    }
    .rec-card {
      grid-template-columns: 280px minmax(0, 1fr);
    }
  }
  @media (max-width: 767px) {
    .rec-grid {
      grid-template-columns: 1fr;
      gap: 18px;
    }
    .rec-card {
      grid-template-columns: 1fr;
      padding: 16px;
      gap: 14px;
    }
    .rec-actions {
      display: grid;
      grid-template-columns: 1.4fr 1fr;
    }
    .rec-actions :global(.vto-btn) {
      width: 100%;
    }
  }
</style>
