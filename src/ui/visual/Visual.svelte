<!-- One envelope-v1 visual block: caption, the sandboxed view, and the model's
     fallback text if the program cannot run. The retry button belongs to the
     host, so a wedged guest never takes the surrounding screen with it. -->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { LIMITS, jsonBytes, type VisualBlock } from './contract';
  import { claimSlot, releaseSlot, snapshotVisual, type VisualSlot } from './coordinator';
  import { bindings, controlValue, VisualPainter } from './dom';
  import { VisualRuntime } from './runtime';
  import { labelControls, sanitizeView } from './tree';

  let {
    block,
    active = true,
    savedState = undefined,
    onstate = () => {},
    onactivate = () => {},
  }: {
    block: VisualBlock;
    /** Only one visual in an answer runs; others show a host activation button. */
    active?: boolean;
    /** Reader-owned state restored from P26; bounded and treated as untrusted JSON. */
    savedState?: unknown;
    /** Receives the guest's replacement state after every successful init/update. */
    onstate?: (state: unknown) => void;
    /** The host's request to make this the one running visual. */
    onactivate?: () => void;
  } = $props();

  let look = $state<'loading' | 'ready' | 'failed'>('loading');
  let preempted = $state(false);
  let stage = $state<HTMLDivElement | undefined>();
  let snapshotHost = $state<HTMLDivElement | undefined>();
  let hasSnapshot = $state(false);
  const captionId = `vto-visual-caption-${globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;
  const painter = new VisualPainter();
  let runtime: VisualRuntime | null = null;
  let generation = 0;
  let startedKey = '';
  let running = false;

  function begin() {
    claimSlot(slot);
    stop();
    const mine = ++generation;
    look = 'loading';
    // Props may be Svelte state proxies; the worker needs structured-cloneable data.
    const initial = $state.snapshot(block.initial_state);
    const held = savedState === undefined ? undefined : $state.snapshot(savedState);
    if (jsonBytes(initial) > LIMITS.maxInitialStateBytes) {
      fail();
      return;
    }
    const saved: unknown = held !== undefined && jsonBytes(held) <= LIMITS.maxStateBytes ? held : undefined;
    runtime = new VisualRuntime({
      onResult: (result) => {
        if (mine !== generation) return;
        try {
          const view = labelControls(sanitizeView(result.view), block.caption);
          if (!stage) throw new Error('no stage');
          painter.mount(stage, view);
          try {
            const snapshot = snapshotVisual(stage);
            snapshotHost?.replaceChildren(...snapshot);
            hasSnapshot = true;
          } catch {
            // A snapshot that cannot be copied leaves the live view usable.
          }
          look = 'ready';
        } catch {
          fail();
          return;
        }
        try {
          onstate(result.state);
        } catch {
          // The reader's storage is outside the sandbox; its failure must not
          // hide a visual that rendered correctly.
        }
      },
      onFailure: () => {
        if (mine === generation) fail();
      },
    });
    runtime.init(block.program, initial, saved);
  }

  function fail() {
    painter.clear();
    stage?.replaceChildren();
    snapshotHost?.replaceChildren();
    hasSnapshot = false;
    look = 'failed';
    runtime?.dispose();
    runtime = null;
  }

  function stop() {
    generation++;
    runtime?.dispose();
    runtime = null;
    painter.clear();
    stage?.replaceChildren();
  }

  // Another answer or visual claimed the one worker slot: this visual stops
  // and waits behind its host activation button.
  const slot: VisualSlot = {
    preempt() {
      preempted = true;
      running = false;
      stop();
      look = 'loading';
    },
  };

  function activate() {
    preempted = false;
    onactivate();
  }

  // At most one running visual in the app: becoming inactive disposes the
  // worker, and a different program in the slot restarts with the reader's
  // state.
  $effect(() => {
    const key = `${block.id}\u0000${block.program}`;
    if (active && !preempted) {
      if (!running || key !== startedKey) {
        startedKey = key;
        running = true;
        begin();
      }
    } else if (running) {
      running = false;
      stop();
      releaseSlot(slot);
      // The sanitized snapshot of the last painted view stays visible while
      // another visual owns the one worker.
      look = hasSnapshot ? 'ready' : 'loading';
    }
  });

  onDestroy(() => {
    releaseSlot(slot);
    stop();
  });

  function onControl(event: Event) {
    if (!active || preempted || look !== 'ready' || !runtime) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    // Only a control this renderer created, with this event bound, emits a
    // guest event. A click on a button's own child counts as the button's
    // click; anything else (the root, a plain node) is ignored, so a forged
    // event cannot choose a name or a value.
    let control: Element | null = target;
    let binding: string | undefined;
    while (control && control !== stage) {
      binding = bindings.get(control)?.[event.type];
      if (binding) break;
      control = control.parentElement;
    }
    if (!control || !binding) return;
    const value = controlValue(control);
    if (value === undefined) return;
    // A live typing or slider value may replace its queued predecessor; a
    // click or checkbox toggle is discrete and stays in order.
    const coalesce = event.type === 'input' && control instanceof HTMLInputElement && control.type !== 'checkbox';
    runtime.update({ name: binding, value }, coalesce);
  }
</script>

<figure class="vto-visual" aria-labelledby={captionId} data-visual-id={block.id}>
  <figcaption id={captionId}>{block.caption}</figcaption>
  <!-- The sanitized static drawing of the last initialized view: visible
       whenever this visual is not the one holding the live worker. -->
  <div
    bind:this={snapshotHost}
    class="vto-visual-snapshot"
    aria-hidden="true"
    inert
    hidden={!hasSnapshot || (active && !preempted)}
  ></div>
  {#if !active || preempted}
    {#if !hasSnapshot}<p class="vto-visual-idle">그림은 한 번에 하나씩 실행합니다.</p>{/if}
    <button type="button" class="vto-visual-activate" onclick={activate}>그림 보기</button>
  {:else if look === 'loading'}
    <p role="status" class="vto-visual-status">시각 자료를 준비하는 중입니다.</p>
  {:else if look === 'failed'}
    <p class="vto-visual-fallback">{block.fallback}</p>
    <button type="button" class="vto-visual-retry" onclick={begin}>다시 시도</button>
  {/if}
  <div
    bind:this={stage}
    class="vto-visual-stage"
    hidden={!active || preempted}
    aria-hidden={active && !preempted && look === 'ready' ? undefined : 'true'}
    onclick={onControl}
    oninput={onControl}
    onchange={onControl}
  ></div>
</figure>

<style>
  .vto-visual {
    margin: 0;
    padding: 18px 20px;
    border: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    border-radius: 14px;
    background: var(--surface, #111418);
    color: var(--ink, #f2f4f7);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  figcaption {
    font-size: 14px;
    font-weight: 700;
    line-height: 1.4;
    color: var(--ink-2, #c5cdd9);
  }
  .vto-visual-status,
  .vto-visual-idle {
    margin: 0;
    font-size: 14px;
    color: var(--ink-2, #c5cdd9);
  }
  .vto-visual-fallback {
    margin: 0;
    font-size: 15px;
    line-height: 1.6;
    white-space: pre-wrap;
  }
  .vto-visual-retry,
  .vto-visual-activate {
    align-self: flex-start;
    min-height: 44px;
    padding: 8px 16px;
    border: 1px solid var(--primary-border, rgba(79, 140, 255, 0.50));
    border-radius: 10px;
    background: var(--primary-soft, rgba(79, 140, 255, 0.16));
    color: var(--primary-text, #9ec0ff);
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }
  .vto-visual-snapshot {
    pointer-events: none;
    user-select: none;
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    contain: layout paint;
    opacity: 0.94;
  }
  .vto-visual-snapshot[hidden] {
    display: none;
  }
  .vto-visual-stage {
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    contain: layout paint;
    animation: vto-visual-in 160ms ease-out;
  }
  .vto-visual-stage[hidden] {
    display: none;
  }
  @keyframes vto-visual-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .vto-visual-stage {
      animation: none;
    }
  }
  .vto-visual :global(button) {
    min-height: 44px;
    padding: 8px 16px;
    border: 1px solid var(--primary-border, rgba(79, 140, 255, 0.50));
    border-radius: 10px;
    background: var(--primary-soft, rgba(79, 140, 255, 0.16));
    color: var(--primary-text, #9ec0ff);
    font: inherit;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }
  .vto-visual :global(button:hover:not(:disabled)) {
    background: rgba(79, 140, 255, 0.24);
  }
  .vto-visual :global(button:disabled) {
    opacity: 0.55;
    cursor: default;
  }
  .vto-visual :global(input) {
    color: var(--ink, #f2f4f7);
    font: inherit;
    accent-color: var(--primary, #4f8cff);
  }
  .vto-visual :global(input[type='range']) {
    min-height: 44px;
    width: 100%;
  }
  .vto-visual :global(input[type='checkbox']) {
    min-width: 44px;
    min-height: 44px;
  }
  .vto-visual :global(input[type='text']),
  .vto-visual :global(input[type='number']) {
    box-sizing: border-box;
    min-height: 44px;
    max-width: 100%;
    padding: 8px 12px;
    border: 1px solid var(--border-strong, rgba(242, 244, 247, 0.24));
    border-radius: 10px;
    background: var(--surface-1, #161b22);
  }
</style>
