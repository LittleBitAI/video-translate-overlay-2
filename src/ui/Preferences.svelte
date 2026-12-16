<!-- S2 `/preferences`: put in or delete the Gemini key, and sign out of YouTube. -->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { inApp, request } from './api';
  import { go } from './router.svelte';
  import Nav from './Nav.svelte';
  import GoogleAccount from './GoogleAccount.svelte';
  import YouTubeKey from './YouTubeKey.svelte';

  type Settings = { key_set: boolean; key_masked: string | null; translation_model: string; youtube_key_set?: boolean; youtube_key_masked?: string | null };

  let screen = $state<'loading' | 'error' | 'ready'>('loading');
  let s = $state<Settings>({ key_set: false, key_masked: null, translation_model: '' });

  function keyStatus(saved?: boolean) {
    if (screen === 'loading') return '확인 중';
    if (screen === 'error') return '확인 불가';
    return saved ? '저장됨' : '미설정';
  }

  let key = $state('');
  let saving = $state(false);
  let keyError = $state('');
  let keySaved = $state(false);

  let asking = $state<'delete' | 'logout' | null>(null);
  let busy = $state(false);
  let done = $state('');
  let failed = $state('');
  let connecting = $state(false);
  let connectionGeneration = 0;
  let privacyOpening = $state(false);
  let privacyError = $state('');
  let privacyGeneration = 0;
  const youtubeSignIn = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F';

  async function connectYoutube() {
    const generation = ++connectionGeneration;
    connecting = true;
    done = '';
    failed = '';
    const r = await request('POST', '/browser/open', { url: youtubeSignIn });
    if (generation !== connectionGeneration) return;
    connecting = false;
    if (r.status === 200) go('/');
    else failed = r.body?.message ?? '유튜브 계정 화면을 열지 못했습니다. 다시 시도해 주세요.';
  }

  onDestroy(() => { connectionGeneration++; privacyGeneration++; });

  async function openPrivacy() {
    if (privacyOpening) return;
    const generation = privacyGeneration;
    privacyOpening = true;
    privacyError = '';
    const result = await request('POST', '/privacy/open');
    if (generation !== privacyGeneration) return;
    privacyOpening = false;
    if (result.status !== 200) privacyError = '개인정보처리방침을 열지 못했습니다. 다시 시도해 주세요.';
  }

  async function load() {
    screen = 'loading';
    const r = await request('GET', '/settings');
    if (r.status !== 200) {
      screen = 'error';
      return;
    }
    s = r.body;
    screen = 'ready';
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    keyError = '';
    keySaved = false;
    if (!key.trim()) {
      keyError = '개인키를 넣어 주세요.';
      return;
    }
    saving = true;
    const r = await request('PUT', '/settings/api-key', { api_key: key });
    saving = false;
    if (r.status === 200) {
      s = { ...s, key_set: true, key_masked: r.body.key_masked };
      key = '';
      keySaved = true;
      if (screen === 'error') load();
    } else if (r.body?.error === 'key_rejected' || r.status === 401) {
      keyError = '쓸 수 없는 개인키입니다';
    } else if (r.body?.error === 'gemini_unreachable' || r.status === 503 || r.status === 0) {
      keyError = '지금은 확인할 수 없습니다. 잠시 뒤에 다시 눌러 주세요';
    } else {
      keyError = r.body?.message ?? `개인키를 저장하지 못했습니다 (${r.status}).`;
    }
  }

  async function confirm() {
    const what = asking;
    busy = true;
    failed = '';
    const r = what === 'delete' ? await request('DELETE', '/settings/api-key') : await request('DELETE', '/browser/site-data');
    busy = false;
    asking = null;
    if (r.status !== 200) {
      failed = r.body?.message ?? `하지 못했습니다 (${r.status}).`;
      return;
    }
    if (what === 'delete') {
      s = { ...s, key_set: false, key_masked: null };
      keySaved = false;
      done = '개인키를 이 기기에서 지웠습니다.';
    } else {
      done = '유튜브에서 로그아웃했습니다. 다음에 유튜브를 열면 구글의 로그인 화면이 다시 뜹니다.';
    }
  }

  function ask(what: 'delete' | 'logout') {
    asking = what;
    done = '';
    failed = '';
  }

  onMount(() => {
    document.title = '설정 · 영상 번역 오버레이';
    load();
  });
</script>

{#snippet confirmRow(what: 'delete' | 'logout', question: string, yes: string, feature: string)}
  <div role="alertdialog" aria-label={question} class="flex w-full flex-wrap items-center gap-2 rounded-[10px] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3">
    <p class="min-w-0 flex-1 text-base text-ink">{question}</p>
    <button type="button" data-feature={feature} class="vto-btn vto-btn-danger !bg-accent !text-[var(--primary-ink)] !font-bold" disabled={busy} onclick={confirm}>
      {yes}
    </button>
    <button type="button" class="vto-btn vto-btn-ghost" disabled={busy} onclick={() => (asking = null)}>그만두기</button>
  </div>
{/snippet}

<Nav />

<main class="settings-shell">
  <header class="settings-header">
    <h1 class="page-title">설정</h1>
    <p>개인키는 이 기기에만 보관됩니다.</p>
  </header>

  <div class="settings-main">
    <!-- Group 1: API Keys side-by-side -->
    <div class="group-block">
      <p class="group-label">API 키 관리</p>
      <div class="section-grid key-grid">
        <section id="sec-gemini" class="settings-section" aria-busy={screen === 'loading'}>
          <div class="section-head">
            <div class="title-row">
              <h2 class="section-title">Gemini 개인키</h2>
              <span class="state-chip" class:state-chip-neutral={!s.key_set}>{keyStatus(s.key_set)}</span>
            </div>
            <p class="section-desc">개인키는 이 기기에만 저장됩니다. 번역 비용은 개인키 주인에게 청구됩니다.</p>
          </div>

          <div class="key-body">
            {#if screen === 'error'}
              <!-- The saved settings did not load: its own box, apart from the field, whose place is for a key's own errors. -->
              <div role="alert" class="flex flex-wrap items-center gap-2 rounded-[10px] border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3">
                <p class="min-w-0 flex-1 text-sm text-accent">설정을 불러오지 못했습니다. 잠시 뒤에 다시 눌러 주세요.</p>
                <button type="button" class="vto-btn vto-btn-ghost text-accent" onclick={load}>다시 불러오기</button>
              </div>
            {/if}

            <form class="key-form" onsubmit={save} novalidate>
              <label for="api-key" class="sr-only">Gemini 개인키</label>
              <input
                id="api-key"
                data-feature="set-api-key"
                class="field-input {keyError ? '!border-accent' : ''}"
                type="password"
                autocomplete="off"
                spellcheck="false"
                placeholder="개인키 붙여 넣기"
                aria-describedby="key-message"
                aria-invalid={keyError ? 'true' : undefined}
                disabled={saving || screen === 'loading'}
                bind:value={key}
              />
              <button
                data-feature="set-api-key"
                class="vto-btn vto-btn-primary md:min-w-[124px] {saving ? 'cursor-wait' : ''}"
                disabled={saving || screen === 'loading'}
              >
                {#if saving}
                  <span class="size-4 animate-spin rounded-full border-2 border-[var(--primary-ink)] border-t-transparent" aria-hidden="true"></span>확인하는 중
                {:else}
                  저장
                {/if}
              </button>
            </form>
            {#if keyError || keySaved}
              <p id="key-message" role={keyError ? 'alert' : 'status'} class="text-sm {keyError ? 'text-accent' : 'text-[var(--primary-text)]'}">
                {#if keyError}{keyError}{:else if keySaved}Gemini가 확인한 개인키를 저장했습니다.{/if}
              </p>
            {:else}
              <p id="key-message" class="sr-only"></p>
            {/if}

            <div class="key-details">
              {#if screen === 'loading'}
                <dl class="meta-dl">
                  <dt>저장된 개인키</dt>
                  <dd><span class="inline-block h-4 w-32 animate-pulse rounded bg-ink/20"></span></dd>
                  <dt>번역 모듈</dt>
                  <dd><span class="inline-block h-4 w-40 animate-pulse rounded bg-ink/20"></span></dd>
                </dl>
              {:else if screen !== 'error'}
                <dl class="meta-dl">
                  <dt>저장된 개인키</dt>
                  {#if s.key_set}
                    <dd class="mono break-all">{s.key_masked} <span class="muted-note">끝 네 글자만 보입니다</span></dd>
                  {:else}
                    <dd class="text-[var(--ink-3)]">없음</dd>
                  {/if}
                  <dt>번역 모듈</dt>
                  <dd class="mono">{s.translation_model}</dd>
                </dl>
              {/if}
              {#if asking === 'delete'}
                {@render confirmRow('delete', '개인키를 지울까요?', '지우기', 'delete-api-key')}
              {:else}
                <button type="button" data-feature="delete-api-key" class="vto-btn vto-btn-ghost" disabled={!s.key_set || screen !== 'ready'} onclick={() => ask('delete')}>
                  개인키 지우기
                </button>
              {/if}
            </div>
            {#if screen === 'ready' && !s.key_set}
              <p class="flex items-center gap-2 text-sm text-[var(--ink-2)]">
                <svg aria-hidden="true" viewBox="0 0 16 16" class="size-4 shrink-0" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="7" /><path d="M8 7v4.5M8 4.5v.01" stroke-linecap="round" /></svg>
                <span>개인키를 넣어야 영상감지 버튼이 작업을 시작합니다</span>
              </p>
            {/if}
          </div>
        </section>

        <YouTubeKey
          saved={s.youtube_key_set === true}
          badge={keyStatus(s.youtube_key_set)}
          masked={s.youtube_key_masked}
          ready={screen === 'ready'}
          onchanged={(saved, masked) => (s = { ...s, youtube_key_set: saved, youtube_key_masked: masked })}
        />
      </div>
    </div>

    <!-- Group 2: Accounts side-by-side -->
    <div class="group-block">
      <p class="group-label">계정 및 동기화</p>
      <div class="section-grid">
        <section id="sec-yt-login" class="settings-section">
          <div class="section-head">
            <div class="title-row">
              <h2 class="section-title">유튜브 로그인</h2>
              <span class="state-chip state-chip-neutral">웹 세션</span>
            </div>
          </div>
          <div class="action-row">
            {#if inApp()}
              <button type="button" class="vto-btn vto-btn-tinted" disabled={connecting || busy || screen !== 'ready'} onclick={connectYoutube}>
                {connecting ? '계정 화면 여는 중' : '유튜브 계정 연결'}
              </button>
            {:else}
              <a class="vto-btn vto-btn-tinted" href={youtubeSignIn} target="_blank" rel="noopener noreferrer">유튜브 계정 연결</a>
            {/if}
            {#if asking === 'logout'}
              {@render confirmRow('logout', '유튜브에서 로그아웃할까요?', '로그아웃', 'youtube-logout')}
            {:else}
              <button type="button" data-feature="youtube-logout" class="vto-btn vto-btn-ghost" disabled={connecting || busy || screen !== 'ready'} onclick={() => ask('logout')}>
                유튜브 로그아웃
              </button>
            {/if}
          </div>
        </section>

        <GoogleAccount />
      </div>
    </div>

    {#if done || failed}
      <p role="status" class="text-sm {failed ? 'text-accent' : 'text-[var(--ink-2)]'}">{failed || done}</p>
    {/if}

    <!-- Group 3: Updates & Privacy full width -->
    <div class="group-block">
      <p class="group-label">앱 정보</p>
      <section id="sec-updates" class="settings-section updates" aria-label="앱 업데이트">
        <div class="update-row">
          <div class="section-head">
            <h2 class="section-title">앱 업데이트</h2>
            <p class="section-desc">최신 승인 버전 확인 준비됨</p>
          </div>
          <button type="button" class="vto-btn vto-btn-tinted min-h-11" onclick={() => window.dispatchEvent(new Event('vto-check-updates'))}>업데이트 확인</button>
        </div>
        <footer>
          {#if inApp()}
            <button type="button" class="privacy-link" disabled={privacyOpening} onclick={openPrivacy}>개인정보처리방침</button>
          {:else}
            <a class="privacy-link" href="https://littlebitai.github.io/video-translate-overlay-2/privacy.html" target="_blank" rel="noopener noreferrer">개인정보처리방침</a>
          {/if}
          {#if privacyError}<p class="mt-2 text-sm text-accent" role="alert">{privacyError}</p>{/if}
        </footer>
      </section>
    </div>
  </div>
</main>

<style>
  .settings-shell {
    padding: 0 16px 16px;
  }
  .settings-header {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 16px;
    padding-block: 14px;
    font-size: 14px;
    color: var(--ink-3);
  }
  .page-title {
    font-size: 24px;
    font-weight: 700;
    line-height: 1.3;
    color: var(--ink);
  }
  .group-block {
    border-top: 1px solid var(--border);
    padding-block: 12px;
  }
  .group-block:last-child {
    padding-bottom: 0;
  }
  .group-label {
    margin-bottom: 8px;
    font-size: 13px;
    font-weight: 700;
    line-height: 1.4;
    color: var(--primary-text);
    letter-spacing: 0.04em;
  }
  .section-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .section-grid > :global(section:first-child) {
    padding-inline-end: 24px;
  }
  .section-grid > :global(section + section) {
    border-inline-start: 1px solid var(--border);
    padding-inline-start: 24px;
  }
  :global(.settings-section),
  :global(.settings-section .key-body) {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  @media (min-width: 960px) {
    .key-grid > :global(section) {
      display: grid;
      grid-row: span 2;
      grid-template-rows: subgrid;
      grid-template-columns: minmax(0, 1fr);
    }
  }
  :global(.settings-section .section-head) {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  :global(.settings-section .title-row) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
  }
  :global(.settings-section .section-title) {
    margin: 0;
    font-size: 19px;
    font-weight: 700;
    line-height: 1.35;
    letter-spacing: 0.01em;
  }
  :global(.settings-section .state-chip) {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    border-radius: 999px;
    background: var(--primary-soft);
    border: 1px solid var(--primary-border);
    color: var(--primary-text);
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
  }
  :global(.settings-section .state-chip-neutral) {
    background: var(--surface-2);
    border-color: var(--border-strong);
    color: var(--ink-2);
  }
  :global(.settings-section .section-desc),
  :global(.settings-section .status-box) {
    font-size: 14px;
    line-height: 1.5;
    text-wrap: pretty;
    color: var(--ink-2);
  }
  :global(.settings-section .key-form) {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  :global(.settings-section .field-input) {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    padding: 0 14px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-strong);
    background: var(--surface);
    color: var(--ink);
    font-size: 15px;
  }
  :global(.settings-section .field-input::placeholder) {
    color: var(--ink-3);
  }
  :global(.settings-section .key-details) {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: flex-end;
    gap: 12px;
  }
  :global(.settings-section .meta-dl) {
    flex: 1;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 4px 16px;
    font-size: 14px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  :global(.settings-section .meta-dl dt) {
    color: var(--ink-3);
    font-weight: 500;
  }
  :global(.settings-section .meta-dl dd) {
    margin: 0;
    color: var(--ink);
  }
  :global(.settings-section .mono) {
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
    letter-spacing: 0.03em;
  }
  :global(.settings-section .muted-note) {
    color: var(--ink-3);
    display: inline-block;
    word-break: keep-all;
    margin-inline-start: 10px;
    font-family: var(--font-sans);
    letter-spacing: 0.02em;
  }
  :global(.settings-section .action-row),
  .settings-section.updates,
  .update-row {
    display: flex;
    flex-flow: row wrap;
    align-items: center;
    gap: 12px;
  }
  .settings-section.updates {
    justify-content: space-between;
  }
  .update-row {
    gap: 20px;
  }
  .privacy-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    font-size: 14px;
    font-weight: 600;
    color: var(--primary-text);
    text-decoration: underline;
    text-underline-offset: 4px;
    background: transparent;
    border: 0;
    cursor: pointer;
  }
  .privacy-link:hover {
    color: var(--ink);
  }

  @media (min-height: 900px) and (min-width: 960px) {
    .settings-header {
      padding-block: 24px;
    }
    .group-block {
      padding-block: 28px;
    }
    .group-label {
      margin-bottom: 16px;
    }
    :global(.settings-section),
    :global(.settings-section .key-body) {
      gap: 16px;
    }
  }
  @media (max-width: 959px) {
    .section-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .section-grid > :global(section:first-child) {
      padding-inline-end: 0;
      padding-bottom: 16px;
    }
    .section-grid > :global(section + section) {
      padding-inline-start: 0;
      padding-top: 16px;
      border-inline-start: 0;
      border-top: 1px solid var(--border);
    }
  }
  @media (max-width: 767px) {
    .settings-shell {
      padding-bottom: 0;
    }
    :global(.settings-section .key-form),
    :global(.settings-section .key-details),
    :global(.settings-section .action-row),
    .settings-section.updates,
    .update-row {
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
    }
    :global(.settings-section .field-input) {
      width: 100%;
      font-size: 16px;
    }
    :global(.settings-section .vto-btn) {
      width: 100%;
    }
    :global(.settings-section .muted-note) {
      display: block;
      margin-inline-start: 0;
    }
  }
</style>
