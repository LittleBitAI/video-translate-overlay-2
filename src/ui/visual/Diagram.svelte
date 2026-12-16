<script lang="ts">
  import type { DiagramBlock } from './contract';
  import { layout } from './diagram';

  let { block, savedState, onstate }: {
    block: DiagramBlock;
    savedState: unknown;
    onstate: (state: { step: number }) => void;
  } = $props();

  let stage: HTMLDivElement;
  let width = $state(0);
  const count = $derived(block.steps?.length ?? 0);
  const index = $derived.by(() => {
    const step = (savedState as { step?: unknown } | null)?.step;
    return typeof step === 'number' && Number.isInteger(step) && step >= 0 && step < count ? step : 0;
  });
  const graph = $derived(layout(block, index, width || 320, stage ? getComputedStyle(stage).fontFamily : 'sans-serif'));
</script>

<figure class="visual-card">
  <figcaption class="visual-head">
    <span class="visual-caption">{block.caption}</span>
    {#if count}<span class="visual-step-badge">단계 {index + 1} / {count}</span>{/if}
  </figcaption>
  <div class="stage" bind:this={stage} bind:clientWidth={width}>
    <svg class="visual-svg" role="img" aria-label={block.caption}
      width={graph.width} height={graph.height} viewBox={`0 0 ${graph.width} ${graph.height}`}>
      {#each graph.routes as r}
        <path d={r.d} fill="none" stroke={r.color} stroke-width="1.7" stroke-linejoin="round" />
        <path d={r.arrow} fill={r.color} />
      {/each}
      {#each graph.routes as r}
        {#if r.label}<text class="edge" x={r.x} y={r.y + 4}>{r.label}</text>{/if}
      {/each}
      {#each graph.items as item}
        <g transform={`translate(${item.x} ${item.y})`} class:active={item.active}>
          <rect x={-item.w/2} width={item.w} height={item.h} rx="8"
            fill={item.active ? item.color : '#1d242e'} fill-opacity={item.active ? 0.18 : 1}
            stroke={item.color} stroke-width={item.active ? 2 : 1.2} />
          {#each item.lines as line, j}
            <text y={22 + j * 18} fill={item.color === '#ffd24a' ? item.color : item.active ? '#f2f4f7' : '#c5cdd9'}>{line}</text>
          {/each}
          {#each item.values as value, j}
            <text class="value" y={22 + (item.lines.length + j) * 18}>{value}</text>
          {/each}
          {#if block.layout === 'bars'}
            <rect x={10-item.w/2} y={item.h-16} width={item.w-20} height="7" rx="3.5" fill="#10141a" />
            <rect class="bar" x={10-item.w/2} y={item.h-16} width={(item.w-20)*item.fraction} height="7" rx="3.5" fill={item.color} />
          {/if}
        </g>
      {/each}
    </svg>
  </div>
  {#if graph.step}
    <div class="visual-controls">
      <span class="visual-note" aria-live="polite">{graph.step.note}</span>
      {#if count > 1}
        <div class="buttons">
          <button type="button" disabled={index === 0} aria-label="이전 단계" onclick={() => onstate({ step: index - 1 })}>이전</button>
          <button type="button" disabled={index === count - 1} aria-label="다음 단계" onclick={() => onstate({ step: index + 1 })}>다음</button>
        </div>
      {/if}
    </div>
  {/if}
</figure>

<style>
  .visual-card {
    margin: 0; min-width: 0; background: #111418; color: #c5cdd9;
    border: 1px solid var(--border-strong, #39414c); border-radius: 14px;
    display: flex; flex-direction: column; padding: 14px; gap: 12px;
    overflow-wrap: anywhere; word-break: keep-all; line-height: 1.55;
  }
  .visual-head, .visual-controls, .buttons { display: flex; align-items: center; gap: 8px; justify-content: space-between; }
  .visual-head { font-size: 13px; font-weight: 700; }
  .visual-step-badge, button {
    flex: none; background: #4f8cff29; color: #9ec0ff; border: 1px solid #4f8cff80;
    padding: 2px 10px; border-radius: 999px;
  }
  .stage { overflow-x: auto; border: 1px solid #f2f4f721; border-radius: 8px; background: #161b22; }
  .visual-svg { display: block; max-width: none; letter-spacing: normal; font: inherit; }
  text { text-anchor: middle; font-size: 13px; font-weight: 600; }
  .active text { font-weight: 700; }
  .edge { font-size: 12px; fill: #c5cdd9; stroke: #161b22; stroke-width: 6px; paint-order: stroke; }
  .value { fill: #9ec0ff; font-variant-numeric: tabular-nums; }
  .visual-controls { flex-wrap: wrap; font-size: 14px; gap: 10px; }
  .visual-note { flex: 1 1 210px; }
  .buttons { margin-left: auto; }
  button { border-radius: 9px; min-height: 44px; min-width: 56px; font-weight: 600; cursor: pointer; }
  button:hover:enabled { background: #4f8cff40; }
  button:disabled { opacity: .5; cursor: default; }
  button:focus-visible { outline: 2px solid #9ec0ff; outline-offset: 2px; }
</style>
