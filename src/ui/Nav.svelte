<!-- The shared menu: from 768 px 영상 and 보관함 are tabs at the left of the top bar and
     설정 is a gear link at its far right; below 768 px all three are bottom tabs. A screen's
     own top-bar content (the address field on `/`) goes in `children`. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Link from './Link.svelte';
  import { router } from './router.svelte';

  let { children }: { children?: Snippet } = $props();
  const tabs = [['/', '영상'], ['/library', '보관함']] as const;
  const settingsActive = $derived(router.path === '/preferences');
</script>

<header data-app-header class="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)] {children ? 'max-md:px-4 max-md:py-2' : 'max-md:h-0 max-md:border-0 max-md:p-0'}">
  <div class="flex items-center gap-4 md:min-h-[52px] md:px-4">
    <nav aria-label="주 메뉴" class="flex shrink-0 items-stretch gap-1 md:h-[52px] max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-40 max-md:grid max-md:h-[calc(56px+env(safe-area-inset-bottom))] max-md:grid-cols-3 max-md:gap-0 max-md:border-t max-md:border-[var(--border-strong)] max-md:bg-[var(--surface)] max-md:pb-[env(safe-area-inset-bottom)]">
      {#each tabs as [href, label]}
        {@const current = router.path === href}
        <Link {href} current={current}
          class="inline-flex min-h-11 items-center justify-center gap-2 border-primary px-4 text-base transition-colors max-md:flex-col max-md:gap-1 max-md:border-t-2 max-md:px-1 max-md:py-1 max-md:text-sm md:h-full md:border-b-2 {current ? 'font-bold text-ink' : 'border-transparent font-medium text-[var(--ink-2)] hover:text-ink'}">
          {#if href === '/'}
            <svg class="hidden size-5 max-md:block" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>
          {:else}
            <svg class="hidden size-5 max-md:block" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/></svg>
          {/if}
          <span>{label}</span>
        </Link>
      {/each}
      <!-- 설정 keeps its bottom tab on phones; on PC the gear beside the top bar carries it. -->
      <Link href="/preferences" current={settingsActive}
        class="inline-flex min-h-11 items-center justify-center gap-2 border-primary px-4 text-base transition-colors max-md:flex-col max-md:gap-1 max-md:border-t-2 max-md:px-1 max-md:py-1 max-md:text-sm md:hidden {settingsActive ? 'font-bold text-ink' : 'border-transparent font-medium text-[var(--ink-2)] hover:text-ink'}">
        <svg class="hidden size-5 max-md:block" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/></svg>
        <span>설정</span>
      </Link>
    </nav>
    {#if children}<div class="min-w-0 flex-1">{@render children()}</div>{/if}
    <Link href="/preferences" current={settingsActive} label="설정"
      class="inline-flex size-11 shrink-0 items-center justify-center rounded-[10px] border transition-colors max-md:hidden md:ml-auto {settingsActive ? 'border-[var(--primary-border)] bg-[var(--primary-soft)] text-[var(--primary-text)]' : 'border-transparent text-[var(--ink-2)] hover:bg-[var(--surface-2)] hover:text-ink'}">
      <svg class="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/></svg>
    </Link>
  </div>
</header>
