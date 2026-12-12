import { expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import '../../src/ui/app.css';
import { $, api, button, calls, open, text, type } from './fake';

const pathway = '/library/recommendations';
const library = { videos: [], playlists: [{ id: 'playlist', name: 'Attention', entries: [] }], account_generation: 7 };
const card = {
  video_id: 'keepEdge001', title: 'Attention tutorial', channel: 'Open Lectures', subscribers: 10_000,
  duration_seconds: 300, grade: 'A', reason: '어텐션 구현을 실습합니다.', builds_on_title: 'Intro to attention',
  evidence_quote: 'practical tutorial', credential: { note: '대학 강의입니다.', url: 'https://university.example/lecture' },
};
const base = { pending: false, guidance: null, summarized: 1, left_out: 1, last: null };
const recommendation = (root: ParentNode) => $(root, '[data-feature="playlist-recommendations"]')!;
const choose = (root: ParentNode) => button(root, 'Attention 영상 0개').click();

// Long titles and both actions must fit the card through all three grid layouts.
test.each([375, 767, 768, 800, 900, 960, 961, 1280, 1440, 1441, 1920])(
  'at %i px recommendation text and actions fit the available column', async width => {
    await page.viewport(width, width === 375 ? 812 : 900);
    const title = 'LectureTopic'.repeat(6);
    const longCard = { ...card, title, credential: { ...card.credential, note: 'Institute'.repeat(8) } };
    const last = { ...base, cards: [longCard], cost_krw: 4 };
    api(c => c.path === pathway ? [200, { ...base, last }] : [200, library]);
    const root = open('/library');
    await vi.waitFor(() => expect(button(root, 'Attention 영상 0개')).toBeTruthy());
    choose(root);
    await vi.waitFor(() => expect($(root, '.rec-link')?.textContent).toBe(title));
    const item = $(root, '.rec-card')!;
    const bounds = item.getBoundingClientRect();
    const thumb = $(item, '.rec-thumb-link')!.getBoundingClientRect();
    const column = $(item, '.rec-body')!;
    const body = column.getBoundingClientRect();
    expect(bounds.right).toBeLessThanOrEqual(width);
    expect(body.right).toBeLessThanOrEqual(bounds.right);
    if (width <= 960) expect(body.top).toBeGreaterThan(thumb.bottom);
    else expect(body.left).toBeGreaterThan(thumb.right);
    expect(column.scrollWidth).toBeLessThanOrEqual(column.clientWidth);
    for (const control of [$(item, '.rec-link')!, button(item, '재생목록에 추가'), button(item, '숨기기')]) {
      const rect = control.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.left).toBeGreaterThanOrEqual(body.left);
      expect(rect.right).toBeLessThanOrEqual(body.right);
      expect(control.scrollWidth).toBeLessThanOrEqual(control.clientWidth);
      expect(control.scrollHeight).toBeLessThanOrEqual(control.clientHeight);
    }
  },
);

test.each([
  ['설정에서 YouTube Data API 키를 저장하면 추천을 받을 수 있습니다.', true],
  ['재생목록의 영상에 강의 요약을 하나 이상 만든 뒤 추천을 받을 수 있습니다.', false],
])('recommendations show %s and stay disabled', async (guidance, link) => {
  api(c => c.path === pathway ? [200, {...base, guidance}] : [200, library]);
  const root = open('/library');
  await vi.waitFor(() => expect(button(root, 'Attention 영상 0개')).toBeTruthy());
  choose(root);
  await vi.waitFor(() => expect(text(recommendation(root))).toContain(guidance));
  expect(button(recommendation(root), '추천').disabled).toBe(true);
  expect(!!$(recommendation(root), 'a[href="/preferences"]')).toBe(link);
  expect(calls).toContainEqual({ method: 'GET', path: pathway, query: { playlist_id: 'playlist', account_generation: '7' }, body: undefined });
  expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
});

test('a running recommendation reopens, reports a failure, and can be retried and added as a link', async () => {
  let pending = false;
  let last: any = null;
  let finish: () => void;
  let tries = 0;
  api(c => {
    if (c.path === '/settings') return [200, {}];
    if (c.path === '/library/data') {
      if (c.method === 'POST') {
        expect(c.body).toEqual({
          playlist_id: 'playlist', account_generation: 7, action: 'add_entry',
          page_url: 'https://www.youtube.com/watch?v=keepEdge001', title: 'Attention tutorial',
        });
        last = {...last, cards: []};
        return [200, { changed: true }];
      }
      return [200, library];
    }
    if (c.path !== pathway) return [404, {}];
    if (c.method === 'GET') return [200, {...base, pending, last}];
    tries++;
    if (tries === 1) {
      pending = true;
      return new Promise(resolve => { finish = () => {
        pending = false;
        last = { summarized: 1, left_out: 1, cost_krw: 22, failure: '응답을 읽지 못했습니다.' };
        resolve([200, last]);
      }; });
    }
    last = { summarized: 1, left_out: 1, cost_krw: 42.63, cards: [card] };
    return [200, last];
  });
  const root = open('/library');
  await vi.waitFor(() => expect(button(root, 'Attention 영상 0개')).toBeTruthy());
  choose(root);
  await vi.waitFor(() => expect(button(recommendation(root), '추천').disabled).toBe(false));
  button(recommendation(root), '추천').click();
  await vi.waitFor(() => expect(button(recommendation(root), '추천하는 중').disabled).toBe(true));
  button(root, '설정').click();
  await vi.waitFor(() => expect($(root, '#youtube-key')).toBeTruthy());
  button(root, '보관함').click();
  await vi.waitFor(() => expect(button(root, 'Attention 영상 0개')).toBeTruthy());
  choose(root);
  await vi.waitFor(() => expect(button(recommendation(root), '추천하는 중').disabled).toBe(true));
  expect(tries).toBe(1);
  finish!();
  await vi.waitFor(() => expect(text($(recommendation(root), '[role="alert"]')!)).toContain('응답을 읽지 못했습니다.'), { timeout: 2500 });
  expect(text(recommendation(root))).not.toContain('조건을 통과한 새 영상이 없습니다.');
  expect(text(recommendation(root))).toContain('요약 사용 1개 · 요약 없음 1개 · 추천 비용 22원');
  button(recommendation(root), '다시 시도').click();
  await vi.waitFor(() => expect(text(recommendation(root))).toContain('추천 영상 1개'));
  expect(text(recommendation(root))).toContain('응답에 보고된 검색어 기준 추정');
  expect(text(recommendation(root))).toContain('구독자 10,000명');
  expect(button(recommendation(root), '출처').getAttribute('href')).toBe(card.credential.url);
  button(recommendation(root), '재생목록에 추가').click();
  await vi.waitFor(() => expect(text(recommendation(root))).toContain('추천 영상 0개'));
  expect(calls.some(c => c.path === '/jobs')).toBe(false);
});

test('settings checks and removes only the YouTube Data API key', async () => {
  api(c => {
    if (c.path === '/settings') return [200, { key_set: true, key_masked: '••••1111' }];
    if (c.path !== '/settings/youtube-key') return [404, {}];
    if (c.method === 'PUT') {
      expect(c.body.api_key).toBe('youtube-api-key-test-value');
      return [200, { youtube_key_set: true, youtube_key_masked: '••••alue' }];
    }
    return [200, { youtube_key_set: false }];
  });
  const root = open('/preferences');
  await vi.waitFor(() => expect(($(root, '#youtube-key') as HTMLInputElement).disabled).toBe(false));
  type($(root, '#youtube-key'), 'youtube-api-key-test-value');
  await vi.waitFor(() => expect(button(root, '확인하고 저장').disabled).toBe(false));
  button(root, '확인하고 저장').click();
  await vi.waitFor(() => expect(text(root)).toContain('••••alue 끝 네 글자만 보입니다'));
  button(root, 'YouTube Data API 키 지우기').click();
  await vi.waitFor(() => expect($(root, '[role="alertdialog"]')).not.toBeNull());
  button($(root, '[role="alertdialog"]')!, '지우기').click();
  await vi.waitFor(() => expect(text(root)).toContain('YouTube Data API 키를 이 기기에서 지웠습니다.'));
  expect(text(root)).toContain('••••1111');
  expect(calls.filter(c => c.path === '/settings/youtube-key').map(c => c.method)).toEqual(['PUT', 'DELETE']);
});

// Each card mutation must survive a panel change, but never follow a retired library.
test.each(['add', 'dismiss'].flatMap(action =>
  ['add panel', 'edit', 'reopen', 'account'].flatMap(mode =>
    [true, false].map(success => ({ action, mode, success })))
))('recommendation $action belongs to its playlist across $mode (success=$success)', async ({ action, mode, success }) => {
  let completed = false, changedAccount = false;
  const failure = '변경 사항을 저장하지 못했습니다.';
  const label = action === 'add' ? '재생목록에 추가' : '숨기기';
  let finish!: () => void;
  api(c => {
    if (c.method === 'POST' && c.path === (action === 'add' ? '/library/data' : pathway)) return new Promise(resolve => { finish = () => {
      completed = success;
      resolve(success ? [200, { changed: true }] : [500, { message: failure }]);
    }; });
    if (c.path === pathway) return [200, { ...base, last: { ...base, cards: completed ? [] : [card], cost_krw: 4 } }];
    if (c.path !== '/library/data') return [404, {}];
    if (changedAccount) return [200, { ...library, account_generation: 8, playlists: [{ ...library.playlists[0], name: 'New topic' }] }];
    if (!completed || action !== 'add') return [200, library];
    return [200, { ...library, videos: [{ video_key: card.video_id, title: card.title, page_url: 'https://example.org/one' }],
      playlists: [{ ...library.playlists[0], entries: [card.video_id] }] }];
  });
  const root = open('/library');
  await vi.waitFor(() => expect(button(root, 'Attention 영상 0개')).toBeTruthy());
  choose(root);
  await vi.waitFor(() => expect(button(recommendation(root), label)).toBeTruthy());
  button(recommendation(root), label).click();
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect(calls.find(c => c.method === 'POST')?.body).toMatchObject({
    account_generation: 7, playlist_id: 'playlist',
    ...(action === 'add' ? { action: 'add_entry' } : { recommendation_action: 'dismiss', video_id: card.video_id }),
  });
  if (mode === 'account') {
    changedAccount = true;
    window.dispatchEvent(new Event('vto-account-changed'));
    await vi.waitFor(() => expect(button(root, 'New topic 영상 0개')).toBeTruthy());
    button(root, 'New topic 영상 0개').click();
    await vi.waitFor(() => expect(button(recommendation(root), label).disabled).toBe(false));
    finish();
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(calls.filter(c => c.path === '/library/data' && c.method === 'GET')).toHaveLength(2);
    expect(calls.filter(c => c.path === pathway && c.method === 'GET').map(c => c.query.account_generation)).toEqual(['7', '8']);
    expect(text(recommendation(root))).toContain('추천 영상 1개');
    expect(text(root)).not.toContain(failure);
    return;
  }
  button(root, mode === 'edit' ? '편집' : '추가').click();
  await vi.waitFor(() => expect(recommendation(root)).toBeNull());
  if (mode === 'reopen') {
    button(root, '닫기').click();
    await vi.waitFor(() => {
      for (const name of ['재생목록에 추가', '숨기기']) expect(button(recommendation(root), name).disabled).toBe(true);
    });
  }
  finish();
  if (success && action === 'add') await vi.waitFor(() => expect(button(root, 'Attention 영상 1개')).toBeTruthy());
  if (mode !== 'reopen') {
    await new Promise(resolve => requestAnimationFrame(resolve));
    button(root, mode === 'edit' ? '완료' : '닫기').click();
  }
  if (success) {
    await vi.waitFor(() => expect(text(recommendation(root))).toContain('추천 영상 0개'));
    expect($(root, '.rec-card')).toBeNull();
    if (action === 'add') expect($(root, '[aria-label="Attention tutorial 영상 열기"]')).toBeTruthy();
    else expect(button(root, 'Attention 영상 0개')).toBeTruthy();
  } else {
    await vi.waitFor(() => expect($(root, '.rec-section [role="alert"]')?.textContent).toContain(failure));
    await vi.waitFor(() => expect(button(recommendation(root), label).disabled).toBe(false));
    expect(button(root, 'Attention 영상 0개')).toBeTruthy();
  }
  expect(calls.filter(c => c.method === 'POST')).toHaveLength(1);
});
