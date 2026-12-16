<!-- S3 `/library`: people come back to reopen a translated lecture or to go through a topic
     playlist. Activating a playlist shows its videos at once beside the playlist rail on wide
     screens and below the horizontal playlist pills on phones. Reordering, renaming and deleting
     wait behind 편집; adding waits behind 추가. -->
<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { request } from './api';
  import { go } from './router.svelte';
  import Nav from './Nav.svelte';
  import Thumb, { host } from './Thumb.svelte';
  import Recommendations, { type CardAction } from './Recommendations.svelte';

  type Video = { video_key: string; title: string; page_url: string; duration_ms?: number; saved: boolean; active: boolean; deleting: boolean; versions?: {id:string; selected:boolean}[] };
  type Playlist = { id: string; name: string; entries: string[] };
  let videos = $state<Video[]>([]);
  let playlists = $state<Playlist[]>([]);
  /** `''` is 전체 영상, otherwise a playlist id. */
  let selected = $state<string>('');
  let search = $state('');
  let name = $state('');
  let rename = $state('');
  let url = $state('');
  let linkTitle = $state('');
  let editing = $state(false);
  let adding = $state(false);
  let screen = $state<'loading'|'ready'|'error'>('loading');
  let error = $state('');
  let busy = $state(false);
  let refreshPending = false;
  let confirmation = $state<{ kind: 'video'|'playlist'; id: string; title: string } | null>(null);
  let generation = 0;
  let channel: BroadcastChannel;
  let retired = false;
  let owner = $state<number>();
  let legacyAvailable = $state(false);
  let importing = $state(false);
  let toolbarHeight = $state(0);
  let accountEmail = $state<string | null>(null);
  let root = $state<HTMLElement>();
  let drag = $state<{ kind: 'playlist'|'entry'; key: string; over: string } | null>(null);
  let activeSection = $state('saved-block');
  let recCount = $state(0);
  let recommendationRevision = $state(0);
  // Card operations outlive the panel, but never the library's account.
  let cardChanges = $state(new SvelteMap<string, { pending: boolean; error?: string }>());

  const playlist = $derived(playlists.find(p => p.id === selected));
  const byKey = $derived(new Map(videos.map(v => [v.video_key, v])));
  const members = (p: Playlist) => p.entries.map(k => byKey.get(k)).filter((v): v is Video => !!v);
  const listed = $derived(playlist ? members(playlist) : videos);
  const visible = $derived(editing ? listed : listed.filter(v => `${v.title} ${v.page_url}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())));
  const savedSubCount = $derived(videos.filter(v => v.saved).length);

  async function load() {
    refreshPending = false;
    const mine = ++generation;
    // A refresh keeps the shown library (and a phone's scroll position) until it answers.
    if (screen !== 'ready') screen = 'loading';
    const r = await request('GET', '/library/data');
    if (mine !== generation) return;
    if (r.status !== 200) { screen = 'error'; error = r.body?.message ?? '보관함을 불러오지 못했습니다.'; return; }
    videos = r.body.videos;
    playlists = r.body.playlists;
    if (owner !== r.body.account_generation) cardChanges = new SvelteMap();
    owner = r.body.account_generation;
    accountEmail = typeof r.body.account_email === 'string' ? r.body.account_email : null;
    legacyAvailable = r.body.legacy_available === true;
    if (selected && !playlists.some(p => p.id === selected)) selected = '';
    screen = 'ready';
  }

  function refresh() {
    if (busy) refreshPending = true;
    else load();
  }

  async function changeCard(playlistId: string, ticket: number | undefined, action: CardAction) {
    const changes = cardChanges;
    if (retired || ticket !== owner || changes.get(playlistId)?.pending) return;
    changes.set(playlistId, { pending: true });
    const ids = { playlist_id: playlistId, account_generation: ticket };
    const result = action.kind === 'add'
      ? await request('POST', '/library/data', { ...ids, action: 'add_entry', page_url: action.url, title: action.title })
      : await request('POST', '/library/recommendations', { ...ids, recommendation_action: 'dismiss', video_id: action.videoId });
    if (retired || changes !== cardChanges || ticket !== owner) return;
    if (result.status !== 200) {
      changes.set(playlistId, { pending: false, error: result.body?.message ?? '변경하지 못했습니다. 다시 시도해 주세요.' });
      return;
    }
    changes.delete(playlistId);
    if (selected === playlistId) recommendationRevision++;
    if (action.kind === 'add') refresh();
  }

  async function change(action: Record<string, unknown>) {
    if (busy) return;
    busy = true;
    error = '';
    const mine = ++generation;
    const known = new Set(playlists.map(p => p.id));
    const r = await request('POST', '/library/data', { ...action, account_generation: owner });
    if (action.action === 'delete_video' && (r.status === 200 || r.status >= 500)) {
      if (!retired) channel.postMessage(action.video_key);
    }
    if (mine !== generation) return;
    busy = false;
    if (r.status !== 200) {
      error = r.body?.message ?? '변경하지 못했습니다. 다시 시도해 주세요.';
      if (refreshPending || (action.action === 'delete_video' && r.status >= 500)) await load();
      return;
    }
    confirmation = null;
    name = ''; url = ''; linkTitle = '';
    await load();
    const made = action.action === 'create_playlist' && playlists.find(p => !known.has(p.id));
    if (made) choose(made.id);
  }

  async function openVideo(video: Video) {
    busy = true; error = '';
    const mine = ++generation;
    const r = await request('POST', '/browser/open', { url: video.page_url, account_generation: owner });
    if (mine !== generation) return;
    busy = false;
    if (r.status === 200) go('/');
    else {
      error = r.body?.message ?? '영상을 열지 못했습니다.';
      if (refreshPending) await load();
    }
  }

  /** Selects a playlist (`''`: 전체 영상) and starts its list from the top. */
  async function choose(id: string) {
    selected = id;
    rename = playlists.find(p => p.id === id)?.name ?? '';
    search = ''; url = ''; linkTitle = ''; confirmation = null; error = '';
    activeSection = 'saved-block';
    await tick();
    scrollTo({ top: 0 });
  }

  /** Moves by any number of places in one request; the backend clamps at the ends. */
  function move(kind: 'playlist'|'entry', key: string, delta: number) {
    if (!delta) return;
    change(kind === 'playlist' ? {action:'move_playlist', playlist_id:key, delta} : {action:'move_entry', playlist_id:playlist!.id, video_key:key, delta});
  }
  const order = (kind: 'playlist'|'entry') => kind === 'playlist' ? playlists.map(p => p.id) : playlist?.entries ?? [];

  // Dragging a handle: the item whose centre is nearest the pointer is the drop place.
  function dragStart(e: PointerEvent, kind: 'playlist'|'entry', key: string) {
    if (busy) return;
    e.preventDefault();
    drag = { kind, key, over: key };
    const finish = (commit: boolean) => () => {
      removeEventListener('pointermove', dragMove); removeEventListener('pointerup', drop); removeEventListener('pointercancel', cancel);
      if (commit) dragEnd(); else drag = null;
    };
    const drop = finish(true), cancel = finish(false);
    addEventListener('pointermove', dragMove); addEventListener('pointerup', drop); addEventListener('pointercancel', cancel);
  }
  function dragMove(e: PointerEvent) {
    if (!drag || !root) return;
    let best = drag.over, distance = Infinity;
    for (const item of root.querySelectorAll<HTMLElement>(`[data-drag="${drag.kind}"]`)) {
      const r = item.getBoundingClientRect();
      const d = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
      if (d < distance) { distance = d; best = item.dataset.key!; }
    }
    drag.over = best;
  }
  function dragEnd() {
    if (!drag) return;
    const { kind, key, over } = drag;
    drag = null;
    const ids = order(kind);
    move(kind, key, ids.indexOf(over) - ids.indexOf(key));
  }

  function duration(ms: number) {
    const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, pad = (n: number) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
  }
  function status(v: Video) {
    if (v.deleting) return '삭제 미완료 · 다시 시도해 주세요';
    if (v.active) return '처리 중 · 삭제할 수 없음';
    const versions = v.versions && v.versions.length > 1 ? ` · 저장본 ${v.versions.length}개` : '';
    return v.saved ? `저장 자막 있음${versions}` : '자막 없음 · 열어도 번역하지 않음';
  }

  function focusConfirmation(node: HTMLElement) { node.focus(); }
  function scrollToSection(id: string) {
    activeSection = id;
    root?.querySelector(`#${id}`)?.scrollIntoView?.({ block: 'start' });
  }

  onMount(() => {
    document.title = '보관함 · 영상 번역 오버레이';
    const accountChanged = () => {
      cardChanges = new SvelteMap();
      generation++; busy = false; confirmation = null; importing = false;
      videos = []; playlists = []; selected = ''; owner = undefined;
      legacyAvailable = false; accountEmail = null; error = ''; screen = 'loading'; load();
    };
    channel = new BroadcastChannel('vto-library');
    channel.onmessage = refresh;
    window.addEventListener('vto-video-deleted', refresh);
    window.addEventListener('vto-library-changed', refresh);
    window.addEventListener('vto-account-changed', accountChanged);
    load();
    return () => { channel.close(); window.removeEventListener('vto-video-deleted', refresh); window.removeEventListener('vto-library-changed', refresh); window.removeEventListener('vto-account-changed', accountChanged); };
  });
  onDestroy(() => { retired = true; generation++; });
</script>

{#snippet handle(kind: 'playlist'|'entry', key: string)}
  <!-- Pointer only; 위로 and 아래로 beside it are the keyboard path. -->
  <span aria-hidden="true" title="끌어서 옮기기" class="lead-slot cursor-grab touch-none rounded-lg text-[var(--ink-2)] hover:bg-ink/10"
    onpointerdown={e => dragStart(e, kind, key)}>
    <svg viewBox="0 0 16 16" class="size-4" fill="currentColor"><circle cx="5" cy="3" r="1.5"/><circle cx="11" cy="3" r="1.5"/><circle cx="5" cy="8" r="1.5"/><circle cx="11" cy="8" r="1.5"/><circle cx="5" cy="13" r="1.5"/><circle cx="11" cy="13" r="1.5"/></svg>
  </span>
{/snippet}

{#snippet steps(kind: 'playlist'|'entry', key: string, label: string)}
  {@const ids = order(kind)}
  {@const at = ids.indexOf(key)}
  <button type="button" class="vto-btn vto-btn-ghost !px-3" disabled={busy || at === 0} aria-label={`${label} 위로`} onclick={() => move(kind, key, -1)}>위로</button>
  <button type="button" class="vto-btn vto-btn-ghost !px-3" disabled={busy || at === ids.length - 1} aria-label={`${label} 아래로`} onclick={() => move(kind, key, 1)}>아래로</button>
{/snippet}

{#snippet cover(key: string | undefined)}
  {@const v = key === undefined ? undefined : byKey.get(key)}
  <span class="pl-thumb">{#key key}<Thumb videoKey={v?.video_key} pageUrl={v?.page_url} small />{/key}</span>
{/snippet}

{#snippet rowLabel(title: string, count: number)}
  <span class="pl-text"><span class="pl-name">{title}</span> <span class="pl-count">영상 {count}개</span></span>
{/snippet}

{#snippet toolbar()}
  <div class="lib-toolbar" bind:offsetHeight={toolbarHeight}>
    <div class="toolbar-heading">
      <h2 class="active-heading">{playlist?.name ?? '전체 영상'}</h2>
      <span class="active-count">영상 {listed.length}개</span>
    </div>
    <div class="toolbar-controls">
      {#if !editing && !adding}
        <label class="search-wrap">
          <span class="sr-only">제목 또는 주소 검색</span>
          <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>
          <input class="search-input" type="search" placeholder="제목 또는 주소 검색" bind:value={search} />
        </label>
        <div class="toolbar-actions">
          <button type="button" class="vto-btn vto-btn-primary" aria-expanded={adding} disabled={busy} onclick={() => { adding = true; editing = false; }}>추가</button>
          <button type="button" class="vto-btn vto-btn-ghost" disabled={busy} onclick={() => { editing = true; adding = false; rename = playlist?.name ?? ''; }}>편집</button>
        </div>
      {:else if adding}
        <div class="toolbar-actions">
          <button type="button" class="vto-btn vto-btn-tinted" aria-expanded="true" disabled={busy} onclick={() => (adding = false)}>추가</button>
        </div>
      {:else}
        <div class="toolbar-actions">
          <button type="button" class="vto-btn vto-btn-primary" disabled={busy} onclick={() => (editing = false)}>완료</button>
        </div>
      {/if}
    </div>
  </div>
{/snippet}

{#snippet addPanel()}
  <section aria-label="추가" class="add-studio">
    <div class="studio-head">
      <div class="studio-title-wrap">
        <span class="target-pill">{playlist?.name ?? '전체 영상'}</span>
        <h3 class="studio-title">영상 링크 추가 및 재생목록 만들기</h3>
      </div>
      <button type="button" class="vto-btn vto-btn-ghost" onclick={() => (adding = false)}>닫기</button>
    </div>

    <div class="studio-grid">
      <div class="studio-card">
        <h4 class="card-title">새 영상 링크 넣기</h4>
        {#if playlist}
          {@const target = playlist}
          {@const candidates = videos.filter(v => v.saved && !target.entries.includes(v.video_key))}
          {#if candidates.length}
            <div class="flex flex-col gap-2">
              <span class="text-sm font-semibold text-[var(--ink-2)]">저장된 영상에서 고르기</span>
              <ul class="m-0 grid list-none gap-2 p-0">
                {#each candidates as v (v.video_key)}
                  <li>
                    <button type="button" class="flex w-full items-center gap-2.5 rounded-[10px] border border-[var(--border)] bg-[var(--surface-1)] p-2 text-left hover:border-[var(--primary-border)] hover:bg-[var(--surface-2)] disabled:opacity-40" disabled={busy}
                      onclick={() => change({action:'add_entry', playlist_id:target.id, page_url:v.page_url, title:v.title})}>
                      <span class="block w-24 shrink-0"><Thumb videoKey={v.video_key} pageUrl={v.page_url} small /></span>
                      <span class="line-clamp-2 min-w-0 flex-1 break-words text-sm font-semibold text-ink">{v.title}</span>
                      <span class="shrink-0 text-sm font-semibold text-[var(--primary-text)]">추가</span>
                    </button>
                  </li>
                {/each}
              </ul>
            </div>
          {/if}
          <form class="flex flex-col gap-3.5" onsubmit={e => { e.preventDefault(); change({action:'add_entry', playlist_id:target.id, page_url:url, title:linkTitle}); }}>
            <label class="field-label">
              <span>영상 링크</span>
              <input class="field-input" type="url" inputmode="url" bind:value={url} required disabled={busy} placeholder="https://…" />
            </label>
            <label class="field-label">
              <span>영상 이름 (선택)</span>
              <input class="field-input" bind:value={linkTitle} maxlength="200" disabled={busy} placeholder="비워 두면 영상 제목을 자동으로 가져옵니다" />
            </label>
            <p class="text-xs leading-[1.6] text-[var(--ink-3)]">링크 추가와 열기는 번역을 시작하지 않습니다. 번역은 영상감지를 눌러 시작하며 API 비용이 발생할 수 있습니다.</p>
            <button type="submit" class="vto-btn vto-btn-primary" disabled={busy || !url.trim()}>링크 추가</button>
          </form>
        {:else}
          <p class="text-sm text-[var(--ink-2)]">재생목록을 고르면 저장 영상이나 링크를 넣을 수 있습니다.</p>
        {/if}
      </div>

      <form class="studio-card" onsubmit={e => { e.preventDefault(); change({action:'create_playlist', name}); }}>
        <h4 class="card-title">새 주제 재생목록</h4>
        <label class="field-label">
          <span>새 재생목록 이름</span>
          <input class="field-input" bind:value={name} maxlength="200" required disabled={busy} placeholder="예: 트랜스포머 구현" />
        </label>
        <button type="submit" class="vto-btn vto-btn-tinted" disabled={busy || !name.trim()}>+ 새 재생목록</button>
      </form>
    </div>
  </section>
{/snippet}

{#snippet playlistEdit(p: Playlist)}
  <aside class="pane-section" aria-label="선택된 재생목록 설정">
    <div class="section-head">
      <h3 class="section-title">재생목록 설정</h3>
    </div>
    <div class="inspector-card">
      <form class="flex flex-col gap-4" onsubmit={e => { e.preventDefault(); change({action:'rename_playlist', playlist_id:p.id, name:rename}); }}>
        <label class="field-label">
          <span>재생목록 이름</span>
          <input class="field-input" bind:value={rename} maxlength="200" required disabled={busy} />
        </label>
        <div class="inspector-actions">
          <button type="submit" class="vto-btn vto-btn-tinted" disabled={busy || !rename.trim()}>이름 바꾸기</button>
        </div>
      </form>
      <div class="danger-zone">
        <p class="danger-copy">재생목록을 삭제해도 전체 영상에 저장된 강의와 자막은 유지됩니다.</p>
        <button type="button" class="vto-btn vto-btn-danger" disabled={busy} onclick={() => confirmation = {kind:'playlist', id:p.id, title:p.name}}>재생목록 삭제</button>
      </div>
    </div>
  </aside>
{/snippet}

{#snippet notices()}
  {#if error}<p role="alert" class="rounded-[12px] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4 text-accent">{error}</p>{/if}
  {#if confirmation}
    <div tabindex="-1" use:focusConfirmation role="alertdialog" aria-modal="false" aria-labelledby="confirm-title" aria-describedby="confirm-description" class="space-y-4 rounded-[14px] border border-[var(--accent-border)] bg-[var(--surface-1)] p-5">
      <h2 id="confirm-title" class="text-lg font-bold text-ink">“{confirmation.title}” 삭제</h2>
      <p id="confirm-description" class="text-sm leading-[1.65] text-[var(--ink-2)]">{confirmation.kind === 'video' ? '원문, 번역 자막, 용어표, 작업 기록, 영상별 파일과 모든 재생목록의 항목을 영구 삭제합니다. 되돌릴 수 없으며 나중에 다시 번역하면 API 비용이 발생합니다.' : '이 재생목록과 항목을 지웁니다. 영상의 저장된 번역은 유지됩니다.'}</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="vto-btn vto-btn-ghost" disabled={busy} onclick={() => confirmation=null}>취소</button>
        <button type="button" class="vto-btn vto-btn-danger" disabled={busy} onclick={() => change(confirmation!.kind === 'video' ? {action:'delete_video',video_key:confirmation!.id,title:confirmation!.title,confirmed:true} : {action:'delete_playlist',playlist_id:confirmation!.id})}>영구 삭제 확인</button>
      </div>
    </div>
  {/if}
{/snippet}

{#snippet legacy()}
  {#if legacyAvailable}
    <section class="space-y-3 rounded-[14px] border border-[var(--border-strong)] bg-[var(--surface)] p-4" aria-label="기존 보관함 가져오기">
      <h2 class="text-base font-bold text-ink">이 기기의 기존 보관함</h2>
      <p class="text-sm leading-[1.6] text-[var(--ink-2)]">이전에 저장한 영상과 재생목록을 현재 Google 계정의 보관함에 복사할 수 있습니다. 원본, 개인키와 쿠키는 그대로 유지합니다. 진행 중인 작업은 가져오지 않습니다.</p>
      {#if importing}
        <p role="status" class="text-sm text-ink"><bdi>{accountEmail ?? '현재 Google 계정'}</bdi>으로 복사할까요? 같은 계정의 연결된 기기에도 전달됩니다.</p>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="vto-btn vto-btn-primary" disabled={busy} onclick={() => change({action:'import_legacy', confirmed:true})}>현재 계정에 복사</button>
          <button type="button" class="vto-btn vto-btn-ghost" disabled={busy} onclick={() => importing = false}>취소</button>
        </div>
      {:else}
        <button type="button" class="vto-btn vto-btn-tinted min-h-11" disabled={busy} onclick={() => importing = true}>기존 보관함 가져오기</button>
      {/if}
    </section>
  {/if}
{/snippet}

{#snippet emptyList()}
  <p class="rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-1)] p-6 text-base text-[var(--ink-2)]">{!editing && search ? '일치하는 영상이 없습니다.' : playlist ? '이 재생목록은 비어 있습니다. 추가를 눌러 저장 영상이나 링크를 넣으세요.' : '아직 저장한 영상이 없습니다. 영상을 열고 영상감지를 누르거나, 추가에서 재생목록을 만들어 링크를 넣으세요.'}</p>
{/snippet}

{#snippet videoEditList()}
  <div class="pane-section">
    <div class="section-head">
      <h3 class="section-title">포함된 영상 정리</h3>
      <span class="section-sub">순서를 바꾸거나 목록에서 뺄 수 있습니다</span>
    </div>
    {#if visible.length}
      <ol class="video-edit-list">
        {#each visible as video (video.video_key)}
          {@const reorderable = !!playlist}
          <li data-video-key={video.video_key} data-drag={reorderable ? 'entry' : undefined} data-key={video.video_key}
            class="video-edit-item {drag?.kind === 'entry' && drag.over === video.video_key ? 'ring-2 ring-primary' : ''} {drag?.key === video.video_key ? 'opacity-60' : ''}">
            <div class="video-info">
              {#if reorderable}{@render handle('entry', video.video_key)}{/if}
              <span class="video-thumb">
                <Thumb videoKey={video.video_key} pageUrl={video.page_url} small />
                {#if (video.duration_ms ?? 0) > 0}<span class="duration-badge">{duration(video.duration_ms!)}</span>{/if}
              </span>
              <div class="video-meta">
                <span data-title class="video-title line-clamp-2">{video.title}</span>
                <span id={`status-${video.video_key}`} class="video-sub {video.deleting || video.active ? '!text-accent' : ''}">{host(video.page_url)} · {status(video)}</span>
                <span class="video-url">{video.page_url}</span>
              </div>
            </div>

            {#if video.versions && video.versions.length > 1}
              <label class="flex w-full flex-col gap-2 text-sm text-[var(--ink-2)]">
                <span>저장된 자막 {video.versions.length}개 · 선택한 뒤 영상을 다시 열어 주세요</span>
                <span class="relative block min-w-0">
                  <select class="min-h-11 w-full appearance-none rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 pr-10 text-base text-ink" aria-label={`${video.title} 저장 자막 선택`} disabled={busy || video.active || video.deleting}
                    value={video.versions.find(v => v.selected)?.id ?? ''}
                    onchange={(event) => change({action:'select_translation',video_key:video.video_key,translation_id:event.currentTarget.value})}>
                    {#each video.versions as version, index}
                      <option value={version.id}>저장본 {index + 1}{index === 0 ? ' · 최근 선택 또는 완료' : ''}{version.selected ? ' · 사용 중' : ''}</option>
                    {/each}
                  </select>
                  <svg class="pointer-events-none absolute right-4 top-1/2 size-4 -translate-y-1/2" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m4 6 4 4 4-4" /></svg>
                </span>
              </label>
            {/if}

            <div class="video-actions">
              {#if reorderable}
                {@render steps('entry', video.video_key, `${video.title} 영상`)}
                <button type="button" class="vto-btn vto-btn-ghost" disabled={busy} onclick={() => change({action:'remove_entry', playlist_id:playlist!.id, video_key:video.video_key})}>목록에서 빼기</button>
              {/if}
              <button type="button" class="vto-btn vto-btn-danger" disabled={busy || video.active} onclick={() => confirmation = {kind:'video', id:video.video_key, title:video.title}}>{video.deleting ? '삭제 다시 시도' : '영상 삭제'}</button>
            </div>
          </li>
        {/each}
      </ol>
    {:else}
      {@render emptyList()}
    {/if}
  </div>
{/snippet}

{#snippet videoBrowseList(compact: boolean)}
  {#if visible.length}
    <ol class={compact ? 'saved-strip' : 'video-list'}>
      {#each visible as video (video.video_key)}
        <li data-video-key={video.video_key} class={compact ? 'saved-card' : 'video-card'}>
          <button type="button" class={compact ? 'saved-open' : 'video-open'} disabled={busy || video.deleting}
            aria-label={`${video.title} 영상 열기`} aria-describedby={`status-${video.video_key}`} onclick={() => openVideo(video)}>
            <span class={compact ? 'saved-thumb' : 'thumb-box'}>
              <Thumb videoKey={video.video_key} pageUrl={video.page_url} />
              {#if !compact && video.saved}<span class="thumb-play">▶ 이어서 보기</span>{/if}
              {#if (video.duration_ms ?? 0) > 0}<span class="duration-badge">{duration(video.duration_ms!)}</span>{/if}
            </span>
            <span class={compact ? 'saved-meta' : 'card-meta'}>
              {#if !compact}
                <span class="meta-top-tags">
                  <span id={`status-${video.video_key}`} class="status-pill {video.deleting || video.active ? '!border-[var(--accent-border)] !bg-[var(--accent-soft)] !text-accent' : ''}">{status(video)}</span>
                  <span class="host-pill">{host(video.page_url)}</span>
                </span>
              {/if}
              <span data-title class="{compact ? 'saved-title' : 'video-title'} line-clamp-2">{video.title}</span>
              {#if compact}
                <span class="saved-sub">{host(video.page_url)}</span>
                <span id={`status-${video.video_key}`} class="saved-badge {video.deleting || video.active ? '!text-accent' : ''}">{status(video)}</span>
              {:else}
                {#if visible.length === 1 && video.saved && !video.active && !video.deleting}
                  <span class="video-url">{video.page_url}</span>
                {/if}
                <span class="resume-cue">영상 학습 화면에서 열기 →</span>
              {/if}
            </span>
          </button>
          {#if video.deleting}
            <div class="px-4 pb-3">
              <button type="button" class="vto-btn vto-btn-danger" disabled={busy} onclick={() => confirmation = {kind:'video', id:video.video_key, title:video.title}}>삭제 다시 시도</button>
            </div>
          {/if}
        </li>
      {/each}
    </ol>
  {:else}
    {@render emptyList()}
  {/if}
{/snippet}

<Nav />
<main bind:this={root}>
  {#if screen === 'loading'}
    <div class="p-6">
      <h1 class="text-2xl font-bold">보관함</h1>
      <p role="status" aria-busy="true" class="mt-4 text-[var(--ink-2)]">보관함 불러오는 중…</p>
    </div>
  {:else if screen === 'error'}
    <div class="space-y-4 p-6">
      <h1 class="text-2xl font-bold">보관함</h1>
      {@render notices()}
      <button type="button" class="vto-btn vto-btn-ghost" onclick={() => { error = ''; load(); }}>다시 불러오기</button>
    </div>
  {:else}
    <div class="lib-shell" class:is-editing={editing} class:is-adding={adding}>
      <div class="library-rail" style:--toolbar-height={toolbarHeight + 'px'}>
        <div class="rail-brand">
          <h1 class="rail-title">보관함</h1>
          {#if editing}
            <span class="edit-pill">편집 중</span>
          {:else}
            <span class="rail-badge">{playlists.length + 1}개 목록</span>
          {/if}
          {#if accountEmail}
            <p class="col-span-full truncate text-xs text-[var(--ink-3)]" title={accountEmail}>Google 계정: <bdi>{accountEmail}</bdi></p>
          {/if}
        </div>

        <aside class="playlist-rail" aria-label={editing ? '재생목록 편집' : '재생목록'}>
          <span class="rail-section-label">{editing ? '재생목록 순서' : '재생목록'}</span>
          <ul aria-label="재생목록" class="playlist-list">
            {#each [{id:'', name:'전체 영상', entries:videos.map(v => v.video_key)}, ...playlists] as p (p.id)}
              {@const current = selected === p.id}
              <li data-drag={p.id ? 'playlist' : undefined} data-key={p.id}
                class="pl-row rounded-[10px] {drag?.kind === 'playlist' && drag.over === p.id ? 'ring-2 ring-primary' : ''} {drag?.key === p.id && p.id ? 'opacity-60' : ''}">
                <div class="pl-main">
                  {#if editing}
                    {#if p.id}
                      {@render handle('playlist', p.id)}
                    {:else}
                      <span class="lead-slot" aria-hidden="true">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
                      </span>
                    {/if}
                  {/if}
                  <button type="button" aria-current={current ? 'true' : undefined} disabled={busy} onclick={() => choose(p.id)}
                    class="playlist-btn">
                    {@render cover(p.entries[0])}
                    {@render rowLabel(p.name, p.entries.length)}
                  </button>
                </div>
                {#if editing && p.id}
                  <div class="pl-reorder">{@render steps('playlist', p.id, `${p.name} 재생목록`)}</div>
                {/if}
              </li>
            {/each}
          </ul>

          {#if !editing && !adding}
            <div class="rail-summary">
              <span class="rail-summary-title">보관 현황</span>
              <div class="stat-rows">
                <div class="stat-cell">
                  <span class="stat-num">{videos.length}</span>
                  <span class="stat-lbl">저장된 영상</span>
                </div>
                <div class="stat-cell">
                  <span class="stat-num">{savedSubCount}</span>
                  <span class="stat-lbl">저장 자막</span>
                </div>
              </div>
            </div>
          {/if}

          {@render legacy()}
        </aside>
      </div>

      {@render toolbar()}

      <section aria-label={editing ? '재생목록 정리' : '영상 목록'} class="lib-content">
        {@render notices()}

        {#if adding}
          {@render addPanel()}
        {:else if editing}
          <div class="edit-grid" class:single={!playlist}>
            {@render videoEditList()}
            {#if playlist}{@render playlistEdit(playlist)}{/if}
          </div>
        {:else if playlist}
          <div class="top-row">
            <div class="section-tabs" role="tablist" aria-label="목록 보기">
              <a href="#saved-block" role="tab" aria-selected={activeSection === 'saved-block'} class="sec-tab" onclick={(e) => { e.preventDefault(); scrollToSection('saved-block'); }}>저장된 영상 {visible.length}</a>
              <a href="#rec-block" role="tab" aria-selected={activeSection === 'rec-block'} class="sec-tab" onclick={(e) => { e.preventDefault(); scrollToSection('rec-block'); }}>추천 영상 {recCount}</a>
            </div>
          </div>
          <section id="saved-block" class="saved-section" aria-label="저장된 영상">
            <h3 class="sub-head">저장된 영상 <span class="count-chip">{visible.length}</span></h3>
            {@render videoBrowseList(true)}
          </section>
          {#key `${owner}:${playlist.id}:${recommendationRevision}`}
            {@const playlistId = playlist.id}
            {@const cardChange = cardChanges.get(playlistId)}
            <Recommendations {playlistId} {owner} locked={busy || !!cardChange?.pending}
              oncard={changeCard} cardError={cardChange?.error} onclear={() => cardChanges.delete(playlistId)}
              oncount={(c) => (recCount = c)} />
          {/key}
        {:else}
          <div class="primary-shelf">
            <div class="shelf-head">
              <h3 class="shelf-title">저장된 영상</h3>
              <span class="shelf-meta">클릭하면 바로 영상 학습 화면으로 열립니다</span>
            </div>
            {@render videoBrowseList(false)}
          </div>
        {/if}
      </section>
    </div>
  {/if}
</main>

<style>
  .lib-shell {
    --menu-height: 53px;
    display: grid;
    grid-template-columns: 272px minmax(0, 1fr);
    grid-template-rows: auto 1fr;
    grid-template-areas:
      "rail toolbar"
      "rail  content";
    min-height: calc(100dvh - var(--menu-height));
    width: 100%;
  }
  .saved-section {
    scroll-margin-top: 68px;
  }
  @media (min-width: 768px) {
    .library-rail {
      grid-area: rail;
      position: sticky;
      top: var(--menu-height);
      height: calc(100dvh - var(--menu-height));
      display: grid;
      min-width: 0;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(var(--toolbar-height), auto) minmax(0, 1fr);
    }
    .playlist-rail {
      overflow-y: auto;
    }
  }

  .rail-brand {
    background: var(--surface-1);
    border-right: 1px solid var(--border);
    border-bottom: 1px solid var(--border);
    padding: 8px 20px;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-content: center;
    align-items: center;
    gap: 2px 10px;
  }
  .rail-title {
    margin: 0;
    font-size: 22px;
    line-height: 1.4;
    font-weight: 700;
    letter-spacing: 0.01em;
  }
  .rail-badge {
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .edit-pill {
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--accent-soft);
    border: 1px solid var(--accent-border);
    color: var(--accent);
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
  }

  .playlist-rail {
    background: var(--surface-1);
    border-right: 1px solid var(--border);
    padding: 18px 16px 24px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }
  .rail-section-label {
    font-size: 12px;
    font-weight: 700;
    color: var(--ink-3);
    letter-spacing: 0.05em;
    padding: 0 6px;
  }
  .playlist-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pl-row {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pl-main {
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .lead-slot {
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink-3);
  }
  .playlist-btn {
    width: 100%;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 12px;
    border-radius: var(--r-md);
    border: 1px solid transparent;
    background: transparent;
    text-align: left;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }
  .playlist-btn:hover {
    background: var(--surface-2);
  }
  .playlist-btn[aria-current="true"] {
    background: var(--primary-soft);
    border-color: var(--primary-border);
    box-shadow: inset 3px 0 0 var(--primary);
    font-weight: 700;
  }
  .pl-thumb {
    width: 56px;
    flex-shrink: 0;
    display: block;
  }
  .pl-text {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .pl-name {
    font-size: 15px;
    line-height: 1.35;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pl-count {
    font-size: 13px;
    line-height: 1.3;
    font-weight: 400;
    color: var(--ink-2);
  }
  .pl-reorder {
    display: flex;
    gap: 8px;
    padding-left: 52px;
  }
  .pl-reorder :global(.vto-btn) {
    min-height: 44px;
    font-size: 13px;
    flex: 1;
  }

  .rail-summary {
    margin-top: auto;
    padding: 16px;
    border-radius: var(--r-lg);
    background: var(--surface);
    border: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .rail-summary-title {
    font-size: 13px;
    font-weight: 700;
    color: var(--ink-2);
  }
  .stat-rows {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .stat-cell {
    padding: 10px 12px;
    border-radius: var(--r-sm);
    background: var(--surface-1);
    border: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .stat-num {
    font-size: 18px;
    font-weight: 700;
    color: var(--ink);
    line-height: 1.2;
  }
  .stat-lbl {
    font-size: 12px;
    color: var(--ink-3);
  }

  .lib-toolbar {
    grid-area: toolbar;
    padding: 14px 28px;
    border-bottom: 1px solid var(--border);
    background: var(--surface);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    min-width: 0;
  }
  .toolbar-heading {
    max-width: 100%;
    display: flex;
    align-items: baseline;
    gap: 12px;
    min-width: 0;
  }
  .active-heading {
    margin: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 20px;
    font-weight: 700;
    letter-spacing: 0.01em;
  }
  .active-count {
    flex-shrink: 0;
    font-size: 14px;
    font-weight: 500;
    color: var(--ink-2);
  }
  .toolbar-controls {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    justify-content: flex-end;
    /* Wrap the complete control group before its children reach the heading. */
    min-width: min-content;
  }
  .search-wrap {
    position: relative;
    flex: 1;
    max-width: 420px;
    min-width: 180px;
  }
  .search-icon {
    position: absolute;
    left: 13px;
    top: 50%;
    transform: translateY(-50%);
    width: 16px;
    height: 16px;
    color: var(--ink-3);
    pointer-events: none;
  }
  .search-input {
    width: 100%;
    height: 44px;
    padding: 0 14px 0 38px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-strong);
    background: var(--surface-1);
    color: var(--ink);
    font-size: 14px;
  }
  .search-input::placeholder {
    color: var(--ink-3);
  }
  .toolbar-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }

  .lib-content {
    grid-area: content;
    padding: 24px 28px 48px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .primary-shelf {
    display: flex;
    flex-direction: column;
    gap: 18px;
    min-width: 0;
  }
  .shelf-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .shelf-title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--ink);
  }
  .shelf-meta {
    font-size: 13px;
    color: var(--ink-3);
  }

  .video-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 207px), 1fr));
    gap: 16px;
  }
  .video-card:only-child {
    max-width: 980px;
  }
  .video-card:only-child .video-title {
    font-size: clamp(17px, 2vw, 22px);
  }
  .host-pill, .saved-meta, .video-meta {
    overflow-wrap: anywhere;
  }
  .saved-card:only-child {
    max-width: 520px;
  }
  .video-card {
    container-type: inline-size;
    background: var(--surface-1);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-xl);
    overflow: hidden;
    transition: border-color 0.18s, background 0.18s, transform 0.18s;
  }
  .video-card:hover {
    border-color: var(--primary-border);
    background: var(--surface-2);
    transform: translateY(-1px);
  }
  .video-open {
    width: 100%;
    border: 0;
    background: transparent;
    padding: 18px;
    text-align: left;
    cursor: pointer;
    display: grid;
    grid-template-columns: min(45%, 360px) minmax(0, 1fr);
    gap: 24px;
    align-items: center;
  }
  .thumb-box {
    position: relative;
    width: 100%;
    display: block;
  }
  .duration-badge {
    position: absolute;
    right: 10px;
    bottom: 10px;
    padding: 3px 8px;
    border-radius: 6px;
    background: rgba(12, 16, 22, 0.92);
    border: 1px solid rgba(242, 244, 247, 0.16);
    font-size: 12px;
    font-weight: 700;
    color: var(--ink);
  }
  .thumb-play {
    position: absolute;
    left: 12px;
    bottom: 10px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    border-radius: 999px;
    background: rgba(79, 140, 255, 0.22);
    border: 1px solid var(--primary-border);
    color: var(--ink);
    font-size: 12px;
    font-weight: 700;
  }
  .card-meta {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  .meta-top-tags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--primary-soft);
    border: 1px solid var(--primary-border);
    color: var(--primary-text);
    font-size: 13px;
    font-weight: 700;
  }
  .host-pill {
    display: inline-flex;
    align-items: center;
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--ink-2);
    font-size: 13px;
    font-weight: 500;
  }
  .video-title {
    font-size: 17px;
    font-weight: 700;
    color: var(--ink);
    line-height: 1.4;
    letter-spacing: 0.01em;
  }
  .resume-cue {
    margin-top: 6px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 14px;
    font-weight: 700;
    color: var(--primary-text);
  }

  /* Playlist View (Recommendations screen) */
  .top-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .section-tabs {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px;
    border-radius: var(--r-md);
    background: var(--surface-1);
    border: 1px solid var(--border);
  }
  .sec-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    padding: 0 16px;
    border-radius: 7px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--ink-2);
    font-size: 14px;
    font-weight: 600;
    text-decoration: none;
  }
  .sec-tab[aria-selected="true"] {
    background: var(--primary-soft);
    border-color: var(--primary-border);
    color: var(--ink);
  }
  .saved-section {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .sub-head {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--ink);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .count-chip {
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-2);
  }
  .saved-strip {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 314px), 1fr));
    gap: 16px;
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .saved-card {
    background: var(--surface-1);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-lg);
    overflow: hidden;
  }
  .saved-open {
    width: 100%;
    border: 0;
    background: transparent;
    padding: 12px 14px;
    display: flex;
    align-items: center;
    gap: 16px;
    text-align: left;
    cursor: pointer;
  }
  .saved-open:hover {
    background: var(--surface-2);
  }
  .saved-thumb {
    position: relative;
    width: min(40%, 160px);
    flex-shrink: 0;
    display: block;
  }
  .saved-meta {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .saved-title {
    font-size: 16px;
    font-weight: 700;
    color: var(--ink);
    line-height: 1.45;
  }
  .saved-sub {
    font-size: 13px;
    color: var(--ink-2);
  }
  .saved-badge {
    font-size: 13px;
    font-weight: 600;
    color: var(--primary-text);
  }

  /* Add Studio */
  .add-studio {
    background: var(--surface-1);
    border: 1px solid var(--primary-border);
    border-radius: var(--r-xl);
    padding: 24px 26px;
    display: flex;
    flex-direction: column;
    gap: 20px;
    max-width: 1080px;
  }
  .studio-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--border);
  }
  .studio-title-wrap {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .studio-head > button {
    flex-shrink: 0;
  }
  .target-pill {
    min-width: 0;
    overflow-wrap: anywhere;
    padding: 3px 10px;
    border-radius: 14px;
    background: var(--primary-soft);
    border: 1px solid var(--primary-border);
    color: var(--primary-text);
    font-size: 13px;
    font-weight: 700;
  }
  .studio-title {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    line-height: 1.35;
  }
  .studio-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 20px;
    align-items: start;
  }
  .studio-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    padding: 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .card-title {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
  }
  .field-label {
    display: flex;
    flex-direction: column;
    gap: 7px;
    font-size: 14px;
    font-weight: 600;
    color: var(--ink-2);
  }
  .field-input {
    width: 100%;
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-strong);
    background: var(--surface-1);
    color: var(--ink);
    font-size: 15px;
  }
  .field-input::placeholder {
    color: var(--ink-3);
  }

  /* Edit Mode */
  .edit-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.45fr) minmax(340px, 0.85fr);
    gap: 24px;
    align-items: start;
  }
  .edit-grid.single {
    grid-template-columns: minmax(0, 1fr);
    max-width: 980px;
  }
  .pane-section {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
  }
  .section-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
  }
  .section-title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--ink);
  }
  .section-sub {
    font-size: 13px;
    color: var(--ink-3);
  }
  .video-edit-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .video-edit-item {
    background: var(--surface-1);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-xl);
    padding: 18px 20px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .video-info {
    display: flex;
    align-items: center;
    gap: 16px;
    min-width: 0;
    /* Reserve the handle, thumbnail, gaps and a readable text column before fitting actions. */
    flex: 1 1 400px;
  }
  .video-thumb {
    position: relative;
    width: 152px;
    flex-shrink: 0;
    display: block;
  }
  .video-meta {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .video-sub {
    font-size: 14px;
    color: var(--ink-2);
  }
  .video-url {
    display: block;
    font-size: 13px;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
  .video-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .inspector-card {
    background: var(--surface-1);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-xl);
    padding: 22px 24px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .inspector-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .danger-zone {
    padding-top: 16px;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .danger-copy {
    margin: 0;
    font-size: 14px;
    line-height: 1.65;
    color: var(--ink-2);
  }

  @media (max-width: 1220px) {
    .video-open {
      grid-template-columns: 240px minmax(0, 1fr);
      gap: 18px;
    }
    .edit-grid,
    .studio-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  @container (width < 540px) {
    .video-open {
      grid-template-columns: minmax(0, 1fr);
      padding: 14px;
      gap: 14px;
    }
  }
  @container (width < 260px) {
    .thumb-play {
      display: none;
    }
  }
  @media (max-width: 767px) {
    .library-rail {
      display: contents;
    }
    .lib-shell {
      display: flex;
      flex-direction: column;
      min-height: auto;
      width: 100%;
      max-width: 100%;
    }
    .rail-brand {
      background: transparent;
      border: 0;
      padding: 16px 16px 6px;
    }
    .rail-title {
      font-size: 24px;
    }
    .rail-badge {
      display: none;
    }
    .lib-toolbar {
      order: 1;
      padding: 6px 16px 10px;
      border-bottom: 0;
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
    }
    .lib-shell:is(.is-editing, .is-adding) .lib-toolbar {
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
    }
    .toolbar-heading {
      display: none;
    }
    .lib-shell:is(.is-editing, .is-adding) .toolbar-heading {
      display: flex;
    }
    .active-heading {
      font-size: 18px;
    }
    .toolbar-controls {
      min-width: 0;
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
    }
    .lib-shell:is(.is-editing, .is-adding) .toolbar-controls {
      flex: 0 0 auto;
    }
    .toolbar-actions {
      order: -1;
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .lib-shell.is-adding .playlist-rail {
      order: 0;
    }
    .toolbar-actions:has(> :only-child) {
      grid-template-columns: 1fr;
    }
    .toolbar-actions :global(.vto-btn) {
      width: 100%;
    }
    .search-wrap {
      max-width: none;
      width: 100%;
      min-width: 0;
    }
    .search-input {
      height: 44px;
      font-size: 16px;
    }

    .playlist-rail {
      order: 2;
      background: transparent;
      border-right: 0;
      padding: 4px 16px 8px;
      gap: 10px;
    }
    .section-head {
      flex-direction: column;
      align-items: start;
      gap: 4px;
    }
    .lib-shell:not(.is-editing) .rail-section-label,
    .rail-summary {
      display: none;
    }
    .lib-shell:not(.is-editing) .playlist-list {
      flex-direction: row;
      overflow-x: auto;
      gap: 8px;
      padding-bottom: 2px;
      scrollbar-width: none;
    }
    .lib-shell:not(.is-editing) .playlist-list::-webkit-scrollbar {
      display: none;
    }
    .lib-shell:not(.is-editing) .pl-row {
      flex-shrink: 0;
      max-width: 100%;
    }
    .lib-shell:not(.is-editing) .playlist-btn {
      width: auto;
      min-height: 44px;
      padding: 8px 14px;
      background: var(--surface-1);
      border-color: var(--border);
    }
    .lib-shell:not(.is-editing) .playlist-btn[aria-current="true"] {
      box-shadow: none;
    }
    .lib-shell:not(.is-editing) .pl-thumb {
      display: none;
    }
    .lib-shell:not(.is-editing) .pl-text {
      flex-direction: row;
      align-items: baseline;
      gap: 6px;
    }
    .video-info:has(.lead-slot) {
      grid-template-columns: 44px 96px minmax(0, 1fr);
      gap: 8px;
    }
    .pl-reorder {
      padding-left: 0;
    }

    .lib-content {
      order: 3;
      padding: 8px 16px 0;
      gap: 16px;
    }
    .video-open {
      grid-template-columns: 1fr;
    }
    .section-tabs {
      width: 100%;
      display: grid;
      grid-template-columns: 1fr 1fr;
    }
    .saved-strip {
      grid-template-columns: 1fr;
    }
    .saved-thumb {
      width: 120px;
    }
    .add-studio {
      padding: 16px;
      gap: 16px;
      border-radius: var(--r-lg);
    }
    .studio-head {
      padding-bottom: 12px;
    }
    .studio-title {
      font-size: 17px;
    }
    .studio-card {
      padding: 14px;
      gap: 12px;
    }
    .field-input {
      font-size: 16px;
    }
    .studio-card :global(.vto-btn) {
      width: 100%;
    }
    .video-edit-item {
      padding: 14px;
      flex-direction: column;
      align-items: stretch;
      gap: 14px;
      width: 100%;
      max-width: 100%;
      min-width: 0;
      overflow: hidden;
    }
    .video-info {
      flex: none;
      display: grid;
      grid-template-columns: 96px minmax(0, 1fr);
      align-items: start;
      gap: 12px;
      width: 100%;
      max-width: 100%;
      min-width: 0;
    }
    .video-thumb {
      width: 96px;
    }
    .video-meta {
      min-width: 0;
      max-width: 100%;
      overflow: hidden;
    }
    .video-actions {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      width: 100%;
      max-width: 100%;
    }
    .video-actions :global(.vto-btn) {
      width: 100%;
      min-width: 0;
      padding: 0 8px;
      font-size: 14px;
    }
    .inspector-card {
      padding: 18px 16px;
    }
    .inspector-actions :global(.vto-btn),
    .danger-zone :global(.vto-btn) {
      width: 100%;
    }
  }
</style>
