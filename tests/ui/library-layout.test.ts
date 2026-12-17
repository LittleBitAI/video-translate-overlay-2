// S3 `/library` layout: the wide rail and grid, the phone playlist switcher, video cards, edit mode,
// the add panel, and the shared menu (two left tabs plus the PC Settings gear, three phone tabs).
import { expect, test, vi } from 'vitest';
import '../../src/ui/app.css';
import { page, userEvent } from 'vitest/browser';
import { $, $$, api, button, calls, open, text, type } from './fake';

const yt = (id: string, title: string, extra = {}) =>
  ({video_key:id, title, page_url:`https://www.youtube.com/watch?v=${id}`, duration_ms:0, saved:true, active:false, deleting:false, ...extra});
const many = Array.from({length:12}, (_, i) => yt(`video${String(i).padStart(6, '0')}`, `Lecture ${i}`, {duration_ms:600000}));
const other = {video_key:'a'.repeat(64), title:'Seminar on attention kernels with a deliberately long title that must wrap', page_url:'https://www.lectures.example.org/s.mp4', duration_ms:3723000, saved:false, active:false, deleting:false};
const library = {videos:[...many, other], playlists:[
  {id:'p', name:'Deep learning', entries:many.slice(0, 10).map(v => v.video_key)},
  {id:'q', name:'Systems', entries:[other.video_key, many[10].video_key]},
  {id:'e', name:'Later', entries:[]},
]};
const serve = () => api(c => c.path === '/library/data' && c.method === 'GET' ? [200, library] : c.path === '/browser' ? [200, {url:null, job:null}] : [200, {changed:true}]);
const rows = (root: ParentNode) => $$(root, 'ul[aria-label="재생목록"] li > div > button');
const row = (root: ParentNode, name: string) => rows(root).find(b => text(b).startsWith(`${name} 영상 `)) as HTMLButtonElement;
const cards = (root: ParentNode) => $$(root, 'li[data-video-key]');

// The left column stays continuous whether the toolbar wraps or fits on one line.
test.each([[768, 'Topic'], [900, 'Lecture '.repeat(24)], [1280, 'Topic'], [1920, 'Lecture '.repeat(24)]] as const)(
  'desktop rail stays docked at %i px', async (width, name) => {
    await page.viewport(width, 720);
    const videos = Array.from({length: 50}, (_, i) => yt('item' + i, 'Lecture ' + i));
    const data = {videos, account_email: 'student'.repeat(9) + '@example.org',
      playlists: [{id: 'p', name, entries: videos.map(v => v.video_key)}]};
    api(c => c.path === '/library/data' ? [200, data] : [404, {}]);
    const root = open('/library');
    await vi.waitFor(() => expect(rows(root)).toHaveLength(2));
    rows(root)[1].click();
    const rect = (selector: string) => $(root, selector)!.getBoundingClientRect();
    const docked = () => {
      const edge = Math.min(rect('.lib-toolbar').left, rect('.lib-content').left);
      expect(rect('.library-rail').width).toBe(272);
      for (const el of $$(root, '.library-rail, .rail-brand, .playlist-rail, .pl-row, .stat-rows')) {
        expect(el.getBoundingClientRect().right).toBeLessThanOrEqual(edge);
        expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth);
      }
      expect(rect('.rail-brand').top).toBe(rect('[data-app-header]').bottom);
      expect(rect('.rail-brand').bottom).toBe(rect('.playlist-rail').top);
      expect(rect('.playlist-rail').bottom).toBe(innerHeight);
    };
    await vi.waitFor(() => {
      expect(rows(root)[1].getAttribute('aria-current')).toBe('true');
      expect(rect('.rail-brand').bottom).toBe(rect('.lib-toolbar').bottom);
      docked();
    });
    if (width <= 900) expect(rect('.toolbar-controls').top).toBeGreaterThan(rect('.toolbar-heading').bottom);
    const account = $(root, '.rail-brand p')!;
    expect(account.getBoundingClientRect().top).toBeGreaterThanOrEqual(Math.max(rect('.rail-title').bottom, rect('.rail-badge').bottom));
    expect(account.getBoundingClientRect().left).toBe(rect('.rail-title').left);
    expect(account.getBoundingClientRect().right).toBe(rect('.rail-badge').right);
    expect(account.scrollWidth).toBeGreaterThan(account.clientWidth);
    expect(getComputedStyle(account).textOverflow).toBe('ellipsis');
    scrollTo(0, 400);
    await vi.waitFor(() => expect(scrollY).toBe(400));
    docked();
  },
);

test.each([384, 768, 1280])('account and cost metadata fit at 12 px at width %i', async width => {
  await page.viewport(width, 760);
  const data = {...library, account_email: 'student'.repeat(10) + '@example.org'};
  api(c => c.path === '/library/data' ? [200, data] : [404, {}]);
  const root = open('/library');
  await vi.waitFor(() => expect(rows(root)).toHaveLength(4));
  row(root, 'Systems').click();
  button(root, '추가').click();
  await vi.waitFor(() => expect($(root, '.studio-card form p')).toBeTruthy());
  const brand = $(root, '.rail-brand')!;
  const account = $(brand, 'p')!;
  expect(getComputedStyle(account).fontSize).toBe('12px');
  expect(getComputedStyle($(root, '.studio-card form p')!).fontSize).toBe('12px');
  expect(account.getBoundingClientRect().bottom).toBeLessThan(brand.getBoundingClientRect().bottom);
  expect(brand.scrollHeight).toBeLessThanOrEqual(brand.clientHeight);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
});

test.each([[1024, 760, 3], [1280, 720, 4], [1009, 720, 3], [1920, 1080, 7], [2560, 1440, 10]])('at %i px the rail lists every playlist and a click shows its grid inside the viewport', async (width, height, columns) => {
  await page.viewport(width, height);
  serve();
  const root = open('/library');
  await vi.waitFor(() => expect(rows(root)).toHaveLength(4));
  expect(rows(root).map(b => text(b))).toEqual(['전체 영상 영상 13개', 'Deep learning 영상 10개', 'Systems 영상 2개', 'Later 영상 0개']);
  for (const b of rows(root)) expect(b.querySelector('.aspect-video')).not.toBeNull();
  expect(row(root, '전체 영상').getAttribute('aria-current')).toBe('true');
  const top = cards(root)[0].getBoundingClientRect().top;
  const rail = $(root, 'aside')!.getBoundingClientRect();
  expect(rail.left).toBe(0);
  expect(rail.width).toBe(272);
  expect(rail.top).toBe($(root, '.lib-content')!.getBoundingClientRect().top);
  expect(cards(root)[0].getBoundingClientRect().width).toBeGreaterThanOrEqual(207);
  expect(cards(root)[columns-1].getBoundingClientRect().right).toBeCloseTo($(root, 'main')!.getBoundingClientRect().right - 28, 1);
  expect(getComputedStyle(cards(root)[0].parentElement!).gap).toBe('16px');
  expect(cards(root).filter(card => card.getBoundingClientRect().top === top)).toHaveLength(columns);
  row(root, 'Systems').click();
  await vi.waitFor(() => expect(row(root, 'Systems').getAttribute('aria-current')).toBe('true'));
  expect(row(root, '전체 영상').hasAttribute('aria-current')).toBe(false);
  await vi.waitFor(() => expect(getComputedStyle(row(root, 'Systems')).backgroundColor).not.toBe(getComputedStyle(row(root, 'Later')).backgroundColor));
  expect(getComputedStyle(row(root, 'Systems')).boxShadow).toContain('inset');
  expect(cards(root).map(c => c.dataset.videoKey)).toEqual([other.video_key, many[10].video_key]);
  const first = cards(root)[0].getBoundingClientRect();
  expect(scrollY).toBe(0);
  expect(first.top).toBeGreaterThanOrEqual(0);
  expect(first.bottom).toBeLessThanOrEqual(height);
  expect(first.right).toBeLessThanOrEqual(width);
  const second = cards(root)[1].getBoundingClientRect();
  expect(second.top).toBe(first.top);
  expect(second.left - first.right).toBeCloseTo(16, 1);
  expect(second.right).toBeLessThanOrEqual(width);
  expect($$(root, '.stat-num').map(text)).toEqual(['13', '12']);
  const tabs = $$(root, '.sec-tab');
  expect(tabs).toHaveLength(2);
  tabs[1].click();
  await vi.waitFor(() => expect(tabs[1].getAttribute('aria-selected')).toBe('true'));
  tabs[0].click();
  await vi.waitFor(() => expect(tabs[0].getAttribute('aria-selected')).toBe('true'));
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
});

// Property: whatever the scroll position, activating a list leaves its first card on screen.
// Both lists hold the same videos, so nothing but the reveal can change the position.
test.each([[1280, 720, 0], [384, 854, 45]])('at %i px activating a list after scrolling the previous one shows its first card', async (width, height, bar) => {
  await page.viewport(width, height);
  const videos = Array.from({length:36}, (_, i) => yt(`scroll${String(i).padStart(5, '0')}`, `Lecture ${i}`));
  const same = videos.map(v => v.video_key);
  const twins = {videos, playlists:[{id:'a', name:'First', entries:same}, {id:'b', name:'Second', entries:same}]};
  api(c => c.path === '/library/data' && c.method === 'GET' ? [200, twins] : c.path === '/browser' ? [200, {url:null, job:null}] : [200, {changed:true}]);
  const root = open('/library');
  await vi.waitFor(() => expect(rows(root)).toHaveLength(3));
  row(root, 'First').click();
  await vi.waitFor(() => expect(cards(root)).toHaveLength(36));
  await vi.waitFor(() => expect(document.documentElement.scrollHeight).toBeGreaterThan(height + 300));
  scrollTo({top: document.documentElement.scrollHeight});
  await vi.waitFor(() => expect(scrollY).toBeGreaterThan(300));
  row(root, 'Second').click();
  await vi.waitFor(() => expect(row(root, 'Second').getAttribute('aria-current')).toBe('true'));
  await vi.waitFor(() => {
    const first = cards(root)[0].getBoundingClientRect();
    expect(first.top).toBeGreaterThanOrEqual(0);
    expect(first.bottom).toBeLessThanOrEqual(height - bar);
  });
});

test('at 384 px horizontal playlist pills switch the active catalog without overflow', async () => {
  await page.viewport(384, 854);
  serve();
  const root = open('/library');
  await vi.waitFor(() => expect(rows(root)).toHaveLength(4));
  expect(row(root, '전체 영상').getAttribute('aria-current')).toBe('true');
  expect(cards(root)).toHaveLength(13);
  expect(getComputedStyle($(root, '.playlist-list')!).flexDirection).toBe('row');
  type($(root, 'input[type="search"]'), 'Seminar');
  await vi.waitFor(() => expect(cards(root).map(c => c.dataset.videoKey)).toEqual([other.video_key]));
  row(root, 'Deep learning').click();
  await vi.waitFor(() => expect(row(root, 'Deep learning').getAttribute('aria-current')).toBe('true'));
  expect(cards(root)).toHaveLength(10);
  expect($(root, '.saved-thumb')!.getBoundingClientRect().width).toBe(120);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(384);
  row(root, 'Systems').click();
  await vi.waitFor(() => expect(row(root, 'Systems').getAttribute('aria-current')).toBe('true'));
  expect(row(root, 'Deep learning').hasAttribute('aria-current')).toBe(false);
  expect(cards(root).map(c => c.dataset.videoKey)).toEqual([other.video_key, many[10].video_key]);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(384);
});

test('cards show a YouTube thumbnail or a host placeholder, duration, clamped title, site and status, and open like 영상 열기', async () => {
  await page.viewport(1280, 720);
  const videos = [yt('abcDEF12345', 'Saved lecture'), {...other, active:true}, yt('zzzDEF12345', 'Cleanup', {deleting:true, saved:false})];
  let opened = '';
  api(c => {
    if (c.path === '/library/data') return [200, {videos, playlists:[{id:'p', name:'Topic', entries:[other.video_key, 'abcDEF12345']}, {id:'e', name:'Empty', entries:[]}]}];
    if (c.path === '/browser/open') { opened = c.body.url; return [200, {opened_url:c.body.url}]; }
    return [200, {url:opened || null, job:null}];
  });
  const root = open('/library');
  await vi.waitFor(() => expect(cards(root)).toHaveLength(3));
  const [saved, active, deleting] = cards(root);
  expect(saved.querySelector('[data-src]')!.getAttribute('data-src')).toBe('https://i.ytimg.com/vi/abcDEF12345/mqdefault.jpg');
  expect(text(saved)).toContain('youtube.com');
  expect(text(saved)).toContain('저장 자막 있음');
  expect(text(saved)).not.toMatch(/\d:\d\d/);
  expect(active.querySelector('img')).toBeNull();
  expect(text(active.querySelector('[data-placeholder]')!)).toBe('lectures.example.org');
  expect(active.querySelector('[data-placeholder] svg')).not.toBeNull();
  expect(text(active)).toContain('1:02:03');
  expect(text(active)).toContain('처리 중');
  expect(text(deleting)).toContain('삭제 미완료');
  expect(button(deleting, '삭제 다시 시도')).toBeTruthy();
  const title = active.querySelector('[data-title]') as HTMLElement;
  expect(getComputedStyle(title).webkitLineClamp).toBe('2');
  expect(title.getBoundingClientRect().height).toBeLessThanOrEqual(2 * 16 * 1.5 + 1);
  // A real load of this unknown ID fails or returns YouTube's 120 px stand-in; force the failure either way.
  saved.querySelector('img')?.dispatchEvent(new Event('error'));
  await vi.waitFor(() => expect(text(saved.querySelector('[data-placeholder]')!)).toBe('youtube.com'));
  expect(row(root, 'Topic').querySelector('img')).toBeNull();
  expect(row(root, 'Topic').querySelector('[data-placeholder]')).not.toBeNull();
  row(root, 'Empty').click();
  await vi.waitFor(() => expect(text(root)).toContain('이 재생목록은 비어 있습니다'));
  expect(row(root, 'Empty').querySelector('[data-placeholder]')).not.toBeNull();
  row(root, '전체 영상').click();
  await vi.waitFor(() => expect(cards(root)).toHaveLength(3));
  (cards(root)[0].querySelector('button[aria-label="Saved lecture 영상 열기"]') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(calls.find(c => c.path === '/browser/open')?.body).toEqual({url:'https://www.youtube.com/watch?v=abcDEF12345'}));
  await vi.waitFor(() => expect($(root, '#address')).not.toBeNull());
  expect(calls.some(c => c.path === '/jobs')).toBe(false);
});

test('the default playlist view has search, 추가, 편집 and 추천; edit mode holds every management control and reorders by buttons, keyboard and drag', async () => {
  await page.viewport(1280, 720);
  serve();
  const root = open('/library');
  await vi.waitFor(() => expect(rows(root)).toHaveLength(4));
  row(root, 'Deep learning').click();
  await vi.waitFor(() => expect(cards(root)).toHaveLength(10));
  expect($(root, 'section[aria-label="영상 목록"]')).toBeTruthy();
  expect($$(root, 'form')).toHaveLength(0);
  expect($$(root, 'main button').filter(b => !b.closest('li')).map(b => text(b))).toEqual(['추가', '편집', '추천']);
  expect($(root, 'input[type="search"]')!.getBoundingClientRect().width).toBeGreaterThan(0);
  for (const label of ['위로', '아래로', '목록에서 빼기', '영상 삭제', '재생목록 삭제', '이름 바꾸기']) expect(text(root)).not.toContain(label);
  expect($(root, '[title="끌어서 옮기기"]')).toBeNull();
  button(root, '편집').click();
  await vi.waitFor(() => expect(button(root, '완료')).toBeTruthy());
  for (const label of ['목록에서 빼기', '영상 삭제', '재생목록 삭제', '이름 바꾸기']) expect(button(root, label)).toBeTruthy();
  expect(($(root, 'form input:not([type])') as HTMLInputElement).value).toBe('Deep learning');
  expect(text(cards(root)[0])).toContain(many[0].page_url);
  const down = $(root, `[aria-label="${many[0].title} 영상 아래로"]`) as HTMLButtonElement;
  expect(text(down)).toBe('아래로');
  expect(text($(root, '[aria-label="Systems 재생목록 위로"]')!)).toBe('위로');
  expect($$(root, '[title="끌어서 옮기기"]')).toHaveLength(13);
  down.focus();
  await userEvent.keyboard('{Enter}');
  await vi.waitFor(() => expect(calls.filter(c => c.body?.action === 'move_entry')).toHaveLength(1));
  expect(calls.find(c => c.body?.action === 'move_entry')!.body).toMatchObject({playlist_id:'p', video_key:many[0].video_key, delta:1});
  await vi.waitFor(() => expect(down.disabled).toBe(false));
  const handle = cards(root)[0].querySelector('[title="끌어서 옮기기"]')!;
  const target = cards(root)[3].getBoundingClientRect();
  const at = (r: DOMRect) => ({clientX:r.left + r.width / 2, clientY:r.top + r.height / 2, bubbles:true, pointerId:1});
  handle.dispatchEvent(new PointerEvent('pointerdown', at(handle.getBoundingClientRect())));
  dispatchEvent(new PointerEvent('pointermove', at(target)));
  await vi.waitFor(() => expect(cards(root)[3].className).toContain('ring-2'));
  dispatchEvent(new PointerEvent('pointerup', at(target)));
  await vi.waitFor(() => expect(calls.filter(c => c.body?.action === 'move_entry')).toHaveLength(2));
  expect(calls.filter(c => c.body?.action === 'move_entry')[1].body).toMatchObject({video_key:many[0].video_key, delta:3});
  await vi.waitFor(() => expect(down.disabled).toBe(false));
  const rail = $$(root, 'ul[aria-label="재생목록"] li[data-drag="playlist"]');
  rail[2].querySelector('[title="끌어서 옮기기"]')!.dispatchEvent(new PointerEvent('pointerdown', at(rail[2].getBoundingClientRect())));
  dispatchEvent(new PointerEvent('pointermove', at(rail[0].getBoundingClientRect())));
  dispatchEvent(new PointerEvent('pointerup', at(rail[0].getBoundingClientRect())));
  await vi.waitFor(() => expect(calls.find(c => c.body?.action === 'move_playlist')?.body).toMatchObject({playlist_id:'e', delta:-2}));
  await vi.waitFor(() => expect(button(root, '완료').disabled).toBe(false));
  button(root, '완료').click();
  await vi.waitFor(() => expect(text(root)).not.toContain('목록에서 빼기'));
  expect(calls.some(c => c.path === '/jobs')).toBe(false);
});

// A valid unbroken playlist name must fit beside a reachable Close button.
test.each([[375, 48], [375, 200], [384, 200], [768, 200], [1920, 200]])(
  'at %i px the Add header keeps Close reachable with a %i-character name', async (width, length) => {
    await page.viewport(width, width === 375 ? 812 : 854);
    const name = 'Topic'.repeat(40).slice(0, length);
    api(c => c.path === '/library/data'
      ? [200, { videos: [], playlists: [{ id: 'p', name, entries: [] }] }]
      : [404, {}]);
    const root = open('/library');
    await vi.waitFor(() => expect(rows(root)).toHaveLength(2));
    row(root, name).click();
    button(root, '추가').click();
    await vi.waitFor(() => expect($(root, '.target-pill')?.textContent).toContain(name));
    const header = $(root, '.studio-head')!;
    const close = button(header, '닫기');
    const bounds = header.getBoundingClientRect(), rect = close.getBoundingClientRect();
    expect(rect.right).toBeLessThanOrEqual(Math.min(bounds.right, width));
    for (const label of $$(header, '.target-pill, .studio-title')) {
      expect(label.getBoundingClientRect().right).toBeLessThan(rect.left);
      expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
      // The font can extend beyond its line box. Check the rendered text inside the header.
      const range = document.createRange();
      range.selectNodeContents(label);
      const ink = range.getBoundingClientRect();
      expect(ink.left).toBeGreaterThanOrEqual(bounds.left);
      expect(ink.right).toBeLessThan(rect.left);
      expect(ink.bottom).toBeLessThanOrEqual(bounds.bottom);
      if (label.scrollHeight > label.clientHeight) expect(getComputedStyle(label).overflowY).toBe('visible');
    }
    await userEvent.click(close);
    await vi.waitFor(() => expect($(root, 'section[aria-label="추가"]')).toBeNull());
  },
);

test('추가 offers saved videos with thumbnails, a link with an optional name and the cost note, and + 새 재생목록', async () => {
  await page.viewport(384, 854);
  let made = false;
  api(c => {
    if (c.method === 'GET') return [200, {videos:[many[0], many[1], other], playlists:[
      {id:'p', name:'Topic', entries:[many[0].video_key]}, ...(made ? [{id:'new', name:'Fresh', entries:[]}] : [])]}];
    if (c.body.action === 'create_playlist') made = true;
    return [200, {changed:true}];
  });
  const root = open('/library');
  await vi.waitFor(() => expect(rows(root)).toHaveLength(2));
  row(root, 'Topic').click();
  button(root, '추가').click();
  const panel = await vi.waitFor(() => { const p = $(root, 'section[aria-label="추가"]'); expect(p).not.toBeNull(); return p!; });
  expect(panel.getBoundingClientRect().top).toBeGreaterThanOrEqual(row(root, 'Topic').getBoundingClientRect().bottom - 1);
  const pick = $$(panel, 'button').find(b => text(b) === `${many[1].title} 추가`)!;
  expect(pick.querySelector('[data-src]')!.getAttribute('data-src')).toContain(many[1].video_key);
  expect(text(panel)).not.toContain(other.title);
  expect(text(panel)).toContain('API 비용');
  pick.click();
  await vi.waitFor(() => expect(calls.find(c => c.body?.action === 'add_entry')?.body).toEqual({action:'add_entry', playlist_id:'p', page_url:many[1].page_url, title:many[1].title}));
  await vi.waitFor(() => expect(calls.filter(c => c.method === 'GET' && c.path === '/library/data')).toHaveLength(2));
  type($(panel, 'input[type="url"]'), 'https://lectures.example.org/new.mp4');
  type($$(panel, 'input:not([type])')[0], 'Named link');
  await vi.waitFor(() => expect(button(panel, '링크 추가').disabled).toBe(false));
  button(panel, '링크 추가').click();
  await vi.waitFor(() => expect(calls.filter(c => c.body?.action === 'add_entry')[1]?.body).toEqual({action:'add_entry', playlist_id:'p', page_url:'https://lectures.example.org/new.mp4', title:'Named link'}));
  await vi.waitFor(() => expect(calls.filter(c => c.method === 'GET' && c.path === '/library/data')).toHaveLength(3));
  const creation = $$(panel, 'label').find(label => text(label) === '새 재생목록 이름')!;
  type($(creation, 'input'), 'Fresh');
  await vi.waitFor(() => expect(button(panel, '+ 새 재생목록').disabled).toBe(false));
  button(panel, '+ 새 재생목록').click();
  await vi.waitFor(() => expect(row(root, 'Fresh')?.getAttribute('aria-current')).toBe('true'));
  expect(calls.find(c => c.body?.action === 'create_playlist')?.body).toEqual({action:'create_playlist', name:'Fresh'});
  expect(calls.some(c => c.path === '/jobs')).toBe(false);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(384);
});

const everyScreen = (url: string | null = null) => api(c => {
  if (c.path === '/library/data') return [200, {videos:[], playlists:[]}];
  if (c.path === '/settings') return [200, {key_set:false, key_masked:null, translation_model:'gemini-3.1-flash-lite'}];
  if (c.path === '/account') return [200, {generation:0, state:'unsupported', email:null, error:null, sync_ready:false}];
  return [200, {url, job:null}];
});

// Only the app shell reserves space for the fixed tabs. Measure the actual
// content edge at the end of a scroll, including all ancestor padding.
test.each(['/library', '/preferences'] as const)('phone %s leaves one 16 px gap above the tabs', async path => {
  await page.viewport(384, 854);
  if (path === '/library') serve();
  else everyScreen();
  const root = open(path);
  if (path === '/library') {
    await vi.waitFor(() => expect(rows(root)).toHaveLength(4));
    row(root, '전체 영상').click();
    await vi.waitFor(() => expect(cards(root)).toHaveLength(13));
  } else {
    await vi.waitFor(() => expect(button(root, '저장').disabled).toBe(false));
  }
  const main = $(root, 'main')!;
  const tabs = $(root, 'nav')!;
  expect(document.documentElement.scrollHeight).toBeGreaterThan(innerHeight);
  scrollTo(0, document.documentElement.scrollHeight);
  await vi.waitFor(() => expect(scrollY).toBeGreaterThan(0));
  const gap = tabs.getBoundingClientRect().top - main.lastElementChild!.getBoundingClientRect().bottom;
  expect(Math.abs(gap - 16)).toBeLessThan(1);
});

test.each([[1024, 760], [959, 760], [960, 760], [1280, 720], [1920, 1080], [2560, 1440], [768, 720], [384, 854]])('at %i px the shared menu marks the current screen and puts Settings at the top right on PC', async (width, height) => {
  await page.viewport(width, height);
  everyScreen();
  const root = open('/');
  const desktop = width >= 768;
  const gear = () => $(root, 'a[aria-label="설정"]')!;
  const tabs = () => $$(root, 'nav[aria-label="주 메뉴"] a').filter(a => a.getBoundingClientRect().width > 0);
  const seen: Record<string, object[]> = {};
  for (const [path, label] of [['/', '영상'], ['/library', '보관함'], ['/preferences', '설정']] as const) {
    if (path === '/library') button(root, '보관함').click();
    if (path === '/preferences') (desktop ? gear() : button(root, '설정')).click();
    if (path === '/library') await vi.waitFor(() => expect(text(root)).toContain('아직 저장한 영상이 없습니다'));
    if (path === '/preferences') await vi.waitFor(() => expect($(root, '#api-key')).not.toBeNull());
    const nav = $(root, 'nav[aria-label="주 메뉴"]')!;
    const links = tabs();
    if (desktop) {
      expect(links.map(a => [text(a), a.getAttribute('href')])).toEqual([['영상', '/'], ['보관함', '/library']]);
      expect(links.find(a => a.getAttribute('aria-current') === 'page')?.textContent?.trim() ?? null).toBe(path === '/preferences' ? null : label);
      expect(gear().getAttribute('aria-label')).toBe('설정');
      expect(gear().getAttribute('href')).toBe('/preferences');
      expect(gear().getAttribute('aria-current')).toBe(path === '/preferences' ? 'page' : null);
      const box = gear().getBoundingClientRect();
      expect([box.width, box.height]).toEqual([44, 44]);
      expect(Math.abs(box.right - (document.body.getBoundingClientRect().right - 16))).toBeLessThanOrEqual(1);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(52);
      expect(getComputedStyle(gear()).backgroundColor === 'rgba(0, 0, 0, 0)').toBe(path !== '/preferences');
    } else {
      expect(links.map(a => [text(a), a.getAttribute('href')])).toEqual([['영상', '/'], ['보관함', '/library'], ['설정', '/preferences']]);
      expect(text(links.find(a => a.getAttribute('aria-current') === 'page')!)).toBe(label);
      expect(gear().getBoundingClientRect().width).toBe(0);
    }
    const current = links.find(a => a.getAttribute('aria-current') === 'page');
    if (current) {
      const quiet = links.find(a => a !== current)!;
      expect(getComputedStyle(current).fontWeight).not.toBe(getComputedStyle(quiet).fontWeight);
    } else expect(desktop && path === '/preferences').toBe(true);
    for (const a of links) expect(a.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    seen[path] = [...links.map(a => a.getBoundingClientRect().toJSON()), ...(desktop ? [gear().getBoundingClientRect().toJSON()] : [])];
    expect(!!$(root, '#address')).toBe(path === '/');
    for (const control of $$(root, 'button,input')) {
      if (control.offsetWidth) expect(control.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
    const main = $(root, 'main')!;
    if (width < 768) {
      expect(getComputedStyle(nav).position).toBe('fixed');
      expect(nav.getBoundingClientRect().bottom).toBe(height);
      expect(nav.className).toContain('pb-[env(safe-area-inset-bottom)]');
      expect(main.getBoundingClientRect().left).toBe(0);
    } else {
      expect(nav.getBoundingClientRect().top).toBe(0);
      expect(nav.getBoundingClientRect().left).toBe(16);
      if (path === '/preferences') {
        const shell = main.getBoundingClientRect();
        const frame = document.body.getBoundingClientRect();
        expect(shell.width).toBeLessThanOrEqual(680);
        expect(Math.abs(shell.left + shell.width / 2 - (frame.left + frame.width / 2))).toBeLessThanOrEqual(1);
      } else expect(main.getBoundingClientRect().left).toBe(0);
      if (path === '/') {
        await vi.waitFor(() => expect($(root, '.study-rail')).toBeTruthy());
        const stage = $(root, '.video-stage')!.getBoundingClientRect();
        expect(stage.left).toBe(16);
        const available = main.getBoundingClientRect().width;
        const rail = $(root, '.study-rail')!.getBoundingClientRect();
        expect(rail.width).toBeCloseTo(Math.max(380, available * 0.32), 1);
        expect(stage.width).toBeCloseTo(Math.min(available - rail.width - 32, (height - 240) * 16 / 9), 1);
        expect(stage.bottom).toBeLessThanOrEqual(height);
        expect(stage.width / stage.height).toBeCloseTo(16 / 9, 1);
      }
    }
    if (path === '/preferences') {
      const shell = main.getBoundingClientRect();
      const gemini = $(root, '#sec-gemini')!.getBoundingClientRect();
      const session = $(root, '#sec-yt-login')!.getBoundingClientRect();
      const account = $(root, 'section[aria-label="Google 앱 계정"]')!.getBoundingClientRect();
      const updates = $(root, '#sec-updates')!.getBoundingClientRect();
      for (const section of [gemini, session, account, updates]) {
        expect(Math.abs(section.left - (shell.left + 16))).toBeLessThan(1);
        expect(Math.abs(section.right - (shell.right - 16))).toBeLessThan(1);
      }
      expect(session.top).toBeGreaterThanOrEqual(gemini.bottom);
      expect(account.top).toBeGreaterThanOrEqual(session.bottom);
      expect(updates.top).toBeGreaterThanOrEqual(account.bottom);
      if (desktop) expect($(root, '#api-key')!.getBoundingClientRect().width).toBeLessThanOrEqual(560);
      expect($$(root, 'h2').map(text)).toEqual(['Gemini 개인키', '유튜브 로그인', 'Google 앱 계정', '앱 업데이트']);
      expect($(root, 'aside[aria-label="설정 항목"], .index-rail, .settings-card')).toBeNull();
      expect(text($(root, 'main header'))).toContain('개인키는 이 기기에만 보관됩니다.');
      expect($$(root, '.group-label').map(text)).toEqual(['API 키 관리', '계정 및 동기화', '앱 정보']);
      for (const group of $$(root, '.group-block')) expect(getComputedStyle(group).borderTopWidth).toBe('1px');
      const google = getComputedStyle($(root, '#sec-google')!);
      expect([google.borderLeftWidth, google.borderTopWidth]).toEqual(['0px', '0px']);
      const footer = $(root, '#sec-updates footer')!;
      const update = button(root, '업데이트 확인').getBoundingClientRect();
      const privacy = footer.getBoundingClientRect();
      expect(privacy.left >= update.right || privacy.top >= update.bottom).toBe(true);
      expect(text(footer)).toContain('개인정보처리방침');
      for (const link of $$(root, 'main a')) expect(link.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  }
  expect(seen['/library']).toEqual(seen['/']);
  expect(seen['/preferences']).toEqual(seen['/']);
  expect(text(root)).not.toContain('← 영상으로');
  button(root, '보관함').click();
  await vi.waitFor(() => expect(text(root)).toContain('아직 저장한 영상이 없습니다'));
  expect($$(root, 'a').filter(a => text(a) === '영상 열기')).toHaveLength(0);
});

test.each([1280, 1920, 2560, 384].flatMap(width => ['loading', 'empty', 'media', 'youtube', 'page'].map(state =>
  [width, width === 384 ? 854 : width === 1280 ? 720 : width === 1920 ? 1080 : 1440, state] as const
)))('at %i px and %i px high the %s state keeps a visible 16:9 frame', async (width, height, state) => {
  await page.viewport(width, height);
  if (state === 'loading') api(() => 'hang');
  else everyScreen(state === 'empty' ? null : state === 'youtube' ? 'https://www.youtube.com/watch?v=abcDEF12345'
    : state === 'page' ? 'https://lectures.example.org/lecture' : 'https://lectures.example.org/layout.mp4');
  const root = open('/');
  if (state !== 'loading') await vi.waitFor(() => expect($(root, '[aria-busy="true"]')).toBeNull());
  const stage = $(root, '.video-stage')!.getBoundingClientRect();
  const frame = ($(root, '.video-stage > .aspect-video') ?? $(root, '.video-stage'))!.getBoundingClientRect();
  expect(frame.width / frame.height).toBeCloseTo(16 / 9, 1);
  expect(frame.width).toBeCloseTo(stage.width, 1);
  expect(frame.bottom).toBeLessThanOrEqual(height);
  expect(frame.right).toBeLessThanOrEqual(width);
  for (const tool of $$(root, '[aria-label="영상 도구"] button')) {
    const {width, height} = tool.getBoundingClientRect();
    if (width) expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  }
  const overlay = $(root, '.pointer-events-none')?.getBoundingClientRect();
  if (overlay) {
    // A media overlay tracks the video inside the frame's border.
    const target = $(root, 'video')?.getBoundingClientRect() ?? frame;
    expect(overlay.width).toBeCloseTo(target.width, 1);
    expect(overlay.height).toBeCloseTo(target.height, 1);
    expect(overlay.left).toBeCloseTo(target.left, 1);
    expect(overlay.top).toBeCloseTo(target.top, 1);
  }
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
});

test('phone edit mode puts metadata beside the thumbnail and keeps both sets of reorder buttons visible', async () => {
  await page.viewport(375, 812);
  serve();
  const root = open('/library');
  await vi.waitFor(() => expect(rows(root)).toHaveLength(4));
  row(root, 'Systems').click();
  button(root, '편집').click();
  await vi.waitFor(() => expect($(root, '.video-meta')).toBeTruthy());
  const card = cards(root)[0];
  const thumb = $(card, '.video-thumb')!.getBoundingClientRect();
  const meta = $(card, '.video-meta')!.getBoundingClientRect();
  expect(thumb.width).toBe(96);
  expect(meta.top).toBe(thumb.top);
  expect(meta.left).toBeGreaterThan(thumb.right);
  expect(meta.width).toBeGreaterThan(thumb.width);
  expect(meta.right).toBeLessThanOrEqual(375);
  for (const container of [card, row(root, 'Systems').closest('li')!]) {
    expect($(container, '[title="끌어서 옮기기"]')!.getBoundingClientRect().width).toBe(44);
    for (const label of ['위로', '아래로']) expect(button(container, label).getBoundingClientRect().width).toBeGreaterThan(0);
  }
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
});

test.each([768, 800, 900, 1009, 1920])('at %i px browse controls never cover the heading or count', async width => {
  await page.viewport(width, 900);
  serve();
  const root = open('/library');
  await vi.waitFor(() => expect(rows(root)).toHaveLength(4));
  for (const name of ['전체 영상', 'Deep learning']) {
    if (name !== '전체 영상') row(root, name).click();
    await vi.waitFor(() => expect(text($(root, '.active-heading')!)).toContain(name));
    const toolbar = $(root, '.active-heading')!.closest('.lib-toolbar')!;
    const bounds = toolbar.getBoundingClientRect();
    const heading = $(toolbar, 'h2')!.getBoundingClientRect();
    const controls = [$(toolbar, 'input')!, button(toolbar, '추가'), button(toolbar, '편집')];
    let right = bounds.left;
    for (const control of controls) {
      const rect = control.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.left).toBeGreaterThanOrEqual(right);
      expect(rect.right).toBeLessThanOrEqual(bounds.right);
      expect(rect.top >= heading.bottom || rect.left >= heading.right).toBe(true);
      right = rect.right;
    }
    if (width === 1920) expect(controls[0].getBoundingClientRect().top).toBeLessThan(heading.bottom);
  }
});

test.each([768, 1221, 1280, 1440, 1920])('at %i px playlist edit actions leave room for the video metadata', async width => {
  await page.viewport(width, 900);
  serve();
  const root = open('/library');
  await vi.waitFor(() => expect(rows(root)).toHaveLength(4));
  row(root, 'Systems').click();
  button(root, '편집').click();
  await vi.waitFor(() => expect($(root, '.video-meta')).toBeTruthy());
  for (const card of cards(root)) {
    const rect = (selector: string) => $(card, selector)!.getBoundingClientRect();
    const thumb = rect('.video-thumb'), meta = rect('.video-meta'), actions = rect('.video-actions');
    expect(meta.left).toBeGreaterThan(thumb.right);
    expect(meta.width).toBeGreaterThanOrEqual(120);
    for (const selector of ['[data-title]', '.video-url', '.video-sub']) expect(rect(selector).width).toBeGreaterThanOrEqual(120);
    expect(actions.top >= Math.max(meta.bottom, thumb.bottom) || actions.left >= meta.right).toBe(true);
    expect(actions.right).toBeLessThanOrEqual(card.getBoundingClientRect().right);
  }
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
});
