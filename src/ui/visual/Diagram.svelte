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
  const scene = $derived(layout(block, index, width || 320, stage ? getComputedStyle(stage).fontFamily : 'sans-serif'));

  function textStyle(t: { fill?: string; weight?: number; size?: number }) {
    const parts: string[] = [];
    if (t.fill) parts.push(`fill:${t.fill}`);
    if (t.weight) parts.push(`font-weight:${t.weight}`);
    if (t.size) parts.push(`font-size:${t.size}px`);
    return parts.length ? parts.join(';') : undefined;
  }
</script>

<figure class="visual-card">
  <figcaption class="visual-head">
    <span class="visual-caption">{block.caption}</span>
    {#if count}<span class="visual-step-badge">단계 {index + 1} / {count}</span>{/if}
  </figcaption>
  <div class="stage" bind:this={stage} bind:clientWidth={width}>
    <svg class="visual-svg" role="img" aria-label={block.caption}
      width={scene.width} height={scene.height} viewBox={`0 0 ${scene.width} ${scene.height}`}>
      {#each scene.paths as p}
        <path d={p.d} fill={p.fill} stroke={p.stroke ?? 'none'} stroke-width={p.width ?? 1} stroke-linejoin="round" />
      {/each}
      {#each scene.groups as item}
        <g class:active={item.active}>
          {#each item.rects ?? [] as r}
            <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={r.rx ?? 0} fill={r.fill}
              fill-opacity={r.fillOpacity ?? 1} stroke={r.stroke ?? 'none'} stroke-width={r.strokeWidth ?? 0} />
          {/each}
          {#each item.circles ?? [] as c}
            <circle cx={c.x} cy={c.y} r={c.r} fill={c.fill} stroke={c.stroke ?? 'none'} stroke-width={c.strokeWidth ?? 0} />
          {/each}
          {#each item.texts as t}
            <text x={t.x} y={t.y} text-anchor={t.anchor ?? 'middle'} class={t.class}
              style={textStyle(t)}>{t.text}</text>
          {/each}
        </g>
      {/each}
      {#each scene.texts as t}
        <text x={t.x} y={t.y} text-anchor={t.anchor ?? 'middle'} class={t.class}
          style={textStyle(t)}>{t.text}</text>
      {/each}
    </svg>
  </div>
  {#if scene.step}
    <div class="visual-controls">
      <span class="visual-note" aria-live="polite">{scene.step.note}</span>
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
  text { font-size: 13px; font-weight: 600; fill: #c5cdd9; }
  .active text { font-weight: 700; fill: #f2f4f7; }
  .edge { font-size: 12px; fill: #c5cdd9; stroke: #161b22; stroke-width: 6px; paint-order: stroke; }
  .value { fill: #9ec0ff; font-variant-numeric: tabular-nums; }
  .cell { font-size: 12px; font-weight: 500; fill: #c5cdd9; }
  .axis { font-size: 11px; font-weight: 500; fill: #9aa4b2; }
  .axis-label { font-size: 12px; font-weight: 600; fill: #c5cdd9; }
  .point { font-size: 11px; font-weight: 500; fill: #c5cdd9; }
  .visual-controls { flex-wrap: wrap; font-size: 14px; gap: 10px; }
  .visual-note { flex: 1 1 210px; }
  .buttons { margin-left: auto; }
  button { border-radius: 9px; min-height: 44px; min-width: 56px; font-weight: 600; cursor: pointer; }
  button:hover:enabled { background: #4f8cff40; }
  button:disabled { opacity: .5; cursor: default; }
  button:focus-visible { outline: 2px solid #9ec0ff; outline-offset: 2px; }
</style>
