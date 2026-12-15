<script lang="ts">
  import { onMount } from 'svelte';
  import { router, go } from './router.svelte';
  import Preferences from './Preferences.svelte';
  import Watch from './Watch.svelte';
  import Library from './Library.svelte';
  import Updates from './Updates.svelte';

  // The companion's reader has saved subtitles but no key: it asks this window
  // for the settings screen and keeps its own document loaded.
  onMount(() => {
    const open = () => {
      if (document.body) document.body.dataset.vtoSettings = '1';
      go('/preferences');
    };
    window.addEventListener('vto-open-settings', open);
    return () => window.removeEventListener('vto-open-settings', open);
  });
</script>

<Updates />

<!-- Reserve the fixed 56 px tabs and a 16 px gap. The body already pads for the safe area. -->
<div class="max-md:pb-[72px]">
  {#if router.path === '/library'}
    <Library />
  {:else if router.path === '/preferences'}
    <Preferences />
  {:else}
    <Watch />
  {/if}
</div>
