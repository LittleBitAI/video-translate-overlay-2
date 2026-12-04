// The final renderer boundary. A view tree produced by generated code is
// untrusted JSON; only what this module returns is ever handed to the DOM. The
// allowlists are explicit: an unknown element, attribute, style property or
// bound event rejects the whole view, and the caller shows the block's fallback.

import { LIMITS, VisualError } from './contract';

export type SafeNode = {
  tag: string;
  ns: 'html' | 'svg' | 'math';
  attrs: Record<string, string>;
  style: Record<string, string>;
  children: SafeNode[];
  text: string;
  on: Record<string, string>;
};

const HTML_TAGS = new Set([
  'div', 'span', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li',
  'strong', 'em', 'b', 'i', 'code', 'pre', 'blockquote', 'hr', 'br', 'table',
  'thead', 'tbody', 'tr', 'th', 'td', 'figure', 'figcaption', 'small', 'sup',
  'sub', 'dl', 'dt', 'dd', 'section', 'button', 'input', 'label',
]);
const SVG_TAGS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan']);
const MATH_TAGS = new Set([
  'math', 'mrow', 'mi', 'mn', 'mo', 'msup', 'msub', 'msubsup', 'mfrac', 'msqrt',
  'mroot', 'mtable', 'mtr', 'mtd', 'mtext', 'mspace', 'mover', 'munder', 'munderover', 'ms',
]);
const NODE_KEYS = new Set(['tag', 'attrs', 'style', 'children', 'text', 'on']);
const GLOBAL_ATTRS = new Set(['aria-label', 'aria-hidden']);
const BOOLEAN_ATTRS = new Set(['disabled', 'checked']);

const NUM = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const COLOR = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,32}|(?:rgb|rgba|hsl|hsla)\([0-9.,%/ +\-]+\))$/;
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9eE+.,\-\s]*$/;
const POINT_DATA = /^[0-9eE+.,\-\s]*$/;
const TRANSFORM = /^[a-zA-Z0-9(),.\-\s+]*$/;
const SAFE_STYLE_VALUE = /^[#%(),.\-+ */a-zA-Z0-9"']+$/;
const EVENT_NAME = /^[A-Za-z0-9_-]{1,64}$/;

const text = (v: string, max = 200) => v.length > 0 && v.length <= max;
const anyText = (v: string, max = 200) => v.length <= max;
const numeric = (v: string) => v.length <= 32 && NUM.test(v);
const color = (v: string) => v.length <= 64 && COLOR.test(v);
const length = (v: string) => v.length <= 32 && /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:px|em|rem|%)?$/.test(v);
const unitNumber = (v: string) => v.length <= 16 && /^\d+(?:\.\d+)?(?:px|em|rem|%)?$/.test(v);
const integer1to64 = (v: string) => /^[1-9]\d?$/.test(v) && Number(v) <= 64;

/** Attribute allowlists per element; every listed name has a value check below. */
const ATTRS: Record<string, readonly string[]> = {
  button: ['disabled', 'value'],
  input: ['type', 'min', 'max', 'step', 'value', 'checked', 'disabled'],
  th: ['colspan', 'rowspan'],
  td: ['colspan', 'rowspan'],
  svg: ['viewBox', 'width', 'height', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity'],
  g: ['transform', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'opacity'],
  path: ['d', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity'],
  circle: ['cx', 'cy', 'r', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity'],
  ellipse: ['cx', 'cy', 'rx', 'ry', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity'],
  line: ['x1', 'y1', 'x2', 'y2', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity'],
  polyline: ['points', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity'],
  polygon: ['points', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity'],
  text: ['x', 'y', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'opacity', 'transform'],
  tspan: ['x', 'y', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'opacity', 'transform'],
};

const ATTR_CHECK: Record<string, (v: string) => boolean> = {
  'aria-label': (v) => text(v, 200),
  'aria-hidden': (v) => v === 'true' || v === 'false',
  disabled: (v) => v === 'true' || v === 'false',
  checked: (v) => v === 'true' || v === 'false',
  type: (v) => v === 'range' || v === 'checkbox' || v === 'text' || v === 'number',
  min: numeric,
  max: numeric,
  step: numeric,
  value: (v) => v.length <= 1024,
  viewBox: (v) => v.length <= 128 && /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:[ ,]+-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?){3}$/.test(v),
  d: (v) => v.length <= 8192 && PATH_DATA.test(v),
  points: (v) => v.length <= 4096 && POINT_DATA.test(v),
  transform: (v) => v.length <= 256 && TRANSFORM.test(v),
  x: numeric, y: numeric, x1: numeric, y1: numeric, x2: numeric, y2: numeric,
  cx: numeric, cy: numeric, r: numeric, rx: numeric, ry: numeric,
  width: numeric, height: numeric,
  fill: color, stroke: color,
  'fill-opacity': (v) => numeric(v) && Number(v) >= 0 && Number(v) <= 1,
  'stroke-opacity': (v) => numeric(v) && Number(v) >= 0 && Number(v) <= 1,
  'stroke-width': length,
  'stroke-dasharray': (v) => v.length <= 64 && POINT_DATA.test(v),
  'stroke-linecap': (v) => ['butt', 'round', 'square'].includes(v),
  'stroke-linejoin': (v) => ['miter', 'round', 'bevel'].includes(v),
  opacity: (v) => numeric(v) && Number(v) >= 0 && Number(v) <= 1,
  'font-size': unitNumber,
  'font-weight': (v) => v === 'normal' || v === 'bold' || /^[1-9]00$/.test(v),
  'text-anchor': (v) => ['start', 'middle', 'end'].includes(v),
  'dominant-baseline': (v) => ['auto', 'middle', 'hanging', 'central', 'text-top', 'text-bottom', 'alphabetic'].includes(v),
  colspan: integer1to64,
  rowspan: integer1to64,
};

const GENERIC_STYLE_PROPS = [
  'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'align-content',
  'justify-items', 'gap', 'row-gap', 'column-gap', 'grid-template-columns',
  'grid-template-rows', 'grid-auto-flow', 'width', 'height', 'min-width',
  'min-height', 'max-width', 'max-height', 'box-sizing', 'padding',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'margin',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'color',
  'background', 'background-color', 'font-size', 'font-style', 'line-height',
  'letter-spacing', 'text-align', 'white-space', 'text-decoration',
  'vertical-align', 'list-style-type', 'border', 'border-color', 'border-style',
  'border-width', 'border-radius', 'border-top', 'border-right', 'border-bottom',
  'border-left', 'fill', 'fill-opacity', 'stroke', 'stroke-width',
  'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity',
  'text-anchor', 'dominant-baseline', 'font-family',
];

const FORBIDDEN_STYLE = /url|var\(|env\(|attr\(|expression|javascript|behavior|@|\\|<|>/i;

function genericStyle(value: string): boolean {
  return value.length > 0 && value.length <= 200 && SAFE_STYLE_VALUE.test(value) && !FORBIDDEN_STYLE.test(value);
}

const STYLE_CHECK: Record<string, (v: string) => boolean> = Object.fromEntries(
  GENERIC_STYLE_PROPS.map((name) => [name, genericStyle]),
);
STYLE_CHECK.display = (v) => ['block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'none'].includes(v);
for (const name of ['overflow', 'overflow-x', 'overflow-y']) {
  STYLE_CHECK[name] = (v) => ['visible', 'hidden', 'auto', 'clip'].includes(v);
}
STYLE_CHECK.opacity = (v) => numeric(v) && Number(v) >= 0 && Number(v) <= 1;
STYLE_CHECK['font-weight'] = (v) => v === 'normal' || v === 'bold' || /^[1-9]00$/.test(v);

function namespaceOf(parent: SafeNode['ns'], tag: string): SafeNode['ns'] | null {
  if (parent === 'svg') return SVG_TAGS.has(tag) ? 'svg' : null;
  if (parent === 'math') return MATH_TAGS.has(tag) ? 'math' : null;
  if (tag === 'svg') return 'svg';
  if (tag === 'math') return 'math';
  return HTML_TAGS.has(tag) ? 'html' : null;
}

const plain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** Validates and copies one view tree; throws VisualError on anything outside the allowlists. */
export function sanitizeView(raw: unknown, parent: SafeNode['ns'] = 'html', level = 1, seen = { nodes: 0 }): SafeNode {
  if (level > LIMITS.maxDepth) throw new VisualError('shape');
  if (++seen.nodes > LIMITS.maxNodes) throw new VisualError('shape');
  if (!plain(raw)) throw new VisualError('shape');
  for (const key of Object.keys(raw)) if (!NODE_KEYS.has(key)) throw new VisualError('shape');

  const tag = raw.tag;
  if (typeof tag !== 'string') throw new VisualError('shape');
  const ns = namespaceOf(parent, tag);
  if (!ns) throw new VisualError('shape');

  const allowedAttrs = new Set([...GLOBAL_ATTRS, ...(ATTRS[tag] ?? [])]);
  const attrs: Record<string, string> = {};
  if (raw.attrs !== undefined) {
    if (!plain(raw.attrs)) throw new VisualError('shape');
    for (const [name, value] of Object.entries(raw.attrs)) {
      if (!allowedAttrs.has(name)) throw new VisualError('shape');
      const check = ATTR_CHECK[name];
      if (typeof value !== 'string' || !check || !check(value)) throw new VisualError('shape');
      attrs[name] = value;
    }
  }
  if (tag === 'input' && attrs.type === undefined) attrs.type = 'text';
  if (tag === 'button') attrs.type = 'button';

  const style: Record<string, string> = {};
  if (raw.style !== undefined) {
    if (!plain(raw.style)) throw new VisualError('shape');
    for (const [name, value] of Object.entries(raw.style)) {
      const check = STYLE_CHECK[name];
      if (!check || typeof value !== 'string' || !check(value)) throw new VisualError('shape');
      style[name] = value;
    }
  }

  const on: Record<string, string> = {};
  if (raw.on !== undefined) {
    if (!plain(raw.on)) throw new VisualError('shape');
    for (const [event, name] of Object.entries(raw.on)) {
      const controlEvent =
        (tag === 'button' && event === 'click') ||
        (tag === 'input' && (event === 'input' || event === 'change'));
      if (!controlEvent || typeof name !== 'string' || !EVENT_NAME.test(name)) throw new VisualError('shape');
      on[event] = name;
    }
  }

  let ownText = '';
  if (raw.text !== undefined) {
    if (typeof raw.text !== 'string' || raw.text.length > LIMITS.maxTextChars) throw new VisualError('shape');
    ownText = raw.text;
  }

  const children: SafeNode[] = [];
  if (raw.children !== undefined) {
    if (!Array.isArray(raw.children)) throw new VisualError('shape');
    for (const child of raw.children) children.push(sanitizeView(child, ns, level + 1, seen));
  }

  return { tag, ns, attrs, style, children, text: ownText, on };
}

function labelled(node: SafeNode): boolean {
  return node.text.trim().length > 0 || node.children.some(labelled);
}

/** The host owns accessible names: an unlabelled control gets one from the caption. */
export function labelControls(node: SafeNode, caption: string): SafeNode {
  if (node.tag === 'input' && node.attrs['aria-label'] === undefined) {
    node.attrs['aria-label'] = `${caption} 조절`;
  } else if (node.tag === 'button' && node.attrs['aria-label'] === undefined && !labelled(node)) {
    node.attrs['aria-label'] = caption;
  }
  for (const child of node.children) labelControls(child, caption);
  return node;
}
