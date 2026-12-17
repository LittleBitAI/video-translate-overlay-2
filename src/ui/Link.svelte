<script lang="ts">
  import type { Snippet } from 'svelte';
  import { go } from './router.svelte';

  // `label` names an icon-only link for assistive technology; a link with text omits it.
  let { href, class: cls = '', current = false, label, children }: { href: string; class?: string; current?: boolean; label?: string; children: Snippet } = $props();

  function follow(e: MouseEvent) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go(href);
  }
</script>

<a {href} class={cls} aria-label={label} aria-current={current ? 'page' : undefined} onclick={follow}>{@render children()}</a>
