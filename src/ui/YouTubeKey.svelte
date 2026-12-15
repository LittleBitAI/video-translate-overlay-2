<script lang="ts">
  import { onDestroy } from 'svelte';
  import { request } from './api';

  let { saved, masked, ready, badge, onchanged }: {
    saved: boolean; masked?: string | null; ready: boolean; badge: string;
    onchanged: (saved: boolean, masked: string | null) => void;
  } = $props();
  let key = $state('');
  let busy = $state(false);
  let confirming = $state(false);
  let error = $state('');
  let status = $state('');
  let generation = 0;
  const button = 'min-h-11 rounded-lg border border-ink/40 px-4 py-2 text-base disabled:opacity-50';

  async function update(remove: boolean) {
    if (busy || !ready) return;
    const mine = ++generation;
    busy = true;
    error = '';
    status = '';
    const r = await request(remove ? 'DELETE' : 'PUT', '/settings/youtube-key', remove ? undefined : { api_key: key });
    if (mine !== generation) return;
    busy = false;
    if (r.status !== 200) {
      error = r.body?.message ?? '키를 변경하지 못했습니다. 다시 시도해 주세요.';
      return;
    }
    confirming = false;
    key = '';
    onchanged(!remove, r.body.youtube_key_masked ?? null);
    status = remove ? 'YouTube Data API 키를 이 기기에서 지웠습니다.' : 'YouTube에서 확인한 키를 저장했습니다.';
  }

  onDestroy(() => { generation++; });
</script>

<section class="settings-section min-w-0" aria-busy={busy}>
  <div class="flex flex-wrap items-baseline gap-2">
    <h2 class="text-lg font-semibold">YouTube Data API 키</h2>
    <span class="key-status text-sm text-ink/70">{badge}</span>
  </div>
  <p class="my-2 text-sm text-ink/70">재생목록 추천에서 영상과 채널 정보를 확인할 때 씁니다. 키는 이 기기에 저장됩니다.</p>
  <form class="flex max-w-[60rem] flex-wrap items-center gap-2" onsubmit={e => { e.preventDefault(); update(false); }}>
    <label for="youtube-key" class="sr-only">YouTube Data API 키</label>
    <input id="youtube-key" type="password" autocomplete="off" spellcheck={false} placeholder="YouTube Data API 키 입력"
      class="min-h-11 min-w-0 flex-1 rounded-lg border border-ink/30 bg-ink/5 px-4 py-2 text-base placeholder:text-ink/50"
      disabled={busy || !ready || confirming} bind:value={key} />
    <button class={button} disabled={busy || !ready || confirming || !key.trim()}>확인하고 저장</button>
  </form>
  {#if saved}
    <div class="mt-2 flex flex-wrap items-center gap-2">
      <span class="break-all font-mono text-sm text-ink/70">{masked} <span class="font-sans">끝 네 글자만 보입니다</span></span>
      {#if confirming}
        <div class="flex flex-wrap items-center gap-2" role="alertdialog" aria-label="YouTube Data API 키를 지울까요?">
          <span>YouTube Data API 키를 지울까요?</span>
          <button type="button" class={button} disabled={busy} onclick={() => update(true)}>지우기</button>
          <button type="button" class={button} disabled={busy} onclick={() => confirming = false}>그만두기</button>
        </div>
      {:else}
        <button type="button" class={button} disabled={busy || !ready} onclick={() => confirming = true}>YouTube Data API 키 지우기</button>
      {/if}
    </div>
  {/if}
  {#if error}<p role="alert" class="mt-2 text-sm text-accent">{error}</p>{/if}
  {#if status}<p role="status" class="mt-2 text-sm text-ink/70">{status}</p>{/if}
</section>
