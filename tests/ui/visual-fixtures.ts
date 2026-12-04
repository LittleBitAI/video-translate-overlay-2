// Offline envelope-v1 fixtures for the visual runtime. Nothing here calls a
// model or a network service: the programs are fixed strings, and the three
// demonstrations deliberately share no topic-specific renderer branch.

import type { AnswerBlock, VisualBlock } from '../../src/ui/visual/contract';

export function visual(id: string, program: string, initial_state: unknown = null, overrides: Partial<VisualBlock> = {}): VisualBlock {
  return {
    kind: 'visual',
    id,
    caption: overrides.caption ?? `${id} 시각 자료`,
    fallback: overrides.fallback ?? '이 시각 자료를 표시하지 못했습니다. 설명을 글로 읽어 주세요.',
    program,
    initial_state,
    ...overrides,
  };
}

export function answer(...blocks: AnswerBlock[]): AnswerBlock[] {
  return blocks;
}

/** A process diagram: four steps in plain HTML, 이전/다음 buttons, highlighted step. */
export const PROCESS = `
function view(state) {
  var steps = [
    { title: '요청 수신', detail: 'Uvicorn이 소켓에서 읽습니다.' },
    { title: 'ASGI 호출', detail: '앱으로 넘깁니다.' },
    { title: '라우팅', detail: '시그니처로 값을 준비합니다.' },
    { title: '응답', detail: '결과를 돌려줍니다.' }
  ];
  var children = [];
  for (var i = 0; i < steps.length; i++) {
    var active = i === state.step;
    children.push({
      tag: 'div',
      attrs: { 'aria-label': '단계 ' + (i + 1) + ': ' + steps[i].title },
      style: {
        padding: '8px 16px',
        'border-radius': '8px',
        border: '1px solid ' + (active ? '#4f8cff' : '#3a3f46'),
        'background-color': active ? '#1d2a44' : 'transparent',
        color: active ? '#f2f4f7' : '#aab2bd'
      },
      children: [
        { tag: 'strong', text: (i + 1) + '. ' + steps[i].title },
        { tag: 'span', text: ' ' + steps[i].detail }
      ]
    });
  }
  children.push({ tag: 'p', text: '현재 단계: ' + (state.step + 1) });
  children.push({
    tag: 'div',
    style: { display: 'flex', gap: '8px', 'margin-top': '8px' },
    children: [
      { tag: 'button', attrs: { disabled: state.step === 0 ? 'true' : 'false', 'aria-label': '이전 단계' }, on: { click: 'prev' }, text: '이전' },
      { tag: 'button', attrs: { disabled: state.step === steps.length - 1 ? 'true' : 'false', 'aria-label': '다음 단계' }, on: { click: 'next' }, text: '다음' }
    ]
  });
  return { tag: 'div', style: { display: 'flex', 'flex-direction': 'column', gap: '4px' }, children: children };
}
function init(input) {
  var step = input && typeof input.step === 'number' ? input.step : 0;
  return { state: { step: step }, view: view({ step: step }) };
}
function update(state, event) {
  var step = state.step;
  if (event.name === 'next') step = Math.min(step + 1, 3);
  if (event.name === 'prev') step = Math.max(step - 1, 0);
  return { state: { step: step }, view: view({ step: step }) };
}
`;

/** Softmax over logits [2, 1, 0, -1]: an SVG bar chart and a 0.1–5 temperature slider. */
export const SOFTMAX = `
var LOGITS = [2, 1, 0, -1];
function probabilities(temperature) {
  var max = Math.max.apply(null, LOGITS);
  var exps = [];
  var sum = 0;
  for (var i = 0; i < LOGITS.length; i++) {
    var e = Math.exp((LOGITS[i] - max) / temperature);
    exps.push(e);
    sum += e;
  }
  var probs = [];
  for (var j = 0; j < exps.length; j++) probs.push(exps[j] / sum);
  return probs;
}
function view(state) {
  var probs = probabilities(state.temperature);
  var bars = [];
  var labels = [];
  for (var i = 0; i < LOGITS.length; i++) {
    var h = probs[i] * 160;
    var x = 40 + i * 90;
    bars.push({ tag: 'rect', attrs: { x: String(x), y: String(190 - h), width: '60', height: h.toFixed(2), rx: '4', fill: '#4f8cff' } });
    bars.push({ tag: 'text', attrs: { x: String(x + 30), y: '210', 'text-anchor': 'middle', 'font-size': '12', fill: '#f2f4f7' }, text: 'z=' + LOGITS[i] });
    labels.push({ tag: 'text', attrs: { x: String(x + 30), y: String(180 - h), 'text-anchor': 'middle', 'font-size': '12', fill: '#ffd24a' }, text: probs[i].toFixed(6) });
  }
  return {
    tag: 'div',
    children: [
      { tag: 'svg', attrs: { viewBox: '0 0 400 220', width: '400', height: '220', 'aria-label': '온도별 클래스 확률 막대' }, children: bars.concat(labels) },
      { tag: 'label', style: { display: 'flex', 'flex-direction': 'column', gap: '4px', 'margin-top': '8px' }, children: [
        { tag: 'span', text: '온도 ' + state.temperature.toFixed(1) },
        { tag: 'input', attrs: { type: 'range', min: '0.1', max: '5', step: '0.1', value: String(state.temperature), 'aria-label': '온도' }, on: { input: 'temperature' } }
      ] }
    ]
  };
}
function init(input) {
  var t = input && typeof input.temperature === 'number' ? input.temperature : 1;
  return { state: { temperature: t }, view: view({ temperature: t }) };
}
function update(state, event) {
  var t = state.temperature;
  if (event.name === 'temperature') {
    var v = Number(event.value);
    if (isFinite(v)) t = Math.min(5, Math.max(0.1, v));
  }
  return { state: { temperature: t }, view: view({ temperature: t }) };
}
`;

/** Gradient descent: MathML update rule, an SVG parabola, one step button and a checkbox. */
export const GRADIENT = `
function view(state) {
  var points = [];
  for (var i = 0; i <= 40; i++) {
    var t = -2 + i * 0.1;
    points.push((200 + t * 100).toFixed(1) + ',' + (180 - t * t * 20).toFixed(1));
  }
  var dotX = (200 + state.x * 100).toFixed(2);
  var dotY = (180 - state.x * state.x * 20).toFixed(2);
  return {
    tag: 'div',
    children: [
      { tag: 'math', children: [
        { tag: 'mrow', children: [
          { tag: 'msub', children: [{ tag: 'mi', text: 'x' }, { tag: 'mrow', children: [{ tag: 'mi', text: 'n' }, { tag: 'mo', text: '+' }, { tag: 'mn', text: '1' }] }] },
          { tag: 'mo', text: '=' },
          { tag: 'msub', children: [{ tag: 'mi', text: 'x' }, { tag: 'mi', text: 'n' }] },
          { tag: 'mo', text: '−' },
          { tag: 'mi', text: 'η' },
          { tag: 'mo', text: '·' },
          { tag: 'mn', text: '2' },
          { tag: 'msub', children: [{ tag: 'mi', text: 'x' }, { tag: 'mi', text: 'n' }] }
        ] }
      ] },
      { tag: 'svg', attrs: { viewBox: '0 0 400 200', width: '400', height: '200', 'aria-label': '이차 함수 위의 현재 위치' }, children: [
        { tag: 'polyline', attrs: { points: points.join(' '), fill: 'none', stroke: '#4f8cff', 'stroke-width': '2' } },
        { tag: 'circle', attrs: { cx: dotX, cy: dotY, r: '6', fill: '#ffd24a' } }
      ] },
      { tag: 'p', text: '단계 ' + state.n + ', x = ' + state.x.toFixed(3) },
      { tag: 'div', style: { display: 'flex', gap: '8px' }, children: [
        { tag: 'button', attrs: { 'aria-label': '한 걸음' }, on: { click: 'step' }, text: '한 걸음' },
        { tag: 'button', attrs: { 'aria-label': '처음부터' }, on: { click: 'reset' }, text: '처음부터' }
      ] },
      { tag: 'label', children: [
        { tag: 'input', attrs: { type: 'checkbox', checked: state.momentum ? 'true' : 'false', 'aria-label': '모멘텀' }, on: { change: 'momentum' } },
        { tag: 'span', text: ' 모멘텀' }
      ] }
    ]
  };
}
function init(input) {
  return { state: { x: 3, n: 0, momentum: false }, view: view({ x: 3, n: 0, momentum: false }) };
}
function update(state, event) {
  var s = { x: state.x, n: state.n, momentum: state.momentum };
  if (event.name === 'step') {
    var rate = s.momentum ? 0.3 : 0.2;
    s.x = s.x - rate * 2 * s.x;
    s.n = s.n + 1;
  } else if (event.name === 'reset') {
    s.x = 3;
    s.n = 0;
  } else if (event.name === 'momentum') {
    s.momentum = event.value === true;
  }
  return { state: s, view: view(s) };
}
`;

/** Reports every host capability the guest can see; the renderer must show "none". */
export const PROBE = `
function init() {
  var names = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'localStorage', 'sessionStorage', 'indexedDB', 'window', 'document', 'navigator', 'location', 'history', 'open', 'top', 'parent', 'frames', 'process', 'require', 'module', '__TAURI__', '__TAURI_INTERNALS__', 'chrome', 'importScripts', 'postMessage', 'Worker', 'SharedWorker', 'FileReader', 'URL', 'Blob', 'crypto', 'std', 'os', 'console'];
  var seen = [];
  for (var i = 0; i < names.length; i++) {
    var found = false;
    try { found = eval('typeof ' + names[i]) !== 'undefined'; } catch (e) { found = false; }
    if (found) seen.push(names[i]);
  }
  return { state: { seen: seen }, view: { tag: 'p', text: seen.length === 0 ? 'none' : 'host:' + seen.join(',') } };
}
function update(state, event) {
  return { state: state, view: { tag: 'p', text: 'none' } };
}
`;

/** Returns a view with an element outside the allowlist. */
export const BAD_TAG = `
function init() { return { state: null, view: { tag: 'script', text: 'alert(1)' } }; }
function update(state, event) { return { state: state, view: { tag: 'p', text: 'x' } }; }
`;

/** Returns a view with an attribute outside the allowlist. */
export const BAD_ATTR = `
function init() { return { state: null, view: { tag: 'div', attrs: { onclick: 'alert(1)' }, text: 'x' } }; }
function update(state, event) { return { state: state, view: { tag: 'p', text: 'x' } }; }
`;

/** Returns a view with a resource URL in a style value. */
export const BAD_STYLE = `
function init() { return { state: null, view: { tag: 'div', style: { background: 'url(https://evil.example/x.png)' }, text: 'x' } }; }
function update(state, event) { return { state: state, view: { tag: 'p', text: 'x' } }; }
`;

/** Returns a view with an iframe and a foreignObject (both rejected). */
export const BAD_EMBED = `
function init() { return { state: null, view: { tag: 'div', children: [{ tag: 'iframe', attrs: { src: 'https://evil.example/' } }] } }; }
function update(state, event) { return { state: state, view: { tag: 'p', text: 'x' } }; }
`;

/** Binds an event on an element that is not a control (rejected). */
export const BAD_EVENT = `
function init() { return { state: null, view: { tag: 'div', on: { click: 'x' }, text: 'x' } }; }
function update(state, event) { return { state: state, view: { tag: 'p', text: 'x' } }; }
`;

export function nested(depth: number): string {
  const inner = `{ tag: 'p', text: '깊음' }`;
  let tree = inner;
  for (let i = 0; i < depth; i++) tree = `{ tag: 'div', children: [${tree}] }`;
  return `function init() { return { state: null, view: ${tree} }; }\nfunction update(state, event) { return { state: state, view: { tag: 'p', text: 'x' } }; }`;
}

export function manyNodes(count: number): string {
  return `function init() { var kids = []; for (var i = 0; i < ${count}; i++) kids.push({ tag: 'span', text: 'x' }); return { state: null, view: { tag: 'div', children: kids } }; }\nfunction update(state, event) { return { state: state, view: { tag: 'p', text: 'x' } }; }`;
}
