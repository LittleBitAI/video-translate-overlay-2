// S2 `/preferences`: its states, saving a key (checked by Gemini first, the
// value kept when it is refused), deleting it and signing out of YouTube,
// each asked once more.
import { expect, test, vi } from 'vitest';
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

const keyBadges = (root: HTMLElement) => $$(root, '.key-status').map(text);

test('loading: key status is pending and nothing can be sent until P3 answers', async () => {
  api(() => 'hang');
  const s2 = open('/preferences');
  expect(keyBadges(s2)).toEqual(Array(2).fill('확인 중'));
  expect($$(s2, 'main aside')).toHaveLength(0);
  for (const key of ['#api-key', '#youtube-key']) {
    const section = $(s2, key)!.closest('section')!;
    expect($$(section, '.key-status')).toHaveLength(1);
    expect(getComputedStyle(section).padding).toBe('0px');
  }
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
  expect(keyBadges(s2)).toEqual(Array(2).fill('확인 불가'));
  fail = false;
  button(s2, '다시 불러오기').click();
  await vi.waitFor(() => expect(text(s2)).toContain('개인키를 넣어야'));
  expect(keyBadges(s2)).toEqual(Array(2).fill('미설정'));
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
  expect(text(s2)).toContain('개인키를 넣어야 영상감지 버튼이 작업을 시작합니다');

  button(s2, '유튜브 로그아웃').click();
  await vi.waitFor(() => button(s2, '로그아웃'));
  button(s2, '로그아웃').click();
  await vi.waitFor(() => expect(text(s2)).toContain('유튜브에서 로그아웃했습니다.'));
  expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/settings/api-key', '/browser/site-data']);
});
