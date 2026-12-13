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
  let activeSection = $state('sec-gemini');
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
  <aside class="index-rail" aria-label="설정 항목">
    <div class="rail-top">
      <h1 class="page-title">설정</h1>
      <p class="page-sub">API 키, 계정 연결 및 앱 업데이트</p>
    </div>
    <ul class="index-list">
      <li><a class="index-link" class:active={activeSection === 'sec-gemini'} href="#sec-gemini" onclick={() => (activeSection = 'sec-gemini')}><span>Gemini 개인키</span><span class="idx-pill" class:idx-pill-muted={!s.key_set}>{keyStatus(s.key_set)}</span></a></li>
      <li><a class="index-link" class:active={activeSection === 'sec-yt-key'} href="#sec-yt-key" onclick={() => (activeSection = 'sec-yt-key')}><span>YouTube Data API 키</span><span class="idx-pill" class:idx-pill-muted={!s.youtube_key_set}>{keyStatus(s.youtube_key_set)}</span></a></li>
      <li><a class="index-link" class:active={activeSection === 'sec-yt-login'} href="#sec-yt-login" onclick={() => (activeSection = 'sec-yt-login')}><span>유튜브 로그인</span><span class="idx-pill idx-pill-muted">세션</span></a></li>
      <li><a class="index-link" class:active={activeSection === 'sec-google'} href="#sec-google" onclick={() => (activeSection = 'sec-google')}><span>Google 앱 계정</span><span class="idx-pill idx-pill-muted">동기화</span></a></li>
      <li><a class="index-link" class:active={activeSection === 'sec-updates'} href="#sec-updates" onclick={() => (activeSection = 'sec-updates')}><span>앱 업데이트</span><span class="idx-pill idx-pill-muted">확인</span></a></li>
    </ul>
    <div class="rail-foot">
      <span>개인키는 이 기기에만 보관됩니다.</span>
    </div>
  </aside>

  <div class="settings-main">
    <!-- Group 1: API Keys side-by-side -->
    <div class="group-block">
      <p class="group-label">API 키 관리</p>
      <div class="card-grid">
        <section id="sec-gemini" class="settings-card settings-section" aria-busy={screen === 'loading'}>
          <div class="card-head">
            <div class="card-title-row">
              <h2 class="card-title">Gemini 개인키</h2>
              <span class="state-chip" class:state-chip-neutral={!s.key_set}>{keyStatus(s.key_set)}</span>
            </div>
            <p class="card-desc">개인키는 이 기기에만 저장됩니다. 번역 비용은 개인키 주인에게 청구됩니다.</p>
          </div>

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

          {#if screen === 'loading'}
            <dl class="meta-dl">
              <dt>저장된 개인키</dt>
              <dd><span class="inline-block h-4 w-32 animate-pulse rounded bg-ink/20"></span></dd>
              <dt>번역 모듈</dt>
              <dd><span class="inline-block h-4 w-40 animate-pulse rounded bg-ink/20"></span></dd>
            </dl>
          {:else if screen !== 'error'}
            {#if !s.key_set}
              <p class="flex items-center gap-2 text-sm text-[var(--ink-2)]">
                <svg aria-hidden="true" viewBox="0 0 16 16" class="size-4 shrink-0" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="7" /><path d="M8 7v4.5M8 4.5v.01" stroke-linecap="round" /></svg>
                <span>개인키를 넣어야 영상감지 버튼이 작업을 시작합니다</span>
              </p>
            {/if}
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

          <div class="card-foot" style="justify-content:flex-end;">
            {#if asking === 'delete'}
              {@render confirmRow('delete', '개인키를 지울까요?', '지우기', 'delete-api-key')}
            {:else}
              <button type="button" data-feature="delete-api-key" class="vto-btn vto-btn-ghost" disabled={!s.key_set || screen !== 'ready'} onclick={() => ask('delete')}>
                개인키 지우기
              </button>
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
      <div class="card-grid">
        <section id="sec-yt-login" class="settings-card settings-section">
          <div class="card-head">
            <div class="card-title-row">
              <h2 class="card-title">유튜브 로그인</h2>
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
      <p role="status" class="rounded-[10px] border border-[var(--border)] bg-[var(--surface-1)] px-4 py-3 text-sm {failed ? 'text-accent border-[var(--accent-border)]' : 'text-[var(--ink-2)]'}">{failed || done}</p>
    {/if}

    <!-- Group 3: Updates & Privacy full width -->
    <div class="group-block">
      <p class="group-label">앱 정보</p>
      <section id="sec-updates" class="settings-card settings-section" aria-label="앱 업데이트">
        <div class="update-row">
          <div class="card-head">
            <h2 class="card-title">앱 업데이트</h2>
          </div>
          <button type="button" class="vto-btn vto-btn-tinted min-h-11" onclick={() => window.dispatchEvent(new Event('vto-check-updates'))}>업데이트 확인</button>
        </div>
        <footer class="card-foot">
          <span class="foot-copy">최신 승인 버전 확인 준비됨</span>
          <div>
            {#if inApp()}
              <button type="button" class="privacy-link" disabled={privacyOpening} onclick={openPrivacy}>개인정보처리방침</button>
            {:else}
              <a class="privacy-link" href="https://littlebitai.github.io/video-translate-overlay-2/privacy.html" target="_blank" rel="noopener noreferrer">개인정보처리방침</a>
            {/if}
            {#if privacyError}<p class="mt-2 text-sm text-accent" role="alert">{privacyError}</p>{/if}
          </div>
        </footer>
      </section>
    </div>
  </div>
</main>

<style>
  .settings-shell {
    width: 100%;
    display: grid;
    grid-template-columns: 260px minmax(0, 1fr);
    min-height: calc(100dvh - 52px);
  }
  .index-rail {
    background: var(--surface-1);
    border-right: 1px solid var(--border);
    padding: 22px 18px 28px;
    display: flex;
    flex-direction: column;
    gap: 20px;
    position: sticky;
    top: 52px;
    height: calc(100dvh - 52px);
    overflow-y: auto;
  }
  .rail-top {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 0 8px;
  }
  .page-title {
    margin: 0;
    font-size: 24px;
    font-weight: 700;
    line-height: 1.3;
    letter-spacing: 0.01em;
  }
  .page-sub {
    font-size: 13px;
    color: var(--ink-3);
    line-height: 1.55;
  }
  .index-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .index-link {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 42px;
    padding: 0 12px;
    border-radius: var(--r-md);
    border: 1px solid transparent;
    text-decoration: none;
    font-size: 14px;
    font-weight: 500;
    color: var(--ink-2);
    transition: background 0.15s, color 0.15s, border-color 0.15s;
  }
  .index-link:hover {
    background: var(--surface-2);
    color: var(--ink);
  }
  .index-link.active {
    background: var(--primary-soft);
    border-color: var(--primary-border);
    color: var(--ink);
    font-weight: 700;
  }
  .idx-pill {
    font-size: 12px;
    font-weight: 600;
    color: var(--primary-text);
    flex-shrink: 0;
  }
  .idx-pill-muted {
    color: var(--ink-3);
  }
  .rail-foot {
    margin-top: auto;
    padding: 14px 12px 0;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    color: var(--ink-3);
  }

  .settings-main {
    padding: 24px 32px 48px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 24px;
  }
  .group-block {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .group-label {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
    color: var(--ink-3);
    letter-spacing: 0.04em;
    padding-left: 2px;
  }
  .card-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 20px;
    align-items: stretch;
  }

  :global(.settings-card) {
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    padding: 24px 26px;
    display: flex;
    flex-direction: column;
    gap: 18px;
    scroll-margin-top: 76px;
    min-width: 0;
  }
  :global(.settings-card .card-head) {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  :global(.settings-card .card-title-row) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  :global(.settings-card .card-title) {
    margin: 0;
    font-size: 19px;
    font-weight: 700;
    line-height: 1.35;
    letter-spacing: 0.01em;
  }
  :global(.settings-card .state-chip) {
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
  :global(.settings-card .state-chip-neutral) {
    background: var(--surface-2);
    border-color: var(--border-strong);
    color: var(--ink-2);
  }
  :global(.settings-card .card-desc) {
    font-size: 15px;
    line-height: 1.7;
    color: var(--ink-2);
    max-width: 68ch;
  }
  :global(.settings-card .key-form) {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  :global(.settings-card .field-input) {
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
  :global(.settings-card .field-input::placeholder) {
    color: var(--ink-3);
  }
  :global(.settings-card .meta-dl) {
    margin: 0;
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr);
    gap: 10px 18px;
    padding: 16px 18px;
    border-radius: var(--r-md);
    background: var(--surface);
    border: 1px solid var(--border);
    font-size: 14px;
    line-height: 1.6;
  }
  :global(.settings-card .meta-dl dt) {
    color: var(--ink-3);
    font-weight: 500;
  }
  :global(.settings-card .meta-dl dd) {
    margin: 0;
    color: var(--ink);
  }
  :global(.settings-card .mono) {
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
    letter-spacing: 0.03em;
  }
  :global(.settings-card .muted-note) {
    color: var(--ink-3);
    margin-left: 10px;
    font-family: var(--font-sans);
    letter-spacing: 0.02em;
  }
  :global(.settings-card .card-foot) {
    margin-top: auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding-top: 16px;
    border-top: 1px solid var(--border);
  }
  :global(.settings-card .action-row) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    margin-top: auto;
  }
  :global(.settings-card .status-box) {
    padding: 16px 18px;
    border-radius: var(--r-md);
    background: var(--surface);
    border: 1px solid var(--border);
    font-size: 15px;
    line-height: 1.65;
    color: var(--ink-2);
    margin-top: auto;
  }

  .foot-copy {
    font-size: 14px;
    color: var(--ink-2);
    line-height: 1.65;
  }
  .update-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 18px;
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

  @media (max-width: 1180px) {
    .card-grid {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 767px) {
    .settings-shell {
      display: flex;
      flex-direction: column;
      min-height: auto;
    }
    .index-rail {
      position: static;
      height: auto;
      background: transparent;
      border-right: 0;
      padding: 20px 16px 6px;
      gap: 12px;
    }
    .rail-top {
      padding: 0;
    }
    .page-sub,
    .rail-foot,
    .idx-pill {
      display: none;
    }
    .index-list {
      flex-direction: row;
      flex-wrap: wrap;
      overflow-x: visible;
      gap: 8px;
      padding-bottom: 0;
    }
    .index-link {
      min-height: 44px;
      padding: 0 12px;
      font-size: 13px;
      white-space: nowrap;
      background: var(--surface-1);
      border-color: var(--border);
    }
    .settings-main {
      padding: 12px 16px 24px;
      gap: 18px;
    }
    :global(.settings-card) {
      padding: 18px 16px;
      gap: 16px;
    }
    :global(.settings-card .key-form) {
      flex-direction: column;
      align-items: stretch;
    }
    :global(.settings-card .field-input) {
      width: 100%;
      font-size: 16px;
    }
    :global(.settings-card .key-form .vto-btn),
    :global(.settings-card .card-foot .vto-btn),
    :global(.settings-card .action-row .vto-btn),
    .update-row :global(.vto-btn) {
      width: 100%;
    }
    :global(.settings-card .meta-dl) {
      grid-template-columns: 1fr;
      gap: 4px;
    }
    :global(.settings-card .meta-dl dt) {
      margin-top: 8px;
    }
    :global(.settings-card .meta-dl dt:first-child) {
      margin-top: 0;
    }
    :global(.settings-card .muted-note) {
      display: block;
      margin-left: 0;
      margin-top: 4px;
    }
    :global(.settings-card .card-foot) {
      flex-direction: column;
      align-items: stretch;
      gap: 12px;
    }
    :global(.settings-card .action-row) {
      flex-direction: column;
      align-items: stretch;
    }
    .update-row {
      flex-direction: column;
      align-items: stretch;
    }
  }
</style>
