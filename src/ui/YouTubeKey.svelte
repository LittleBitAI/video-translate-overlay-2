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

<section id="sec-yt-key" class="settings-section" aria-busy={busy}>
  <div class="section-head">
    <div class="title-row">
      <h2 class="section-title">YouTube Data API 키</h2>
      <span class="state-chip" class:state-chip-neutral={!saved}>{badge}</span>
    </div>
    <p class="section-desc">재생목록 추천에서 영상과 채널 정보를 확인할 때 씁니다. 키는 이 기기에 저장됩니다.</p>
  </div>

  <div class="key-body">
    <form class="key-form" onsubmit={e => { e.preventDefault(); update(false); }}>
      <label for="youtube-key" class="sr-only">YouTube Data API 키</label>
      <input id="youtube-key" type="password" autocomplete="off" spellcheck="false" placeholder="YouTube Data API 키 입력"
        class="field-input"
        disabled={busy || !ready || confirming} bind:value={key} />
      <button class="vto-btn vto-btn-primary md:min-w-[124px]" disabled={busy || !ready || confirming || !key.trim()}>확인하고 저장</button>
    </form>

    {#if error}<p role="alert" class="text-sm text-accent">{error}</p>{/if}
    {#if status}<p role="status" class="text-sm text-[var(--primary-text)]">{status}</p>{/if}

    <div class="key-details">
      {#if saved}
        <dl class="meta-dl">
          <dt>저장된 키</dt>
          <dd class="mono break-all">{masked} <span class="muted-note">끝 네 글자만 보입니다</span></dd>
        </dl>
      {/if}
      {#if confirming}
        <div class="flex w-full flex-wrap items-center gap-2 rounded-[10px] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3" role="alertdialog" aria-label="YouTube Data API 키를 지울까요?">
          <span class="min-w-0 flex-1 text-base text-ink">YouTube Data API 키를 지울까요?</span>
          <button type="button" class="vto-btn vto-btn-danger !bg-accent !text-[var(--primary-ink)] !font-bold" disabled={busy} onclick={() => update(true)}>지우기</button>
          <button type="button" class="vto-btn vto-btn-ghost" disabled={busy} onclick={() => (confirming = false)}>그만두기</button>
        </div>
      {:else}
        <button type="button" class="vto-btn vto-btn-ghost" disabled={busy || !ready || !saved} onclick={() => (confirming = true)}>YouTube Data API 키 지우기</button>
      {/if}
    </div>
  </div>
</section>
