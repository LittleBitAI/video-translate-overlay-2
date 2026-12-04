<!-- An envelope-v1 answer: trusted prose rendered as text, never as HTML, with
     any visual blocks rendered by the sandboxed Visual component. A visual is
     never required: prose-only answers render with no worker at all. -->
<script lang="ts">
  import type { AnswerBlock } from './contract';
  import Visual from './Visual.svelte';

  let {
    blocks,
    visualStates = {},
    onvisualstate = () => {},
  }: {
    blocks: AnswerBlock[];
    /** Reader-owned visual state keyed by the block's id (P26 keeps the bounded whole). */
    visualStates?: Record<string, unknown>;
    onvisualstate?: (id: string, state: unknown) => void;
  } = $props();
</script>

<div class="vto-answer" data-feature="explanation-answer">
  {#each blocks as block, index (block.kind === 'visual' ? block.id : `block-${index}`)}
    {#if block.kind === 'prose'}
      <p class="vto-prose">{block.text}</p>
    {:else if block.kind === 'code'}
      <pre class="vto-code" aria-label={`${block.language} 코드`}><code>{block.text}</code></pre>
    {:else if block.kind === 'equation'}
      <p class="vto-equation">{block.text}</p>
    {:else if block.kind === 'visual'}
      <Visual block={block} savedState={visualStates[block.id]} onstate={(state) => onvisualstate(block.id, state)} />
    {/if}
  {/each}
</div>

<style>
  .vto-answer {
    display: flex;
    flex-direction: column;
    gap: 12px;
    color: var(--color-ink, #f2f4f7);
  }
  .vto-prose {
    font-size: 16px;
    line-height: 1.6;
    white-space: pre-wrap;
  }
  .vto-code {
    max-width: 100%;
    overflow-x: auto;
    padding: 16px;
    border: 1px solid color-mix(in srgb, var(--color-ink, #f2f4f7) 15%, transparent);
    border-radius: 8px;
    background: var(--color-surface, #111418);
    color: var(--color-ink, #f2f4f7);
    font-size: 14px;
    line-height: 1.5;
  }
  .vto-equation {
    overflow-x: auto;
    padding: 8px 16px;
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
    font-size: 16px;
    line-height: 1.5;
  }
</style>
