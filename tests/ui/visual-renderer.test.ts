// The answer renderer in real Chromium: trusted prose with and without
// visuals, keyboard and accessible names, reduced motion, narrow/wide layouts,
// the failure fallback, and worker/listener/object-URL release.
import { commands, page, userEvent } from 'vitest/browser';
import { afterEach, expect, test, vi } from 'vitest';
import '../../src/ui/app.css';
import { mountAnswer, type AnswerHarness } from './visual-harness.svelte';
import { BAD_TAG, GRADIENT, PROCESS, SOFTMAX, visual } from './visual-fixtures';
import { sanitizeView } from '../../src/ui/visual/tree';
import type { DiagramBlock } from '../../src/ui/visual/contract';

let open: AnswerHarness | null = null;

afterEach(() => {
  open?.close();
  open = null;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const $ = <T extends Element = HTMLElement>(root: ParentNode, selector: string) => root.querySelector<T>(selector);
const $$ = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const textOf = (root: ParentNode) => (root.textContent ?? '').replace(/\s+/g, ' ').trim();
const wait = (check: () => void, timeout = 20_000) => vi.waitFor(check, { timeout, interval: 20 });
const media = commands as unknown as { emulateMedia: (value: { reducedMotion: 'reduce' | 'no-preference' }) => Promise<void> };

// The browser page itself is served by Vite with the build-revision plugin, so
// this reads the identity of the code under test; the name carries the value
// into the JUnit receipt.
const servedHead = document.querySelector('meta[name="wiki-build-head"]')?.getAttribute('content') ?? 'missing';

test(`the served browser page names its build ${servedHead}`, () => {
  expect(servedHead).toMatch(/^[0-9a-f]{40}$/);
});

const UNLABELLED_SLIDER = `
function view(t) { return { tag: 'input', attrs: { type: 'range', min: '0', max: '10', step: '1', value: String(t) }, on: { input: 't' } }; }
function init() { return { state: 5, view: view(5) }; }
function update(state, event) { var t = Number(event.value); return { state: t, view: view(t) }; }
`;

test('markers resolve only to local definitions and background is color-only', () => {
  const line = { tag: 'line', attrs: { 'marker-end': 'url(#tip)' } };
  const marker = { tag: 'marker', attrs: { id: 'tip', orient: 'auto', markerWidth: '5', refX: '2' } };
  const svg = { tag: 'svg', attrs: { preserveAspectRatio: 'xMidYMid meet' }, style: { background: '#abc' },
    children: [line, { tag: 'defs', children: [marker] }] };
  const safe = sanitizeView(svg);
  const id = safe.children[1].children[0].attrs.id;
  expect(id).not.toBe('tip');
  expect(safe.children[0].attrs['marker-end']).toBe(`url(#${id})`);
  expect(safe.style).toEqual({ 'background-color': '#abc' });
  for (const children of [[line], [marker, marker], [{ ...marker, children: [line] }]]) {
    expect(() => sanitizeView({ ...svg, children })).toThrow();
  }
  line.attrs['marker-end'] = 'url(outside.svg#tip)';
  expect(() => sanitizeView(svg)).toThrow();
});

test('diagrams wrap Korean, escape labels and restore bounded step overrides', async () => {
  const block: DiagramBlock = { kind: 'diagram', layout: 'sequence', id: '__proto__', caption: '순서',
    nodes: [{ id: 'a', label: '입력된토큰들의가중치를모두더해서정규화합니다', tone: 'neutral' },
      { id: 'b', label: '<image/>', tone: 'primary', value: '준비' }],
    steps: [{ note: '첫 단계', active: ['a'] }, { note: '끝', active: ['b'], values: { b: '완료' } }] };
  const onvisualstate = vi.fn();
  open = mountAnswer([block], { visualStates: { ['__proto__']: { step: 9 } }, onvisualstate });
  const root = open.target;
  root.style.width = '280px';
  await wait(() => expect($(root, 'svg')!.getBoundingClientRect().width).toBeLessThan(280));
  expect($(root, 'image')).toBeNull();
  expect(textOf(root)).toContain('<image/>');
  expect($$(root, 'g.active text').length).toBeGreaterThan(1);
  $(root, '[aria-label="다음 단계"]')!.click();
  await wait(() => expect(textOf(root)).toContain('완료'));
  expect(onvisualstate).toHaveBeenCalledWith('__proto__', { step: 1 });
  open.close();
  open = mountAnswer([block], { visualStates: { ['__proto__']: { step: 1 } } });
  expect(textOf(open.target)).toContain('완료');
  $(open.target, '[aria-label="이전 단계"]')!.click();
  await wait(() => expect(textOf(open!.target)).toContain('준비'));
});

// Geometry of one rendered diagram: SVG bounds, stage scroll overflow, and
// whether any text is clipped by the SVG or overlaps another text box.
function diagramGeometry(root: ParentNode) {
  const svg = root.querySelector('svg')!;
  const bounds = svg.getBoundingClientRect();
  const stage = svg.parentElement!;
  const texts = [...svg.querySelectorAll('text')].map((t) => t.getBoundingClientRect());
  const boxes = [...svg.querySelectorAll('g rect')].map((r) => r.getBoundingClientRect());
  return {
    width: bounds.width,
    height: bounds.height,
    overflow: stage.scrollWidth - stage.clientWidth,
    clipped: texts.some((r) => r.left < bounds.left - 1 || r.right > bounds.right + 1 || r.top < bounds.top - 1 || r.bottom > bounds.bottom + 1),
    overlap: texts.some((r, i) => texts.slice(i + 1).some((s) =>
      r.left < s.right && s.left < r.right && r.top < s.bottom && s.top < r.bottom)),
    boxes: boxes.map((b) => ({ left: b.left, right: b.right, top: b.top, bottom: b.bottom })),
  };
}

const DIT: DiagramBlock = {
  kind: 'diagram', id: 'dit', caption: '확산 변환기(DiT)의 조건부 블록 구조', layout: 'flow',
  nodes: [
    { id: 'latent', label: '입력 잠재 벡터', tone: 'neutral' },
    { id: 'patch', label: '패치 임베딩', tone: 'primary' },
    { id: 'cond', label: '타임스텝 조건', tone: 'accent' },
    { id: 'block1', label: 'DiT 블록 LayerNorm', tone: 'primary' },
    { id: 'block2', label: 'DiT 블록 2', tone: 'primary' },
    { id: 'unpatch', label: '역패치화', tone: 'neutral' },
    { id: 'output', label: '출력 이미지', tone: 'accent' },
  ],
  edges: [
    { from: 'latent', to: 'patch', label: '패치 분할' },
    { from: 'patch', to: 'block1', label: '토큰 임베딩' },
    { from: 'cond', to: 'block1', label: 'AdaLN 변조' },
    { from: 'cond', to: 'block2', label: 'AdaLN 변조' },
    { from: 'block1', to: 'block2', label: '잔차 연결' },
    { from: 'patch', to: 'block2', label: '원본 토큰' },
    { from: 'block2', to: 'unpatch', label: '노이즈 예측' },
    { from: 'unpatch', to: 'output', label: '역패치' },
  ],
  steps: [
    { note: '조건 임베딩이 각 블록의 스케일과 편향을 정합니다.', active: ['cond', 'block1'] },
    { note: '원본 토큰이 둘째 블록으로도 전달됩니다.', active: ['patch', 'block2'] },
  ],
};

test('flow arrows fit between layers and labels keep separate line boxes at a wide width', async () => {
  const nodes = ['a','b','c'].map(id => ({ id, label: '정규화된 가중치 (소프트맥스 스케일)', tone: 'primary' as const }));
  const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
  open = mountAnswer([{ kind: 'diagram', id: 'flow', caption: '가중치', layout: 'flow', nodes, edges }]);
  const root = open.target;
  root.style.width = '900px';
  await wait(() => expect(Number($(root, 'svg')!.getAttribute('width'))).toBe(868));
  await wait(() => {
    const boxes = $$(root, 'g rect').map(r => r.getBoundingClientRect());
    expect(boxes[1].left).toBeGreaterThan(boxes[0].right);
    expect(boxes[2].left).toBeGreaterThan(boxes[1].right);
  });
  expect($$(root, 'path')).toHaveLength(4);
  for (const group of $$(root, 'g')) {
    const lines = $$(group, 'text').map(t => t.getBoundingClientRect());
    expect(lines.length).toBeGreaterThan(1);
    lines.slice(1).forEach((line,i) => expect(line.top).toBeGreaterThanOrEqual(lines[i].bottom));
  }
  const geometry = diagramGeometry(root);
  expect(geometry.overflow).toBe(0);
  expect(geometry.clipped).toBe(false);
  expect(geometry.overlap).toBe(false);
});

test('flow lays out left to right at a wide width and top to bottom at a narrow width', async () => {
  const nodes = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ id, label: `단계 ${i + 1}`, tone: 'neutral' as const }));
  const edges = nodes.slice(1).map((node, i) => ({ from: nodes[i].id, to: node.id, label: `전달 ${i + 1}` }));
  open = mountAnswer([{ kind: 'diagram', id: 'chain', caption: '여섯 단계', layout: 'flow', nodes, edges }]);
  const root = open.target;

  root.style.width = '900px';
  await wait(() => expect(Number($(root, 'svg')!.getAttribute('width'))).toBe(868));
  await wait(() => {
    const boxes = $$(root, 'g rect').map((r) => r.getBoundingClientRect());
    expect(boxes[1].left).toBeGreaterThanOrEqual(boxes[0].right - 1);
    expect(Math.max(...boxes.map((b) => b.top)) - Math.min(...boxes.map((b) => b.top))).toBeLessThan(2);
  });
  let geometry = diagramGeometry(root);
  expect(geometry.overflow).toBe(0);
  expect(geometry.clipped).toBe(false);
  expect(geometry.overlap).toBe(false);
  expect(geometry.width).toBeLessThanOrEqual(868.5);
  for (const box of geometry.boxes) expect(box.right - box.left).toBeGreaterThanOrEqual(119);

  root.style.width = '360px';
  await wait(() => expect(Number($(root, 'svg')!.getAttribute('width'))).toBe(328));
  await wait(() => {
    const boxes = $$(root, 'g rect').map((r) => r.getBoundingClientRect());
    expect(boxes[1].top).toBeGreaterThanOrEqual(boxes[0].bottom - 1);
    expect(Math.abs(boxes[5].left - boxes[0].left)).toBeLessThan(1);
  });
  geometry = diagramGeometry(root);
  expect(geometry.width).toBeLessThanOrEqual(328.5);
  expect(geometry.overflow).toBe(0);
  expect(geometry.clipped).toBe(false);
  expect(geometry.overlap).toBe(false);
});

test('branching flow with skip edges fits its card top to bottom and left to right without crossing boxes', async () => {
  open = mountAnswer([DIT]);
  const root = open.target;
  root.style.width = '400px';
  await wait(() => expect(Number($(root, 'svg')!.getAttribute('width'))).toBe(368));
  await wait(() => expect($$(root, 'g')).toHaveLength(7));
  await wait(() => {
    const boxes = $$(root, 'g rect').map((r) => r.getBoundingClientRect());
    expect(boxes[1].top).toBeGreaterThanOrEqual(boxes[0].bottom - 1);
  });
  const geometry = diagramGeometry(root);
  expect(geometry.boxes).toHaveLength(7);
  expect(geometry.overflow).toBe(0);
  expect(geometry.clipped).toBe(false);
  expect(geometry.overlap).toBe(false);
  const [latent, patch, cond, block1, block2, unpatch, output] = geometry.boxes;
  expect((patch.top + patch.bottom) / 2).toBeCloseTo((cond.top + cond.bottom) / 2, 0);
  expect(cond.left).toBeGreaterThanOrEqual(patch.right - 1);
  expect(block1.top).toBeGreaterThanOrEqual(patch.bottom - 1);
  expect(block2.top).toBeGreaterThanOrEqual(block1.bottom - 1);
  expect(unpatch.top).toBeGreaterThanOrEqual(block2.bottom - 1);
  expect(output.top).toBeGreaterThanOrEqual(unpatch.bottom - 1);
  expect(latent.top).toBeLessThan(patch.top);
  // No route crosses the inside of a node box; the two skip edges use the side lane.
  const routesOffBoxes = (boxes: typeof geometry.boxes) => {
    const inner = boxes.map((b) => ({ left: b.left + 1, right: b.right - 1, top: b.top + 1, bottom: b.bottom - 1 }));
    for (const path of $$(root, 'path') as unknown as SVGPathElement[]) {
      const length = path.getTotalLength();
      const matrix = path.getScreenCTM()!;
      for (let d = 0; d <= length; d += 2) {
        const at = path.getPointAtLength(d);
        const point = new DOMPoint(at.x, at.y).matrixTransform(matrix);
        expect(inner.some((r) => point.x > r.left && point.x < r.right && point.y > r.top && point.y < r.bottom)).toBe(false);
      }
    }
  };
  routesOffBoxes(geometry.boxes);

  // The same branches go left to right at a wide width, with 120 px boxes.
  root.style.width = '900px';
  await wait(() => expect(Number($(root, 'svg')!.getAttribute('width'))).toBe(868));
  await wait(() => {
    const boxes = $$(root, 'g rect').map((r) => r.getBoundingClientRect());
    expect(boxes[1].left).toBeGreaterThanOrEqual(boxes[0].right - 1);
    expect(Math.abs(boxes[2].left - boxes[1].left)).toBeLessThan(1);
    expect(boxes[3].left).toBeGreaterThanOrEqual(boxes[2].right - 1);
  });
  const wide = diagramGeometry(root);
  expect(wide.overflow).toBe(0);
  expect(wide.clipped).toBe(false);
  expect(wide.overlap).toBe(false);
  for (const box of wide.boxes) expect(box.right - box.left).toBeGreaterThanOrEqual(119);
  routesOffBoxes(wide.boxes);
});

test('skip lanes stay inside the SVG in both orientations and label choices', async () => {
  const blocks: DiagramBlock[] = [
    {
      kind: 'diagram', id: 'skip-a', caption: '건너뛰기', layout: 'flow',
      nodes: ['a', 'b', 'c'].map((id, i) => ({ id, label: `단계 ${i + 1}`, tone: 'neutral' as const })),
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'c' }],
    },
    {
      kind: 'diagram', id: 'skip-b', caption: '건너뛰기 둘', layout: 'flow',
      nodes: ['a', 'b', 'c', 'd'].map((id, i) => ({ id, label: `단계 ${i + 1}`, tone: 'neutral' as const })),
      edges: [
        { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' },
        { from: 'a', to: 'c', label: '건너뛰기' }, { from: 'a', to: 'd' },
      ],
    },
  ];
  for (const block of blocks) {
    open = mountAnswer([block]);
    const root = open.target;
    for (const width of [900, 360]) {
      root.style.width = `${width}px`;
      await wait(() => expect(Number($(root, 'svg')!.getAttribute('width'))).toBe(width - 32));
      const svg = $(root, 'svg')!;
      const sceneW = Number(svg.getAttribute('width'));
      const sceneH = Number(svg.getAttribute('height'));
      expect($$(root, 'g')).toHaveLength('nodes' in block ? block.nodes.length : 0);
      for (const path of $$(root, 'path') as unknown as SVGPathElement[]) {
        const b = path.getBBox();
        expect(b.x).toBeGreaterThanOrEqual(-0.01);
        expect(b.y).toBeGreaterThanOrEqual(-0.01);
        expect(b.x + b.width).toBeLessThanOrEqual(sceneW + 0.01);
        expect(b.y + b.height).toBeLessThanOrEqual(sceneH + 0.01);
      }
    }
    open.close();
    open = null;
  }
});

test('flow keeps ASCII words whole when a label wraps', async () => {
  const block: DiagramBlock = {
    kind: 'diagram', id: 'tokens', caption: '정규화', layout: 'flow',
    nodes: [
      { id: 'in', label: '입력', tone: 'neutral' },
      { id: 'norm', label: '정규화가중치벡터LayerNorm검사', tone: 'primary' },
      { id: 'aux', label: '보조 경로', tone: 'neutral' },
      { id: 'out', label: '출력', tone: 'neutral' },
    ],
    edges: [
      { from: 'in', to: 'norm' }, { from: 'in', to: 'aux' },
      { from: 'norm', to: 'out' }, { from: 'aux', to: 'out' },
    ],
  };
  open = mountAnswer([block]);
  const root = open.target;
  root.style.width = '360px';
  await wait(() => expect(Number($(root, 'svg')!.getAttribute('width'))).toBe(328));
  await wait(() => expect($$(root, 'g')).toHaveLength(4));
  await wait(() => {
    const boxes = $$(root, 'g rect').map((r) => r.getBoundingClientRect());
    expect((boxes[1].top + boxes[1].bottom) / 2).toBeCloseTo((boxes[2].top + boxes[2].bottom) / 2, 0);
    expect(boxes[2].left).toBeGreaterThanOrEqual(boxes[1].right - 1);
    expect(boxes[3].top).toBeGreaterThanOrEqual(boxes[1].bottom - 1);
  });
  const lines = $$($$(root, 'g')[1], 'text').map((t) => t.textContent ?? '');
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.join('')).toContain('LayerNorm');
  const token = 'LayerNorm';
  const split = lines.some((line, i) => Array.from({ length: token.length - 1 }, (_, k) => k + 1)
    .some((k) => line.endsWith(token.slice(0, k)) && (lines[i + 1] ?? '').startsWith(token.slice(k))));
  expect(split).toBe(false);
  const geometry = diagramGeometry(root);
  expect(geometry.overflow).toBe(0);
  expect(geometry.clipped).toBe(false);
  expect(geometry.overlap).toBe(false);
});

test('sequence stages run in a row at a wide width and stack top to bottom at a narrow width', async () => {
  const nodes = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, label: `단계 ${i + 1}`, tone: 'neutral' as const }));
  open = mountAnswer([{ kind: 'diagram', id: 'seq', caption: '순서', layout: 'sequence', nodes }]);
  const root = open.target;
  root.style.width = '900px';
  await wait(() => expect(Number($(root, 'svg')!.getAttribute('width'))).toBe(868));
  await wait(() => expect($$(root, 'g')).toHaveLength(4));
  await wait(() => {
    const boxes = $$(root, 'g rect').map((r) => r.getBoundingClientRect());
    expect(boxes[1].left).toBeGreaterThanOrEqual(boxes[0].right - 1);
    expect(Math.max(...boxes.map((b) => b.top)) - Math.min(...boxes.map((b) => b.top))).toBeLessThan(2);
  });
  let geometry = diagramGeometry(root);
  expect(geometry.overflow).toBe(0);
  expect(geometry.clipped).toBe(false);
  expect(geometry.overlap).toBe(false);
  const scene = $(root, 'svg')!.getBoundingClientRect();
  const last = geometry.boxes[geometry.boxes.length - 1];
  expect(geometry.boxes[0].left - scene.left).toBeGreaterThanOrEqual(11);
  expect(scene.right - last.right).toBeGreaterThanOrEqual(11);
  expect(Math.abs((geometry.boxes[0].left - scene.left) - (scene.right - last.right))).toBeLessThan(1.5);

  root.style.width = '360px';
  await wait(() => expect(Number($(root, 'svg')!.getAttribute('width'))).toBe(328));
  await wait(() => {
    const boxes = $$(root, 'g rect').map((r) => r.getBoundingClientRect());
    expect(boxes[1].top).toBeGreaterThanOrEqual(boxes[0].bottom - 1);
    expect(Math.abs(boxes[1].left - boxes[0].left)).toBeLessThan(1);
  });
  geometry = diagramGeometry(root);
  expect(geometry.overflow).toBe(0);
  expect(geometry.clipped).toBe(false);
  expect(geometry.overlap).toBe(false);
});

test('compare, matrix and plot layouts render their labels, cells and axes', async () => {
  const blocks: DiagramBlock[] = [
    { kind: 'diagram', id: 'cmp', caption: '두 방식 비교', layout: 'compare',
      nodes: [{ id: 'a', label: '방식 A', tone: 'neutral' }, { id: 'b', label: '방식 B', tone: 'accent' }],
      attributes: [{ label: '속도', values: { a: '빠름', b: '느림' } }, { label: '메모리', values: { a: '많음', b: '적음' } }],
      steps: [{ note: 'A 를 봅니다', active: ['a'] }, { note: 'B 를 봅니다', active: ['b'] }] },
    { kind: 'diagram', id: 'mat', caption: '질의와 키', layout: 'matrix',
      nodes: [{ id: 'r1', label: '질의 1', tone: 'neutral' }, { id: 'r2', label: '질의 2', tone: 'neutral' }],
      columns: [{ id: 'c1', label: '키 1' }, { id: 'c2', label: '키 2' }],
      cells: [
        { row: 'r1', column: 'c1', value: 0.8, tone: 'accent' }, { row: 'r1', column: 'c2', value: 0.2, tone: 'neutral' },
        { row: 'r2', column: 'c1', value: 0.1, tone: 'neutral' }, { row: 'r2', column: 'c2', value: '낮음', tone: 'neutral' },
      ],
      steps: [{ note: '첫 행을 봅니다', active: ['r1'], values: { 'r1:c2': 0.5 } }, { note: '둘째 행', active: ['r2'] }] },
    { kind: 'diagram', id: 'plt', caption: '크기에 따른 정확도', layout: 'plot',
      axes: { x: { label: '모델 크기', min: 0, max: 8 }, y: { label: '정확도', min: 0, max: 1 } },
      nodes: [
        { id: 'p1', label: '1B', tone: 'neutral', x: 1, value: 0.2 },
        { id: 'p2', label: '4B', tone: 'primary', x: 4, value: 0.55 },
        { id: 'p3', label: '8B', tone: 'accent', x: 8, value: 0.8 },
      ],
      steps: [{ note: '1B', active: ['p1'] }, { note: '8B', active: ['p3'], values: { p3: 0.95 } }] },
    { kind: 'diagram', id: 'bar', caption: '블록별 매개변수', layout: 'bars',
      nodes: [
        { id: 'a', label: '임베딩', tone: 'neutral', value: 10 },
        { id: 'b', label: '어텐션', tone: 'primary', value: 40 },
      ],
      steps: [{ note: '임베딩', active: ['a'] }, { note: '어텐션', active: ['b'], values: { b: 80 } }] },
  ];
  open = mountAnswer(blocks);
  const root = open.target;
  root.style.width = '520px';
  await wait(() => expect($$(root, '.visual-card')).toHaveLength(4));
  const [compare, matrix, plot, bars] = $$(root, '.visual-card');
  expect(textOf(bars)).toContain('임베딩');
  expect(textOf(bars)).toContain('40');
  expect(textOf(bars.querySelector('g.active')!)).toContain('임베딩');
  expect(textOf(compare)).toContain('속도');
  expect(textOf(compare)).toContain('빠름');
  expect(textOf(compare)).toContain('느림');
  expect(textOf(compare.querySelector('g.active')!)).toContain('방식 A');
  compare.querySelector<HTMLButtonElement>('[aria-label="다음 단계"]')!.click();
  await wait(() => expect(textOf(compare.querySelector('g.active')!)).toContain('방식 B'));
  expect(textOf(matrix)).toContain('질의 1');
  expect(textOf(matrix)).toContain('낮음');
  expect(textOf(matrix)).toContain('0.5');
  matrix.querySelector<HTMLButtonElement>('[aria-label="다음 단계"]')!.click();
  await wait(() => expect(textOf(matrix)).toContain('0.2'));
  expect(textOf(plot)).toContain('모델 크기');
  expect(textOf(plot)).toContain('정확도');
  // Three point markers and their three legend swatches.
  expect(plot.querySelectorAll('circle')).toHaveLength(6);
  const activePlotText = () => [...plot.querySelectorAll('g.active')].map((group) => textOf(group)).join(' ');
  expect(activePlotText()).toContain('1B');
  plot.querySelector<HTMLButtonElement>('[aria-label="다음 단계"]')!.click();
  await wait(() => expect(activePlotText()).toContain('8B'));
  for (const card of [compare, matrix, plot, bars]) {
    const bounds = card.querySelector('svg')!.getBoundingClientRect();
    for (const text of [...card.querySelectorAll('text')].map((t) => t.getBoundingClientRect())) {
      expect(text.left).toBeGreaterThanOrEqual(bounds.left - 1);
      expect(text.right).toBeLessThanOrEqual(bounds.right + 1);
      expect(text.top).toBeGreaterThanOrEqual(bounds.top - 1);
      expect(text.bottom).toBeLessThanOrEqual(bounds.bottom + 1);
    }
  }
});

test('initialized visuals keep sanitized static snapshots while one worker holds the slot', async () => {
  const Base = globalThis.Worker;
  let created = 0;
  let terminated = 0;
  class SpyWorker extends Base {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      created++;
    }
    terminate() {
      terminated++;
      super.terminate();
    }
  }
  vi.stubGlobal('Worker', SpyWorker);
  const states: Record<string, any> = {};
  open = mountAnswer(
    [visual('process', PROCESS, null, { caption: '요청 처리' }), visual('softmax', SOFTMAX, { temperature: 1 }, { caption: '온도' })],
    { onvisualstate: (id, state) => (states[id] = state) },
  );
  const root = open.target;
  await wait(() => expect(states.process).toEqual({ step: 0 }));
  expect($(root, '[data-visual-id="process"] .vto-visual-snapshot')!.hasAttribute('hidden')).toBe(true);
  await userEvent.click($(root, '[data-visual-id="softmax"] button.vto-visual-activate')!);
  await wait(() => expect(states.softmax).toEqual({ temperature: 1 }));
  const snapshot = $(root, '[data-visual-id="process"] .vto-visual-snapshot')!;
  expect(snapshot.hasAttribute('hidden')).toBe(false);
  expect(textOf(snapshot)).toContain('현재 단계: 1');
  expect(snapshot.querySelector('button')).toBeNull();
  expect(snapshot.querySelector('input')).toBeNull();
  expect($(root, '[data-visual-id="process"] button[aria-label="다음 단계"]')).toBeNull();
  expect($(root, '[data-visual-id="softmax"] input[type="range"]')).not.toBeNull();
  expect(created).toBe(2);
  expect(terminated).toBe(1);
  await userEvent.click($(root, '[data-visual-id="process"] button.vto-visual-activate')!);
  await wait(() => expect(textOf($(root, '[data-visual-id="process"]'))).toContain('현재 단계: 1'));
  await wait(() => expect(textOf($(root, '[data-visual-id="softmax"] .vto-visual-snapshot'))).toContain('온도'));
  expect($(root, '[data-visual-id="softmax"] .vto-visual-snapshot')!.hasAttribute('hidden')).toBe(false);
  expect($(root, '[data-visual-id="softmax"] input[type="range"]')).toBeNull();
  expect(created).toBe(3);
  expect(terminated).toBe(2);
  // A saved P26 state restores the view in a fresh mount.
  await wait(() => expect($(root, '[data-visual-id="process"] button[aria-label="다음 단계"]')).not.toBeNull());
  await userEvent.click($(root, '[data-visual-id="process"] button[aria-label="다음 단계"]')!);
  await wait(() => expect(states.process.step).toBe(1));
  open.close();
  open = null;
  open = mountAnswer([visual('process', PROCESS, null, { caption: '요청 처리' })], { visualStates: { process: { step: 1 } } });
  await wait(() => expect(textOf(open!.target)).toContain('현재 단계: 2'));
});

test('prose loads bundled Korean faces and renders escaped Markdown in reading order', async () => {
  const start = performance.now();
  open = mountAnswer([{ kind: 'prose', text: [
    '## 창발적 속성', '', '첫 **문단**은 `x < y`입니다.', '', '둘째 문단입니다.',
    '- **블록**을 쌓습니다.', '- <img src=x onerror=alert(1)>', '', '1. `n`번', '2. 출력',
  ].join('\n') }]);
  const prose = $(open.target, '.vto-prose')!;
  const style = getComputedStyle(prose);
  expect(parseFloat(style.letterSpacing) / parseFloat(style.fontSize)).toBeGreaterThanOrEqual(0.03);
  expect(parseFloat(style.lineHeight) / parseFloat(style.fontSize)).toBeGreaterThanOrEqual(1.8);
  expect(style.fontFamily).toMatch(/^["']?Pretendard Prose/);
  for (const weight of [400, 700]) {
    const faces = await document.fonts.load(`${weight} 16px "Pretendard Prose"`, '한글');
    expect(faces.map(face => face.status)).toEqual(['loaded']);
  }
  const fonts = performance.getEntriesByType('resource').filter(e => /\.woff2(\?|$)/.test(e.name));
  expect(fonts.every(e => new URL(e.name).origin === location.origin)).toBe(true);
  expect(fonts.map(e => e.name).join(' ')).toContain('Pretendard-Regular.subset.woff2');
  expect(fonts.map(e => e.name).join(' ')).toContain('Pretendard-Bold.subset.woff2');
  expect(performance.getEntriesByType('resource').filter(e => e.startTime >= start &&
    /^https?:/.test(e.name) && new URL(e.name).origin !== location.origin)).toEqual([]);
  expect([...prose.children].map(e => e.tagName)).toEqual(['H4', 'P', 'P', 'UL', 'OL']);
  expect($$(prose, 'strong').map(textOf)).toEqual(['문단', '블록']);
  expect($$(prose, 'code').map(textOf)).toEqual(['x < y', 'n']);
  expect($$(prose, 'ul li').map(textOf)).toEqual(['블록을 쌓습니다.', '<img src=x onerror=alert(1)>']);
  expect($$(prose, 'ol li').map(textOf)).toEqual(['n번', '출력']);
  expect($(prose, 'img')).toBeNull();
  expect(textOf(prose)).not.toMatch(/##|\*\*|`|- |\d\./);
});

test('a prose-only answer renders trusted text and starts no visual worker', () => {
  const Base = globalThis.Worker;
  let created = 0;
  class CountingWorker extends Base {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      created++;
    }
  }
  vi.stubGlobal('Worker', CountingWorker);

  open = mountAnswer([
    { kind: 'prose', text: '첫 문단입니다.' },
    { kind: 'code', language: 'python', text: 'print(1)' },
    { kind: 'equation', text: 'x_{n+1} = x_n - η·2x_n' },
    { kind: 'prose', text: '둘째 문단입니다.' },
  ]);
  const root = open.target;
  expect($$(root, '.vto-prose').map((p) => textOf(p))).toEqual(['첫 문단입니다.', '둘째 문단입니다.']);
  expect(textOf($(root, 'pre'))).toBe('print(1)');
  expect(textOf($(root, '.vto-equation'))).toBe('x_{n+1} = x_n - η·2x_n');
  expect($(root, 'figure')).toBeNull();
  expect(created).toBe(0);
});

test('trusted prose stays text while a visual block renders beside it', async () => {
  const captured = { states: {} as Record<string, any>, onvisualstate: (id: string, state: unknown) => (captured.states[id] = state) };
  open = mountAnswer(
    [
      { kind: 'prose', text: '아래 그림은 <b>요청</b>이 흐르는 순서를 보여 줍니다.' },
      visual('process', PROCESS, null, { caption: '요청 처리 과정' }),
      { kind: 'prose', text: '마지막 문단입니다.' },
    ],
    { onvisualstate: captured.onvisualstate },
  );
  const root = open.target;
  await wait(() => expect($(root, 'figure button')).toBeTruthy());
  expect($$(root, '.vto-prose').map((p) => textOf(p))[0]).toBe('아래 그림은 <b>요청</b>이 흐르는 순서를 보여 줍니다.');
  expect($(root, '.vto-prose b')).toBeNull();
  expect(textOf($(root, 'figure figcaption'))).toBe('요청 처리 과정');
  expect(captured.states.process).toEqual({ step: 0 });
});

test('controls work by keyboard and carry accessible names', async () => {
  const captured = { states: {} as Record<string, any>, onvisualstate: (id: string, state: unknown) => (captured.states[id] = state) };
  open = mountAnswer(
    [
      visual('process', PROCESS, null, { caption: '요청 처리' }),
      visual('unlabelled', UNLABELLED_SLIDER, null, { caption: '설정' }),
    ],
    { onvisualstate: captured.onvisualstate },
  );
  const root = open.target;
  await wait(() => expect($(root, '[data-visual-id="process"] button[aria-label="다음 단계"]')).toBeTruthy());

  // The accessibility tree resolves the program's own label.
  const next = page.getByRole('button', { name: '다음 단계' }).element() as HTMLButtonElement;
  next.focus();
  await userEvent.keyboard('{Enter}');
  await wait(() => expect(captured.states.process.step).toBe(1));
  await userEvent.keyboard(' ');
  await wait(() => expect(captured.states.process.step).toBe(2));

  const labelled = $(root, '[data-visual-id="process"] button[aria-label="이전 단계"]')!;
  expect(labelled.getAttribute('aria-label')).toBe('이전 단계');

  // Activating the second visual replaces the first worker.
  await userEvent.click($(root, '[data-visual-id="unlabelled"] button.vto-visual-activate')!);
  await wait(() => expect($(root, '[data-visual-id="unlabelled"] input')).toBeTruthy());
  const unlabelled = $(root, '[data-visual-id="unlabelled"] input')!;
  expect(unlabelled.getAttribute('aria-label')).toBe('설정 조절');
});

test('reduced motion removes the visual entrance animation', async () => {
  open = mountAnswer([visual('process', PROCESS, null, { caption: '요청 처리' })]);
  await wait(() => expect($(open!.target, 'figure button')).toBeTruthy());
  const stage = $(open!.target, '.vto-visual-stage')!;
  expect(getComputedStyle(stage).animationName).toContain('vto-visual-in');
  await media.emulateMedia({ reducedMotion: 'reduce' });
  try {
    expect(getComputedStyle(stage).animationName).toBe('none');
  } finally {
    await media.emulateMedia({ reducedMotion: 'no-preference' });
  }
});

test('narrow and wide layouts keep the visual inside the page', async () => {
  const initial = { width: window.innerWidth, height: window.innerHeight };
  try {
    await page.viewport(360, 800);
    open = mountAnswer([visual('gradient', GRADIENT, null, { caption: '경사 하강' })]);
    await wait(() => expect($(open!.target, 'svg')).toBeTruthy());
    const narrow = $(open!.target, 'figure')!;
    expect(narrow.getBoundingClientRect().right).toBeLessThanOrEqual(360.5);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(360);
    // The 400 px drawing scrolls inside its own stage, not the page.
    expect($(open!.target, '.vto-visual-stage')!.scrollWidth).toBeGreaterThan(0);

    open.close();
    open = null;
    await page.viewport(1280, 800);
    open = mountAnswer([visual('gradient', GRADIENT, null, { caption: '경사 하강' })]);
    await wait(() => expect($(open!.target, 'svg')).toBeTruthy());
    const wide = $(open!.target, 'figure')!;
    expect(wide.getBoundingClientRect().right).toBeLessThanOrEqual(1280.5);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(1280);
  } finally {
    await page.viewport(initial.width, initial.height);
  }
});

test('a rejected visual shows its caption, fallback text and a trusted retry that still responds', async () => {
  const Base = globalThis.Worker;
  let workers = 0;
  vi.stubGlobal('Worker', class extends Base {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      workers++;
    }
  });
  open = mountAnswer([visual('rejected', BAD_TAG, null, { caption: '잘못된 그림', fallback: '이 그림은 표시할 수 없습니다.' })]);
  const root = open.target;
  await wait(() => expect(textOf($(root, '[data-visual-id="rejected"]')!)).toContain('이 그림은 표시할 수 없습니다.'));
  expect(textOf($(root, 'figcaption'))).toBe('잘못된 그림');
  expect($(root, '[data-visual-id="rejected"] script')).toBeNull();
  const retry = $(root, '[data-visual-id="rejected"] button')! as HTMLButtonElement;
  expect(textOf(retry)).toBe('다시 시도');
  await userEvent.click(retry);
  await wait(() => expect(workers).toBe(2));
  await wait(() => expect(textOf($(root, '.vto-visual-fallback')!)).toContain('이 그림은 표시할 수 없습니다.'));
});

test('closing, switching and failure release workers, listeners and object URLs', async () => {
  const Base = globalThis.Worker;
  let created = 0;
  let terminated = 0;
  let added = 0;
  let removed = 0;
  class SpyWorker extends Base {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      created++;
    }
    terminate() {
      terminated++;
      super.terminate();
    }
    addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
      added++;
      super.addEventListener(type, listener, options);
    }
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) {
      removed++;
      super.removeEventListener(type, listener, options);
    }
  }
  vi.stubGlobal('Worker', SpyWorker);
  const createObjectURL = vi.spyOn(URL, 'createObjectURL');

  open = mountAnswer([visual('process', PROCESS, null, { caption: '요청 처리' })]);
  await wait(() => expect($(open!.target, 'figure button')).toBeTruthy());
  expect(created).toBe(1);

  // Switching to a different block disposes the first worker, not both.
  open.setBlocks([visual('gradient', GRADIENT, null, { caption: '경사 하강' })]);
  await wait(() => expect($(open!.target, '[data-visual-id="gradient"]')).toBeTruthy());
  await wait(() => expect($(open!.target, '[data-visual-id="gradient"] svg')).toBeTruthy());
  expect(created).toBe(2);
  expect(terminated).toBe(1);

  // A rejected program's worker is terminated as part of failing.
  open.setBlocks([visual('bad', BAD_TAG, null, { caption: '잘못된 그림', fallback: '표시할 수 없습니다.' })]);
  await wait(() => expect(textOf(open!.target)).toContain('표시할 수 없습니다.'));
  expect(terminated).toBe(3);

  open.close();
  open = null;
  expect(created).toBe(3);
  expect(terminated).toBe(3);
  expect(added).toBe(removed);
  expect(createObjectURL).not.toHaveBeenCalled();
});

test('an answer runs one visual at a time and restores state after switching', async () => {
  const Base = globalThis.Worker;
  let created = 0;
  let terminated = 0;
  class SpyWorker extends Base {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      created++;
    }
    terminate() {
      terminated++;
      super.terminate();
    }
  }
  vi.stubGlobal('Worker', SpyWorker);
  const states: Record<string, any> = {};
  open = mountAnswer(
    [
      visual('process', PROCESS, null, { caption: '요청 처리' }),
      visual('softmax', SOFTMAX, { temperature: 1 }, { caption: '온도' }),
      visual('gradient', GRADIENT, null, { caption: '경사 하강' }),
    ],
    { onvisualstate: (id, state) => (states[id] = state) },
  );
  const root = open.target;

  await wait(() => expect(states.process).toEqual({ step: 0 }));
  expect(created).toBe(1);
  expect(states.softmax).toBeUndefined();
  expect($(root, '[data-visual-id="softmax"] button.vto-visual-activate')).toBeTruthy();
  expect($(root, '[data-visual-id="gradient"] button.vto-visual-activate')).toBeTruthy();

  await userEvent.click($(root, '[data-visual-id="process"] button[aria-label="다음 단계"]')!);
  await wait(() => expect(states.process.step).toBe(1));

  await userEvent.click($(root, '[data-visual-id="softmax"] button.vto-visual-activate')!);
  await wait(() => expect(states.softmax).toEqual({ temperature: 1 }));
  expect(created).toBe(2);
  expect(terminated).toBe(1);
  const slider = $(root, '[data-visual-id="softmax"] input[type="range"]')! as HTMLInputElement;
  slider.focus();
  await userEvent.keyboard('{Home}');
  await wait(() => expect(states.softmax.temperature).toBeCloseTo(0.1, 6));

  await userEvent.click($(root, '[data-visual-id="process"] button.vto-visual-activate')!);
  await wait(() => expect(textOf($(root, '[data-visual-id="process"]')!)).toContain('현재 단계: 2'));
  expect(created).toBe(3);
  expect(terminated).toBe(2);

  await userEvent.click($(root, '[data-visual-id="softmax"] button.vto-visual-activate')!);
  await wait(() => expect((($(root, '[data-visual-id="softmax"] input[type="range"]') as HTMLInputElement)?.value)).toBe('0.1'));
  expect(created).toBe(4);
  expect(terminated).toBe(3);
});

test('two answers share the one worker slot and hand it over in turn', async () => {
  const Base = globalThis.Worker;
  let created = 0;
  let terminated = 0;
  class SpyWorker extends Base {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      created++;
    }
    terminate() {
      terminated++;
      super.terminate();
    }
  }
  vi.stubGlobal('Worker', SpyWorker);
  const firstStates: Record<string, any> = {};
  const secondStates: Record<string, any> = {};
  const first = mountAnswer([visual('process', PROCESS, null, { caption: '요청 처리' })], {
    onvisualstate: (id, state) => (firstStates[id] = state),
  });
  let second: AnswerHarness | null = null;
  try {
    await wait(() => expect(firstStates.process).toEqual({ step: 0 }));
    await userEvent.click($(first.target, 'button[aria-label="다음 단계"]')!);
    await wait(() => expect(firstStates.process.step).toBe(1));
    expect(created).toBe(1);
    expect(terminated).toBe(0);

    // A second answer's visual claims the one slot; the first worker is gone
    // and the first answer waits behind its host activation button.
    second = mountAnswer([visual('gradient', GRADIENT, null, { caption: '경사 하강' })], {
      onvisualstate: (id, state) => (secondStates[id] = state),
    });
    await wait(() => expect(secondStates.gradient).toMatchObject({ n: 0 }));
    expect(created).toBe(2);
    expect(terminated).toBe(1);
    expect($(first.target, 'button.vto-visual-activate')).toBeTruthy();
    expect($(first.target, '[data-visual-id="process"] button[aria-label="다음 단계"]')).toBeNull();
    expect($(second.target, '[data-visual-id="gradient"] button[aria-label="한 걸음"]')).toBeTruthy();

    await userEvent.click($(second.target, 'button[aria-label="한 걸음"]')!);
    await wait(() => expect(secondStates.gradient.n).toBe(1));
    await userEvent.click($(first.target, 'button.vto-visual-activate')!);
    await wait(() => expect(textOf($(first.target, '[data-visual-id="process"]'))).toContain('현재 단계: 2'));
    expect(created).toBe(3);
    expect(terminated).toBe(2);
    expect($(second.target, 'button.vto-visual-activate')).toBeTruthy();
  } finally {
    first.close();
    second?.close();
  }
});

test('valid visual ids that are inherited object property names start from their initial state', async () => {
  const names = [
    'constructor',
    'toString',
    'hasOwnProperty',
    'valueOf',
    '__proto__',
    'isPrototypeOf',
    'propertyIsEnumerable',
    'toLocaleString',
    '__defineGetter__',
    '__lookupSetter__',
  ];
  for (const id of names) {
    const states = new Map<string, unknown>();
    const mounted = mountAnswer([visual(id, PROCESS, null, { caption: '그림' })], {
      onvisualstate: (name, state) => states.set(name, state),
    });
    try {
      await wait(() => expect(textOf($(mounted.target, `[data-visual-id="${id}"]`))).toContain('현재 단계: 1'));
      expect(states.get(id)).toEqual({ step: 0 });
      expect(textOf(mounted.target)).not.toContain('이 시각 자료를 표시하지 못했습니다.');
    } finally {
      mounted.close();
    }
  }
});

test('a visual id that resembles a generated prose key does not collide with it', async () => {
  open = mountAnswer([
    { kind: 'prose', text: '앞 문단입니다.' },
    visual('block-0', PROCESS, null, { caption: '그림' }),
  ]);
  const root = open.target;
  await wait(() => expect($(root, 'figure button[aria-label="다음 단계"]')).toBeTruthy());
  expect(textOf($(root, '.vto-prose'))).toBe('앞 문단입니다.');
});
