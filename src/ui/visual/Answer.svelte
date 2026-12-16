<!-- An envelope-v1 answer: trusted prose rendered as text, never as HTML, with
     any visual blocks rendered by the sandboxed Visual component. One visual
     runs at a time; activating another disposes the previous worker and the
     answer keeps each visual's bounded state so switching back restores it. -->
<script lang="ts">
  import { untrack } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import type { AnswerBlock, VisualBlock } from './contract';
  import Visual from './Visual.svelte';
  import Diagram from './Diagram.svelte';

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

  // Bounded interaction state stays with the answer, so moving between visuals
  // restores the view without a model or network call. A Map lookup reads only
  // entries this answer holds: a valid id such as `constructor` cannot resolve
  // to an inherited object property.
  let states = new SvelteMap<string, unknown>(untrack(() => Object.entries(visualStates)));
  const first = untrack(() => blocks.find((block): block is VisualBlock => block.kind === 'visual')?.id ?? null);
  let activeId = $state<string | null>(first);

  $effect(() => {
    const ids = blocks.filter((block): block is VisualBlock => block.kind === 'visual').map((block) => block.id);
    if (activeId !== null && ids.includes(activeId)) return;
    activeId = ids[0] ?? null;
  });

  function activated(id: string) {
    activeId = id;
  }

  function reported(id: string, state: unknown) {
    states.set(id, state);
    onvisualstate(id, state);
  }

  function prose(text: string) {
    const parts: { tag: string; lines: string[] }[] = [];
    let group: (typeof parts)[number] | undefined;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) {
        group = undefined;
        continue;
      }
      const heading = /^(#{1,6})\s+(.+)$/.exec(line);
      if (heading) {
        parts.push({ tag: 'h' + Math.min(6, heading[1].length + 2), lines: [heading[2]] });
        group = undefined;
        continue;
      }
      const item = /^(?:[-*+]|(\d+)[.)])\s+(.+)$/.exec(line);
      const tag = item ? (item[1] ? 'ol' : 'ul') : 'p';
      if (group?.tag !== tag) {
        group = { tag, lines: [] };
        parts.push(group);
      }
      group.lines.push(item ? item[2] : line);
    }
    return parts;
  }
</script>

{#snippet inline(text: string)}
  {#each text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/) as part, i}
    {#if i % 2 === 0}
      {part}
    {:else if part.startsWith('`')}
      <code>{part.slice(1, -1)}</code>
    {:else}
      <strong>{part.slice(2, -2)}</strong>
    {/if}
  {/each}
{/snippet}

<div class="vto-answer" data-feature="explanation-answer">
  {#each blocks as block, index (block.kind === 'visual' ? `visual:${block.id}` : `block:${index}`)}
    {#if block.kind === 'prose'}
      <div class="vto-prose">
        {#each prose(block.text) as part}
          <svelte:element this={part.tag}>
            {#if part.tag === 'ul' || part.tag === 'ol'}
              {#each part.lines as line}
                <li>{@render inline(line)}</li>
              {/each}
            {:else}
              {@render inline(part.lines.join(' '))}
            {/if}
          </svelte:element>
        {/each}
      </div>
    {:else if block.kind === 'code'}
      <pre class="vto-code" aria-label={`${block.language} 코드`}><code>{block.text}</code></pre>
    {:else if block.kind === 'equation'}
      <p class="vto-equation">{block.text}</p>
    {:else if block.kind === 'diagram'}
      <Diagram {block} savedState={states.get(block.id)} onstate={(state) => reported(block.id, state)} />
    {:else if block.kind === 'visual'}
      <Visual
        block={block}
        active={activeId === block.id}
        savedState={states.get(block.id)}
        onactivate={() => activated(block.id)}
        onstate={(state) => reported(block.id, state)}
      />
    {/if}
  {/each}
</div>

<style>
  .vto-answer {
    display: flex;
    flex-direction: column;
    gap: 16px;
    color: var(--ink, #f2f4f7);
  }
  @font-face {
    font-family: 'Pretendard Prose';
    src: url('./fonts/Pretendard-Regular.subset.woff2') format('woff2');
    font-weight: 400;
    font-display: swap;
  }
  @font-face {
    font-family: 'Pretendard Prose';
    src: url('./fonts/Pretendard-Bold.subset.woff2') format('woff2');
    font-weight: 700;
    font-display: swap;
  }
  .vto-prose {
    display: grid;
    gap: 16px;
    font-family: 'Pretendard Prose', var(--font-sans, sans-serif);
    font-size: 16px;
    line-height: 1.9;
    letter-spacing: 0.035em;
    overflow-wrap: anywhere;
    word-break: keep-all;
    text-wrap: pretty;
  }
  .vto-prose > :global(*) {
    margin: 0;
  }
  .vto-prose :global(:is(h3, h4, h5, h6)) {
    font-size: 19px;
    font-weight: 700;
    line-height: 1.5;
  }
  .vto-prose :global(ul), .vto-prose :global(ol) {
    padding-inline-start: 24px;
    list-style: revert;
  }
  .vto-prose li + li {
    margin-top: 6px;
  }
  .vto-prose strong {
    font-weight: 700;
  }
  .vto-prose code {
    padding: 2px 4px;
    background: var(--surface-3, #252e3b);
    color: var(--primary-text, #9ec0ff);
    font-size: 15px;
  }
  .vto-code {
    max-width: 100%;
    overflow-x: auto;
    padding: 16px;
    border: 1px solid var(--border, rgba(242, 244, 247, 0.13));
    border-radius: 10px;
    background: var(--surface, #111418);
    color: var(--ink, #f2f4f7);
    font-size: 14px;
    line-height: 1.55;
  }
  .vto-equation {
    overflow-x: auto;
    padding: 10px 16px;
    border-radius: 10px;
    background: var(--surface, #111418);
    border: 1px solid var(--border, rgba(242, 244, 247, 0.13));
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
    font-size: 16px;
    line-height: 1.55;
  }
</style>
