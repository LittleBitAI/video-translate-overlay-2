<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { request, won } from './api';
  import { go } from './router.svelte';

  type Card = {
    video_id: string; title: string; channel: string; subscribers: number;
    duration_seconds: number; grade: string; reason: string; builds_on_title: string;
    evidence_quote: string; credential: { note: string; url: string } | null;
  };
  type Last = { summarized: number; left_out: number; cost_krw: number; cards?: Card[]; failure?: string; previous?: { cards: Card[] } };
  type Snapshot = { pending: boolean; guidance: string | null; summarized: number; left_out: number; last: Last | null };

  let { playlistId, owner, locked, onadded }: {
    playlistId: string; owner?: number; locked: boolean; onadded: () => void;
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
  const button = 'min-h-11 rounded-lg border border-ink/30 px-4 py-2 text-base disabled:opacity-50';
  const ids = () => ({ playlist_id: playlistId, account_generation: accountTicket });
  const url = (id: string) => 'https://www.youtube.com/watch?v=' + encodeURIComponent(id);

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

<section class="mb-4 space-y-3" aria-label="재생목록 추천" data-feature="playlist-recommendations" aria-busy={running}>
  <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
    <button type="button" class="{button} border-primary/60 text-primary font-semibold" disabled={!snapshot || !!snapshot.guidance || running || locked || !!pendingCard} onclick={start}>
      {running ? '추천하는 중' : '추천'}
    </button>
    {#if snapshot?.guidance}
      <p class="min-w-0 text-sm text-ink/70">
        {snapshot.guidance}
        {#if snapshot.guidance.startsWith('설정에서')}
          <a href="/preferences" class="inline-flex min-h-11 items-center px-2 text-primary underline" onclick={e => { e.preventDefault(); go('/preferences'); }}>설정 열기</a>
        {/if}
      </p>
    {/if}
  </div>

  {#if running}
    <p role="status" class="text-sm text-ink/70">강의 요약으로 관련 영상을 찾고 있습니다. 다른 화면을 열어도 추천은 계속됩니다.</p>
  {:else if error || snapshot?.last?.failure}
    <div class="flex flex-wrap items-center gap-3 rounded-lg border border-accent/60 p-3" role="alert">
      <p class="min-w-0 flex-1 text-sm text-accent">{error || snapshot?.last?.failure}</p>
      <button type="button" class={button} disabled={locked || (failedAction !== 'read' && !!snapshot?.guidance)} onclick={() => failedAction === 'read' ? load() : start()}>다시 시도</button>
    </div>
  {/if}

  {#if !running && snapshot?.last}
    {@const last = snapshot.last}
    {@const cards = last.cards ?? last.previous?.cards}
    <p class="text-sm text-ink/70">요약 사용 {last.summarized}개 · 요약 없음 {last.left_out}개 · 추천 비용 {won(last.cost_krw)} (응답에 보고된 검색어 기준 추정)</p>
    {#if cards && (!last.failure || cards.length)}
      <h3 class="text-lg font-semibold">{last.failure ? '이전 ' : ''}추천 영상 {cards.length}개</h3>
      {#if !cards.length}
        <p class="text-sm text-ink/70">조건을 통과한 새 영상이 없습니다.</p>
      {/if}
      {#if cardError}<p role="alert" class="text-sm text-accent">{cardError}</p>{/if}
      <ul class="grid grid-cols-1 gap-3 xl:grid-cols-2">
        {#each cards as card (card.video_id)}
          <li class="flex min-w-0 flex-col gap-2 rounded-lg border border-ink/25 p-4">
            <a href={url(card.video_id)} target="_blank" rel="noopener noreferrer" class="break-words font-semibold text-primary underline">{card.title}</a>
            <p class="break-words text-sm text-ink/70">{card.channel} · 구독자 {card.subscribers.toLocaleString('ko-KR')}명 · {Math.floor(card.duration_seconds / 60)}분 · {card.grade} 등급</p>
            <p class="break-words text-base">{card.reason}</p>
            <p class="break-words text-sm text-ink/70">이어 보기 · {card.builds_on_title}</p>
            <blockquote class="break-words border-l-2 border-ink/25 pl-3 text-sm text-ink/70">{card.evidence_quote}</blockquote>
            <p class="break-words text-sm">
              {#if card.credential}
                {card.credential.note} <a class="inline-flex min-h-11 items-center text-primary underline" href={card.credential.url} target="_blank" rel="noopener noreferrer">출처</a>
              {:else}
                <span class="text-ink/70">강연자 자격 미확인</span>
              {/if}
            </p>
            <div class="mt-auto flex flex-wrap gap-2">
              <button type="button" class={button} disabled={locked || !!pendingCard} onclick={() => act(card, 'add')}>재생목록에 추가</button>
              <button type="button" class={button} disabled={locked || !!pendingCard} onclick={() => act(card, 'dismiss')}>숨기기</button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>
