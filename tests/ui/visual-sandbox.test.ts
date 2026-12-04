// The visual sandbox (envelope v1) through the real renderer in Chromium:
// QuickJS isolation, the three generic demonstrations, stable softmax, bounded
// failures, unsafe markup and forged events. All fixtures are offline strings;
// no model or network call is made.
import { userEvent } from 'vitest/browser';
import { afterEach, expect, test, vi } from 'vitest';
import '../../src/ui/app.css';
import { mountAnswer, type AnswerHarness } from './visual-harness.svelte';
import {
  BAD_ATTR,
  BAD_EMBED,
  BAD_EVENT,
  BAD_STYLE,
  BAD_TAG,
  GRADIENT,
  PROBE,
  PROCESS,
  SOFTMAX,
  manyNodes,
  nested,
  visual,
} from './visual-fixtures';

let open: AnswerHarness | null = null;

afterEach(() => {
  open?.close();
  open = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

const $ = <T extends Element = HTMLElement>(root: ParentNode, selector: string) => root.querySelector<T>(selector);
const $$ = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const textOf = (root: ParentNode) => (root.textContent ?? '').replace(/\s+/g, ' ').trim();
const wait = (check: () => void, timeout = 20_000) => vi.waitFor(check, { timeout, interval: 20 });

type States = Record<string, any>;

function capture() {
  const states: States = {};
  return {
    states,
    onvisualstate: (id: string, state: unknown) => {
      states[id] = state;
    },
  };
}

test('generated code runs with no host capability beyond init and update', async () => {
  open = mountAnswer([visual('probe', PROBE, null, { caption: '호스트 점검' })]);
  await wait(() => expect(textOf(open!.target)).toContain('none'));
  expect(textOf(open!.target)).not.toContain('host:');
});

test('process, Softmax and gradient demonstrations share one runtime without topic branches', async () => {
  const captured = capture();
  open = mountAnswer(
    [
      visual('process', PROCESS, null, { caption: '요청 처리 과정' }),
      visual('softmax', SOFTMAX, { temperature: 1 }, { caption: 'Softmax 온도' }),
      visual('gradient', GRADIENT, null, { caption: '경사 하강' }),
    ],
    { onvisualstate: captured.onvisualstate },
  );
  const root = open.target;

  await wait(() => {
    expect(captured.states.process).toEqual({ step: 0 });
    expect(captured.states.softmax).toEqual({ temperature: 1 });
    expect(captured.states.gradient).toMatchObject({ n: 0 });
  });
  expect(textOf($(root, '[data-visual-id="process"]')!)).toContain('요청 수신');
  expect($(root, '[data-visual-id="softmax"] svg')).toBeTruthy();
  expect($(root, '[data-visual-id="gradient"] math')).toBeTruthy();

  // A real mouse action on the process diagram.
  await userEvent.click($(root, '[data-visual-id="process"] button[aria-label="다음 단계"]')!);
  await wait(() => expect(captured.states.process.step).toBe(1));

  // Keyboard on the Softmax slider.
  const slider = $(root, '[data-visual-id="softmax"] input[type="range"]')! as HTMLInputElement;
  slider.focus();
  await userEvent.keyboard('{Home}');
  await wait(() => expect(captured.states.softmax.temperature).toBeCloseTo(0.1, 6));

  // A button and a checkbox in the third demonstration.
  await userEvent.click($(root, '[data-visual-id="gradient"] button[aria-label="한 걸음"]')!);
  await wait(() => expect(captured.states.gradient.n).toBe(1));
  await userEvent.click($(root, '[data-visual-id="gradient"] input[type="checkbox"]')!);
  await wait(() => expect(captured.states.gradient.momentum).toBe(true));
});

test('Softmax supports 0.1 to 5 and matches an independent stable softmax within 0.0001', async () => {
  const captured = capture();
  open = mountAnswer([visual('softmax', SOFTMAX, { temperature: 1 }, { caption: 'Softmax 온도' })], {
    onvisualstate: captured.onvisualstate,
  });
  const root = open.target;
  await wait(() => expect($(root, '[data-visual-id="softmax"] input[type="range"]')).toBeTruthy());
  const slider = $(root, '[data-visual-id="softmax"] input[type="range"]')! as HTMLInputElement;
  expect(slider.min).toBe('0.1');
  expect(slider.max).toBe('5');

  const stable = (temperature: number) => {
    const logits = [2, 1, 0, -1];
    const max = Math.max(...logits);
    const exponentials = logits.map((value) => Math.exp((value - max) / temperature));
    const sum = exponentials.reduce((a, b) => a + b, 0);
    return exponentials.map((value) => value / sum);
  };
  const shown = () =>
    $$(root, '[data-visual-id="softmax"] svg text')
      .map((el) => textOf(el))
      .filter((value) => /^\d/.test(value))
      .map(Number);
  const agrees = (temperature: number) => {
    const got = shown();
    const want = stable(temperature);
    expect(got).toHaveLength(4);
    for (let i = 0; i < 4; i++) expect(Math.abs(got[i] - want[i])).toBeLessThanOrEqual(0.0001);
  };

  slider.focus();
  await userEvent.keyboard('{Home}');
  await wait(() => {
    expect(captured.states.softmax.temperature).toBeCloseTo(0.1, 6);
    agrees(0.1);
  });

  await userEvent.keyboard('{ArrowRight}'.repeat(9));
  await wait(() => {
    expect(captured.states.softmax.temperature).toBeCloseTo(1, 6);
    agrees(1);
  });

  await userEvent.keyboard('{End}');
  await wait(() => {
    expect(captured.states.softmax.temperature).toBeCloseTo(5, 6);
    agrees(5);
  });
});

test('control changes and restored state make no model or network request', async () => {
  const fetchSpy = vi.fn(() => Promise.reject(new Error('the sandbox must not fetch')));
  vi.stubGlobal('fetch', fetchSpy);
  const captured = capture();

  open = mountAnswer(
    [
      visual('saved', SOFTMAX, { temperature: 1 }, { caption: '저장된 온도' }),
      visual('live', PROCESS, null, { caption: '조작' }),
    ],
    { onvisualstate: captured.onvisualstate, visualStates: { saved: { temperature: 5 } } },
  );
  const root = open.target;
  await wait(() => {
    expect(captured.states.saved).toEqual({ temperature: 5 });
    expect(captured.states.live).toEqual({ step: 0 });
  });
  // Restoration overrides initial_state (1) with the saved 5 and renders it.
  expect((($(root, '[data-visual-id="saved"] input[type="range"]') as HTMLInputElement)?.value)).toBe('5');
  expect(textOf($(root, '[data-visual-id="saved"]')!)).toContain('온도 5.0');

  const slider = $(root, '[data-visual-id="saved"] input[type="range"]')! as HTMLInputElement;
  slider.focus();
  await userEvent.keyboard('{Home}');
  await wait(() => expect(captured.states.saved.temperature).toBeCloseTo(0.1, 6));
  await userEvent.click($(root, '[data-visual-id="live"] button[aria-label="다음 단계"]')!);
  await wait(() => expect(captured.states.live.step).toBe(1));

  expect(fetchSpy).not.toHaveBeenCalled();
});

test('an infinite initialization loop fails to the fallback while trusted controls stay responsive', async () => {
  const loop = 'function init() { while (true) {} }\nfunction update(state) { return { state: state, view: { tag: "p", text: "x" } }; }';
  const captured = capture();
  open = mountAnswer([visual('stuck', loop, null, { caption: '멈춘 초기화', fallback: '초기화가 끝나지 않았습니다.' }), visual('process', PROCESS, null, { caption: '조작' })], {
    onvisualstate: captured.onvisualstate,
  });
  const root = open.target;

  await wait(() => expect(captured.states.process).toEqual({ step: 0 }));
  await wait(() => expect(textOf($(root, '[data-visual-id="stuck"]')!)).toContain('초기화가 끝나지 않았습니다.'));
  expect($(root, '[data-visual-id="stuck"] script')).toBeNull();

  // The host's retry is a trusted control: it responds immediately even though
  // the guest is gone, and a sibling demonstration is still interactive.
  const retry = $(root, '[data-visual-id="stuck"] button')! as HTMLButtonElement;
  expect(textOf(retry)).toBe('다시 시도');
  await userEvent.click(retry);
  await wait(() => expect($(root, '[data-visual-id="stuck"] [role="status"]')).toBeTruthy());
  await userEvent.click($(root, '[data-visual-id="process"] button[aria-label="다음 단계"]')!);
  await wait(() => expect(captured.states.process.step).toBe(1));
});

test('an update that never returns fails safely and leaves the screen usable', async () => {
  const loop = [
    'function view() { return { tag: "button", attrs: { "aria-label": "멈추지 않는 계산" }, on: { click: "spin" }, text: "계산" }; }',
    'function init() { return { state: null, view: view() }; }',
    'function update() { while (true) {} }',
  ].join('\n');
  open = mountAnswer([visual('spin', loop, null, { caption: '멈춘 갱신', fallback: '계산이 끝나지 않았습니다.' })]);
  const root = open.target;
  await wait(() => expect($(root, '[data-visual-id="spin"] button[aria-label="멈추지 않는 계산"]')).toBeTruthy());
  await userEvent.click($(root, '[data-visual-id="spin"] button')!);
  await wait(() => expect(textOf($(root, '[data-visual-id="spin"]')!)).toContain('계산이 끝나지 않았습니다.'));
  expect(($(root, '[data-visual-id="spin"] button')! as HTMLButtonElement).disabled).toBe(false);
});

test('allocation exhaustion fails to the fallback', async () => {
  const greedy = 'function init() { var a = []; for (;;) { a.push(new Array(1000000).fill(1)); } }\nfunction update(state) { return { state: state, view: { tag: "p", text: "x" } }; }';
  open = mountAnswer([visual('memory', greedy, null, { caption: '메모리', fallback: '메모리를 다 썼습니다.' })]);
  await wait(() => expect(textOf(open!.target)).toContain('메모리를 다 썼습니다.'), 25_000);
});

test('excessive tree depth and node count are rejected at the sandbox boundary', async () => {
  open = mountAnswer([
    visual('deep', nested(40), null, { caption: '깊은 트리', fallback: '깊은 트리 실패' }),
    visual('many', manyNodes(600), null, { caption: '많은 노드', fallback: '많은 노드 실패' }),
  ]);
  await wait(() => {
    expect(textOf($(open!.target, '[data-visual-id="deep"]')!)).toContain('깊은 트리 실패');
    expect(textOf($(open!.target, '[data-visual-id="many"]')!)).toContain('많은 노드 실패');
  });
});

test('oversized view output and interaction state fail safely', async () => {
  const bigView = 'function init() { return { state: null, view: { tag: "p", text: new Array(300001).join("x") } }; }\nfunction update(state) { return { state: state, view: { tag: "p", text: "x" } }; }';
  const bigState = [
    'function view(n) { return { tag: "div", children: [{ tag: "p", text: "값 " + n }, { tag: "button", attrs: { "aria-label": "커지기" }, on: { click: "big" }, text: "커지기" }] }; }',
    'function init() { return { state: 0, view: view(0) }; }',
    'function update(state, event) { return { state: new Array(100001).join("s"), view: view(1) }; }',
  ].join('\n');
  open = mountAnswer([
    visual('bigview', bigView, null, { caption: '큰 출력', fallback: '큰 출력 실패' }),
    visual('bigstate', bigState, null, { caption: '큰 상태', fallback: '큰 상태 실패' }),
  ]);
  const root = open.target;
  await wait(() => expect(textOf($(root, '[data-visual-id="bigview"]')!)).toContain('큰 출력 실패'));
  await wait(() => expect($(root, '[data-visual-id="bigstate"] button')).toBeTruthy());
  await userEvent.click($(root, '[data-visual-id="bigstate"] button')!);
  await wait(() => expect(textOf($(root, '[data-visual-id="bigstate"]')!)).toContain('큰 상태 실패'));
});

test('unsafe markup fails as a whole and no part of it reaches the DOM', async () => {
  const fallback = '안전하지 않은 표시 실패';
  open = mountAnswer([
    visual('tag', BAD_TAG, null, { caption: '태그', fallback }),
    visual('attr', BAD_ATTR, null, { caption: '속성', fallback }),
    visual('style', BAD_STYLE, null, { caption: '스타일', fallback }),
    visual('embed', BAD_EMBED, null, { caption: '삽입', fallback }),
    visual('event', BAD_EVENT, null, { caption: '이벤트', fallback }),
  ]);
  const root = open.target;
  await wait(() => {
    for (const id of ['tag', 'attr', 'style', 'embed', 'event']) {
      expect(textOf($(root, `[data-visual-id="${id}"]`)!)).toContain(fallback);
    }
  });
  expect($(root, 'script, iframe, object, embed, foreignObject, [onclick]')).toBeNull();
  for (const el of $$(root, '*')) expect(el.getAttribute('style') ?? '').not.toMatch(/url|expression/i);
  expect($(root, '[data-visual-id="embed"]')!.innerHTML).not.toContain('evil.example');
});

test('a forged event on the root or a plain node never reaches the guest', async () => {
  const counter = [
    'function view(n) { return { tag: "div", children: [{ tag: "span", text: "값 " + n }, { tag: "button", attrs: { "aria-label": "더하기" }, on: { click: "inc" }, text: "더하기" }] }; }',
    'function init() { return { state: { n: 0 }, view: view(0) }; }',
    'function update(state, event) { var n = state.n; if (event.name === "inc") n = n + 1; return { state: { n: n }, view: view(n) }; }',
  ].join('\n');
  const captured = capture();
  open = mountAnswer([visual('counter', counter, null, { caption: '세기' })], { onvisualstate: captured.onvisualstate });
  const root = open.target;
  await wait(() => expect(captured.states.counter).toEqual({ n: 0 }));

  const figure = $(root, 'figure')!;
  const span = $(root, 'figure span')!;
  figure.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  span.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  span.dispatchEvent(new CustomEvent('input', { bubbles: true, detail: 42 }));
  span.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(captured.states.counter).toEqual({ n: 0 });
  expect(textOf(root)).toContain('값 0');

  await userEvent.click($(root, 'figure button')!);
  await wait(() => expect(captured.states.counter).toEqual({ n: 1 }));
});
