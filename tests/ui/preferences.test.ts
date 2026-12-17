// S2 `/preferences`: its states, saving a key (checked by Gemini first, the
// value kept when it is refused), deleting it and signing out of YouTube,
// each asked once more.
import { expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import '../../src/ui/app.css';
import { $, $$, api, button, calls, features, open, text, type } from './fake';

const NONE = { key_set: false, key_masked: null, translation_model: 'gemini-3.1-flash-lite', favorite_voice_available: false };
const KEY = 'AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4OWXYZ';

test.each([
  [400, 'bad_key', 'Gemini API 키 모양이 아닙니다.'],
  [403, 'key_restricted', '개인키의 API·웹사이트·IP·프로젝트 제한과 Gemini API 사용 설정을 확인해 주세요.'],
  [403, 'model_unavailable', '이 프로젝트에서 gemini-3.1-flash-lite 모델을 사용할 수 없습니다.'],
  [429, 'rate_limited', 'Gemini 요청 한도에 도달했습니다. 할당량을 확인하고 잠시 뒤에 다시 눌러 주세요.'],
  [0, 'unreachable', '지금은 확인할 수 없습니다. 잠시 뒤에 다시 눌러 주세요'],
])('save preserves the key and displays its cause: %s %s', async (status, error, message) => {
  api(c => c.method === 'GET' ? [200, NONE] : [Number(status), {error, message}]);
  const s2 = open('/preferences');
  await vi.waitFor(() => expect(button(s2, '저장').disabled).toBe(false));
  const input = $(s2, '#api-key') as HTMLInputElement;
  type(input, KEY);
  button(s2, '저장').click();
  await vi.waitFor(() => expect(text($(s2, '#key-message')!)).toBe(message));
  expect(input.value).toBe(KEY);
  expect(input.getAttribute('aria-invalid')).toBe('true');
});

test('YouTube sign-in from settings reveals the native stage once the page opens', async () => {
  let release: (value: unknown) => void = () => {};
  const url = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F';
  const placements: unknown[] = [];
  vi.stubGlobal('__TAURI_INTERNALS__', {
    invoke: (command: string, args: unknown) => {
      if (command === 'get_browser') return Promise.resolve({ url, job: null, account_generation: 0 });
      if (command === 'stage_bounds') { placements.push(args); return Promise.resolve(); }
      if (command !== 'browser_open' && command !== 'get_settings' && command !== 'get_google_account') return Promise.resolve({});
      if (command === 'get_settings') return Promise.resolve(NONE);
      if (command === 'get_google_account') return Promise.resolve({ generation: 0, state: 'unsupported', email: null, error: null, sync_ready: false });
      expect(args).toEqual({ url, account_generation: 0 });
      return new Promise((r) => (release = r));
    },
  });
  const s2 = open('/preferences');
  await vi.waitFor(() => expect(button(s2, '유튜브 계정 연결').disabled).toBe(false));
  button(s2, '유튜브 계정 연결').click();
  await vi.waitFor(() => expect(button(s2, '계정 화면 여는 중').disabled).toBe(true));
  expect(button(s2, '유튜브 로그아웃').disabled).toBe(true);
  expect(location.pathname).toBe('/preferences');
  release({ opened_url: url, account_gate: true, account_generation: 0 });
  await vi.waitFor(() => expect(placements).toContainEqual(expect.objectContaining({
    page: url, accountGeneration: 0, bounds: expect.any(Array),
  })));
  expect(location.pathname).toBe('/');
});

test('a failed YouTube connection can be retried', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {
    invoke: (command: string) => command === 'get_settings' ? Promise.resolve(NONE)
      : command === 'get_google_account' ? Promise.resolve({ generation: 0, state: 'unsupported', email: null, error: null, sync_ready: false })
      : Promise.reject({ status: 503, message: '연결 실패' }),
  });
  const s2 = open('/preferences');
  await vi.waitFor(() => expect(button(s2, '유튜브 계정 연결').disabled).toBe(false));
  button(s2, '유튜브 계정 연결').click();
  await vi.waitFor(() => expect(text(s2)).toContain('연결 실패'));
  expect(location.pathname).toBe('/preferences');
  expect(button(s2, '유튜브 계정 연결').disabled).toBe(false);
});

test.each([true, false])('a retired settings screen ignores a late connection result (success %s)', async (success) => {
  let finish: (() => void) | undefined;
  vi.stubGlobal('__TAURI_INTERNALS__', {
    invoke: (command: string) => {
      if (command === 'get_settings') return Promise.resolve(NONE);
      if (command === 'get_google_account') return Promise.resolve({ generation: 0, state: 'unsupported', email: null, error: null, sync_ready: false });
      if (command === 'get_browser') return Promise.resolve({ url: null, job: null });
      if (command === 'browser_open') return new Promise((resolve, reject) => {
        finish = () => success ? resolve({account_generation: 0}) : reject({ status: 503, message: '늦게 도착한 연결 오류' });
      });
      return Promise.resolve({});
    },
  });
  const s2 = open('/preferences');
  await vi.waitFor(() => expect(button(s2, '유튜브 계정 연결').disabled).toBe(false));
  button(s2, '유튜브 계정 연결').click();
  await vi.waitFor(() => expect(finish).toBeDefined());
  button(s2, '영상').click();
  await vi.waitFor(() => expect(text(s2)).toContain('영상 주소를 넣으면'));
  button(s2, '설정').click();
  await vi.waitFor(() => expect(button(s2, '유튜브 계정 연결').disabled).toBe(false));
  finish!();
  await new Promise((r) => setTimeout(r, 50));
  expect(location.pathname).toBe('/preferences');
  expect(text(s2)).not.toContain('늦게 도착한 연결 오류');
});

test('empty: no key, why it is needed, and delete is off', async () => {
  api(() => [200, NONE]);
  const s2 = open('/preferences');
  await vi.waitFor(() => expect(text(s2)).toContain('개인키를 넣어야 영상감지 버튼이 작업을 시작합니다'));
  expect(features(s2)).toEqual(['delete-api-key', 'set-api-key', 'youtube-logout']);
  expect(button(s2, '개인키 지우기').disabled).toBe(true);
  expect(text(s2)).toContain('gemini-3.1-flash-lite');
});

const keyBadges = (root: HTMLElement) => $$(root, '#sec-gemini .state-chip').map(text);

test.each([[384, 854], [768, 760], [1024, 760], [1280, 720], [1920, 1080]].flatMap(([width, height]) =>
  [false, true].map(saved => [width, height, saved] as const)
))('centered single-column Settings at %i × %i with a saved key and account %s', async (width, height, saved) => {
  await page.viewport(width, height);
  const settings = saved ? { ...NONE, key_set: true, key_masked: '••••WXYZ' } : NONE;
  const account = { generation: 1, error: null, sync_ready: false, state: saved ? 'signed_in' : 'signed_out',
    email: saved ? 'student'.repeat(8) + '@example.org' : null, connection: saved ? { state: 'listening' } : undefined };
  vi.stubGlobal('__TAURI_INTERNALS__', {
    invoke: async (command: string) => command === 'get_settings' ? settings : command === 'get_google_account' ? account : {},
  });
  const root = open('/preferences');
  await vi.waitFor(() => {
    expect(keyBadges(root)).toEqual([saved ? '저장됨' : '미설정']);
    expect(button(root, saved ? 'Google 계정 로그아웃' : 'Google 계정으로 로그인')).toBeTruthy();
  });
  await document.fonts.ready;
  const shell = $(root, 'main')!.getBoundingClientRect();
  const frame = document.body.getBoundingClientRect();
  expect(shell.width).toBeLessThanOrEqual(680);
  expect(Math.abs(shell.left + shell.width / 2 - (frame.left + frame.width / 2))).toBeLessThanOrEqual(1);
  const gemini = $(root, '#sec-gemini')!.getBoundingClientRect();
  expect(Math.abs(gemini.left - (shell.left + 16))).toBeLessThan(1);
  expect(Math.abs(gemini.right - (shell.right - 16))).toBeLessThan(1);
  const session = $(root, '#sec-yt-login')!.getBoundingClientRect();
  const google = $(root, 'section[aria-label="Google 앱 계정"]')!.getBoundingClientRect();
  const updates = $(root, '#sec-updates')!.getBoundingClientRect();
  expect(session.top).toBeGreaterThanOrEqual(gemini.bottom);
  expect(google.top).toBeGreaterThanOrEqual(session.bottom);
  expect(updates.top).toBeGreaterThanOrEqual(google.bottom);
  const sections = $$(root, 'main section, .meta-dl, .status-box');
  for (const el of [document.documentElement, document.body, $(root, 'main')!, ...sections]) {
    expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth);
  }
  for (const el of sections) {
    const style = getComputedStyle(el);
    expect(style.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(style.borderRadius).toBe('0px');
    if (el.matches('#sec-google')) {
      expect([style.borderBottomWidth, style.borderRightWidth]).toEqual(['0px', '0px']);
    } else expect(style.borderWidth).toBe('0px');
  }
  for (const el of $$(root, 'main button, main input, main a')) {
    const box = el.getBoundingClientRect();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  for (const form of $$(root, '.key-form')) {
    const field = $(form, 'input')!.getBoundingClientRect();
    const submit = $(form, 'button')!.getBoundingClientRect();
    if (width < 768) {
      expect(submit.top).toBeGreaterThanOrEqual(field.bottom);
      expect(field.width).toBeCloseTo(shell.width - 32, 1);
    } else {
      expect(submit.left).toBeGreaterThanOrEqual(field.right);
      expect(field.width).toBeLessThanOrEqual(560);
    }
  }
});

test('loading shows the pending key and blocks saving until P3 answers', async () => {
  api(() => 'hang');
  const s2 = open('/preferences');
  expect(keyBadges(s2)).toEqual(['확인 중']);
  expect($(s2, '[aria-busy="true"]')).not.toBeNull();
  expect(button(s2, '저장').disabled).toBe(true);
  expect(features(s2)).toEqual(['delete-api-key', 'set-api-key', 'youtube-logout']);
});

test('a failed load says so and loads again', async () => {
  let fail = true;
  api(() => (fail ? [500, {}] : [200, NONE]));
  const s2 = open('/preferences');
  // In its own box above the field, which keeps its plain border: nothing typed is at fault.
  await vi.waitFor(() => expect(text($(s2, '[role="alert"]')!)).toBe("설정을 불러오지 못했습니다. 잠시 뒤에 다시 눌러 주세요. 다시 불러오기"));
  expect($(s2, '#api-key')!.getAttribute('aria-invalid')).toBeNull();
  expect(keyBadges(s2)).toEqual(['확인 불가']);
  fail = false;
  button(s2, '다시 불러오기').click();
  await vi.waitFor(() => expect(text(s2)).toContain('개인키를 넣어야'));
  expect(keyBadges(s2)).toEqual(['미설정']);
});

test('saving: "확인하는 중" while Gemini checks; a refused or unchecked key keeps the value; a good one is masked', async () => {
  let release: (a: [number, unknown]) => void = () => {};
  api((c) => (c.method === 'GET' ? [200, NONE] : new Promise((r) => (release = r))));
  const s2 = open('/preferences');
  await vi.waitFor(() => expect(text(s2)).toContain('개인키를 넣어야'));
  const input = $(s2, '#api-key') as HTMLInputElement;
  expect(input.type).toBe('password');

  type(input, 'AIzaSy-refused-key-000000');
  button(s2, '저장').click();
  await vi.waitFor(() => expect(button(s2, '확인하는 중').disabled).toBe(true));
  release([401, { error: 'key_rejected', message: '…' }]);
  await vi.waitFor(() => expect(text($(s2, '#key-message')!)).toBe('쓸 수 없는 개인키입니다'));
  expect(input.value).toBe('AIzaSy-refused-key-000000');

  button(s2, '저장').click();
  await vi.waitFor(() => expect(button(s2, '확인하는 중').disabled).toBe(true));
  release([503, { error: 'gemini_unreachable', message: '…' }]);
  await vi.waitFor(() => expect(text($(s2, '#key-message')!)).toBe('지금은 확인할 수 없습니다. 잠시 뒤에 다시 눌러 주세요'));
  expect(input.value).toBe('AIzaSy-refused-key-000000');

  type(input, KEY);
  button(s2, '저장').click();
  await vi.waitFor(() => expect(button(s2, '확인하는 중').disabled).toBe(true));
  release([200, { key_set: true, key_masked: '••••WXYZ' }]);
  await vi.waitFor(() => expect(text(s2)).toContain('저장된 개인키 ••••WXYZ 끝 네 글자만 보입니다'));
  expect(keyBadges(s2)).toEqual(['저장됨']);
  expect(input.value).toBe('');
  expect(text(s2)).not.toContain(KEY);
  expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body.api_key)).toEqual(['AIzaSy-refused-key-000000', 'AIzaSy-refused-key-000000', KEY]);
});

test('deleting the key and signing out are each asked once more', async () => {
  api((c) => {
    if (c.method === 'GET') return [200, { ...NONE, key_set: true, key_masked: '••••WXYZ' }];
    if (c.path === '/settings/api-key') return [200, { key_set: false }];
    return [200, { cleared: true }];
  });
  const s2 = open('/preferences');
  await vi.waitFor(() => expect(text(s2)).toContain('••••WXYZ'));

  button(s2, '개인키 지우기').click();
  await vi.waitFor(() => expect(text(s2)).toContain('개인키를 지울까요?'));
  button(s2, '그만두기').click();
  await vi.waitFor(() => expect(text(s2)).not.toContain('개인키를 지울까요?'));
  expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);

  button(s2, '개인키 지우기').click();
  await vi.waitFor(() => button(s2, '지우기'));
  button(s2, '지우기').click();
  await vi.waitFor(() => expect(text(s2)).toContain('개인키를 이 기기에서 지웠습니다.'));
  expect(keyBadges(s2)).toEqual(['미설정']);
  expect(text(s2)).toContain('개인키를 넣어야 영상감지 버튼이 작업을 시작합니다');

  button(s2, '유튜브 로그아웃').click();
  await vi.waitFor(() => button(s2, '로그아웃'));
  button(s2, '로그아웃').click();
  await vi.waitFor(() => expect(text(s2)).toContain('유튜브에서 로그아웃했습니다.'));
  expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/settings/api-key', '/browser/site-data']);
});
