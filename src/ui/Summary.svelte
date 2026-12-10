<script lang="ts" module>
  export type Block = { kind: 'heading' | 'paragraph'; text: string } | { kind: 'list'; items: string[] };

  const unescape = (s: string) => s.replace(/\\(.)/g, '$1');

  /** P19's Markdown as blocks of text: the template's `## ` headings, `- ` lists and paragraphs, never HTML. */
  export function blocks(markdown: string): Block[] {
    const out: Block[] = [];
    for (const line of markdown.split('\n')) {
      if (!line.trim()) continue;
      const last = out.at(-1);
      if (line.startsWith('## ')) out.push({ kind: 'heading', text: unescape(line.slice(3)) });
      else if (line.startsWith('- ') && last?.kind === 'list') last.items.push(unescape(line.slice(2)));
      else if (line.startsWith('- ')) out.push({ kind: 'list', items: [unescape(line.slice(2))] });
      else out.push({ kind: 'paragraph', text: unescape(line) });
    }
    return out;
  }
</script>

<script lang="ts">
  // A ready video's summary (P19). The request belongs to the account the
  // screen's API call captures; a reply that comes after this view is gone or
  // has asked again is dropped here, and the backend has stored it anyway, so
  // opening the video again shows it.
  import { onDestroy, onMount } from 'svelte';
  import { request, won } from './api';

  let { videoKey }: { videoKey: string } = $props();

  let look = $state<'checking' | 'none' | 'loading' | 'shown'>('checking');
  let markdown = $state('');
  let cost = $state(0);
  let error = $state('');
  /** What the failed press asked for, so 다시 시도 asks the same. */
  let lastAgain = false;
  let generation = 0;
  let gone = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const PENDING_MS = 1000;
  const path = $derived(`/videos/${encodeURIComponent(videoKey)}/summary`);
  const shown = $derived(blocks(markdown));

  type Section = { heading: string | null; items: Block[] };
  const sections = $derived.by<Section[]>(() => {
    const out: Section[] = [];
    for (const b of shown) {
      if (b.kind === 'heading') out.push({ heading: b.text, items: [] });
      else if (out.length) out[out.length - 1].items.push(b);
      else out.push({ heading: null, items: [b] });
    }
    return out;
  });

  async function read() {
    const mine = ++generation;
    const r = await request('GET', path);
    if (gone || mine !== generation) return;
    // No answer (the app unreachable, or a 5xx): it says nothing about the summary, so the screen keeps
    // what it shows (waiting for a call, or checking) and asks again.
    // ponytail: a fixed one-second retry for as long as reads fail; back off if a long outage matters.
    if (r.status === 0 || r.status >= 500) {
      timer = setTimeout(read, PENDING_MS);
      return;
    }
    // 404: not made yet, or not readable now. 요약 asks, and answers a stored one without a Gemini call.
    const b = r.status === 200 ? (r.body ?? {}) : {};
    const stored = typeof b.markdown === 'string';
    if (stored) {
      markdown = b.markdown;
      cost = b.cost_krw;
    }
    if (b.pending) {
      // A call for this video is out (pressed on a screen since left), even over a stored summary: wait for it here.
      look = 'loading';
      error = '';
      timer = setTimeout(read, PENDING_MS);
      return;
    }
    look = stored ? 'shown' : 'none';
    // Why the last call stored nothing, so a screen that waited for it shows the error and 다시 시도.
    error = b.failure ?? '';
    lastAgain = stored;
  }

  async function summarize(again: boolean) {
    const mine = ++generation;
    const before = look;
    lastAgain = again;
    error = '';
    look = 'loading';
    const r = await request('POST', path, again ? { again: true } : {});
    if (gone || mine !== generation) return;
    if (r.status === 200 && typeof r.body?.markdown === 'string') {
      markdown = r.body.markdown;
      cost = r.body.cost_krw;
      look = 'shown';
      return;
    }
    look = before === 'shown' ? 'shown' : 'none';
    error =
      r.status === 428
        ? '개인키가 없어 요약하지 않았습니다. 설정에서 Gemini 개인키를 넣어 주세요.'
        : (r.body?.message ?? `요약하지 못했습니다 (${r.status}).`);
    // A refused reply was still billed: show the stored summary with what it has cost now.
    const stored = await request('GET', path);
    if (gone || mine !== generation) return;
    if (stored.status === 200 && typeof stored.body?.markdown === 'string') {
      markdown = stored.body.markdown;
      cost = stored.body.cost_krw;
      look = 'shown';
    }
  }

  onMount(read);
  onDestroy(() => {
    gone = true;
    generation++;
    clearTimeout(timer);
  });
</script>

<section data-feature="video-summary" aria-labelledby="summary-heading" aria-busy={look === 'loading' || look === 'checking'} class="flex flex-col gap-[18px]">
  {#if look === 'none' || look === 'loading'}
    <div class="flex flex-col gap-[18px] rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)] p-[22px] max-md:p-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="summary-heading" class="text-[20px] font-bold leading-[1.35] tracking-[0.01em] text-ink">강의 요약</h2>
        <button
          type="button"
          class="vto-btn vto-btn-primary"
          disabled={look === 'loading'}
          onclick={() => summarize(false)}>{look === 'loading' ? '요약하는 중' : '요약'}</button
        >
      </div>
      {#if look === 'loading'}
        <p role="status" class="text-[15px] leading-[1.7] text-[var(--ink-2)]">요약하는 중입니다. 화면을 떠나도 요약은 저장되고, 영상을 다시 열면 보입니다.</p>
      {:else if !error}
        <p class="text-[16px] leading-[1.72] tracking-[0.02em] text-[var(--ink-2)]">제목과 원문 자막으로 Gemini가 요약합니다. 몇 원 정도의 비용이 들고, 영상 비용에 더해집니다.</p>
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
      {/if}
    </div>
  {:else}
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 id="summary-heading" class="text-[20px] font-bold leading-[1.3] text-ink">강의 요약</h2>
      {#if look === 'shown'}
        <button type="button" class="vto-btn vto-btn-ghost" onclick={() => summarize(true)}>다시 요약</button>
      {/if}
    </div>
  {/if}

  {#if error}
    <div role="alert" class="flex flex-col gap-2 rounded-[10px] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3 text-sm">
      <p class="text-accent">{error}</p>
      <button type="button" class="vto-btn vto-btn-ghost self-start" onclick={() => summarize(lastAgain)}>다시 시도</button>
    </div>
  {/if}

  {#if look === 'shown'}
    <article class="flex flex-col gap-[18px]">
      {#each sections as sec, idx (idx)}
        {#if sec.heading === '한 줄 요약'}
          <div class="flex flex-col gap-1.5 rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)] px-[18px] py-4 max-md:p-4">
            <h3 class="text-[13px] font-bold text-[var(--primary-text)]">{sec.heading}</h3>
            {#each sec.items as b, j (j)}
              {#if b.kind === 'paragraph'}
                <p class="text-[16px] font-medium leading-[1.72] tracking-[0.02em] text-ink">{b.text}</p>
              {:else if b.kind === 'list'}
                <ul class="list-disc space-y-1 pl-5 text-[15px] text-ink">
                  {#each b.items as item, k (k)}<li>{item}</li>{/each}
                </ul>
              {/if}
            {/each}
          </div>
        {:else if sec.heading === '핵심 내용'}
          <div class="flex flex-col gap-3">
            <h3 class="text-[15px] font-bold text-ink">{sec.heading}</h3>
            {#each sec.items as b, j (j)}
              {#if b.kind === 'list'}
                <ul class="m-0 flex list-none flex-col gap-3.5 p-0">
                  {#each b.items as item, k (k)}
                    <li class="relative pl-[18px] text-[16px] leading-[1.7] tracking-[0.02em] text-ink before:absolute before:left-0 before:top-[10px] before:size-1.5 before:rounded-full before:bg-primary">{item}</li>
                  {/each}
                </ul>
              {:else if b.kind === 'paragraph'}
                <p class="text-[16px] leading-[1.7] text-ink">{b.text}</p>
              {/if}
            {/each}
          </div>
        {:else if sec.heading === '난이도'}
          <div class="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] px-4 py-2.5">
            <h3 class="text-[13px] font-semibold text-[var(--ink-3)]">{sec.heading}</h3>
            {#each sec.items as b, j (j)}
              {#if b.kind === 'paragraph'}
                <p class="inline-flex items-center rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-[13px] font-bold text-accent">{b.text}</p>
              {:else if b.kind === 'list'}
                <ul class="flex flex-wrap gap-2 list-none p-0 m-0">
                  {#each b.items as item, k (k)}
                    <li class="inline-flex items-center rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-[13px] font-bold text-accent">{item}</li>
                  {/each}
                </ul>
              {/if}
            {/each}
          </div>
        {:else if sec.heading === '다루는 주제' || sec.heading === '먼저 알면 좋은 것' || sec.heading === '다음에 볼 주제'}
          {@const nextTopic = sec.heading === '다음에 볼 주제'}
          <div class="flex flex-col gap-2 border-t border-[var(--border)] pt-3.5">
            <h3 class="text-[13px] font-semibold text-[var(--ink-3)]">{sec.heading}</h3>
            {#each sec.items as b, j (j)}
              {#if b.kind === 'list'}
                <ul class="m-0 flex list-none flex-wrap gap-2 p-0">
                  {#each b.items as item, k (k)}
                    <li class="inline-flex items-center rounded-full border px-3 py-1 text-[14px] font-medium {nextTopic ? 'border-[var(--primary-border)] bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'border-[var(--border-strong)] bg-[var(--surface-2)] text-ink'}">{item}</li>
                  {/each}
                </ul>
              {:else if b.kind === 'paragraph'}
                <p class="text-sm text-[var(--ink-2)]">{b.text}</p>
              {/if}
            {/each}
          </div>
        {:else}
          <div class="flex flex-col gap-2">
            {#if sec.heading}<h3 class="text-[15px] font-bold text-ink">{sec.heading}</h3>{/if}
            {#each sec.items as b, j (j)}
              {#if b.kind === 'list'}
                <ul class="list-disc space-y-1 pl-6 text-ink/90">
                  {#each b.items as item, k (k)}<li>{item}</li>{/each}
                </ul>
              {:else if b.kind === 'paragraph'}
                <p class="text-[15px] leading-[1.65] text-ink/90">{b.text}</p>
              {/if}
            {/each}
          </div>
        {/if}
      {/each}
    </article>
    <p class="mt-1 border-t border-[var(--border)] pt-3 text-[13px] text-[var(--ink-3)]">요약 비용 {won(cost)} · 영상 비용에 포함</p>
  {/if}
</section>
