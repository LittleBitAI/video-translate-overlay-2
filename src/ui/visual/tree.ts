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
const SVG_TAGS = new Set(['svg', 'defs', 'marker', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan']);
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
const EVENT_NAME = /^[A-Za-z0-9_-]{1,64}$/;

const text = (v: string, max = 200) => v.length > 0 && v.length <= max;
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
  svg: ['viewBox', 'preserveAspectRatio', 'width', 'height', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity'],
  marker: ['id', 'viewBox', 'preserveAspectRatio', 'refX', 'refY', 'markerWidth', 'markerHeight', 'orient', 'markerUnits'],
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
  id: (v) => EVENT_NAME.test(v),
  preserveAspectRatio: (v) => /^(none|x(Min|Mid|Max)Y(Min|Mid|Max)( (meet|slice))?)$/.test(v),
  refX: numeric, refY: numeric, markerWidth: unitNumber, markerHeight: unitNumber,
  orient: (v) => numeric(v) || v === 'auto' || v === 'auto-start-reverse',
  markerUnits: (v) => v === 'strokeWidth' || v === 'userSpaceOnUse',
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

// Style values are checked per property, not by one loose character set: a
// color property takes only a color, a length property only lengths, and no
// property may name a resource-bearing function (image-set, url, image,
// cross-fade, paint, ...) or a quoted image reference. The host provides no
// CSP, so accepting such a value would give generated output network access.
const STYLE_LENGTH = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:px|em|rem|%|vh|vw|vmin|vmax|ch|ex|pt|pc|cm|mm|in)?$/;
const BORDER_STYLES = ['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset'];
const BORDER_WIDTHS = ['thin', 'medium', 'thick'];
const TRACK_FUNCTIONS = ['repeat', 'minmax', 'fit-content'];

const styleLength = (v: string) => v.length <= 32 && STYLE_LENGTH.test(v);
const alpha = (v: string) => numeric(v) && Number(v) >= 0 && Number(v) <= 1;
const oneOf = (values: readonly string[]) => (v: string) => values.includes(v);

/** Splits whitespace-separated CSS tokens while keeping rgb()/hsl() groups whole. */
function styleTokens(value: string): string[] | null {
  if (value.length === 0 || value.length > 200) return null;
  const tokens: string[] = [];
  let index = 0;
  while (index < value.length) {
    if (/\s/.test(value[index])) {
      index++;
      continue;
    }
    const rest = value.slice(index);
    const fn = /^(?:rgb|rgba|hsl|hsla)\([^()]*\)/i.exec(rest);
    const token = fn ? fn[0] : /^[^\s()]+/.exec(rest)?.[0];
    if (!token) return null;
    tokens.push(token);
    index += token.length;
  }
  return tokens;
}

function lengthList(max: number, extra: readonly string[] = []) {
  return (value: string) => {
    const parts = value.split(/\s+/).filter(Boolean);
    return parts.length >= 1 && parts.length <= max && parts.every((part) => styleLength(part) || extra.includes(part));
  };
}

function colorList(value: string, max = 4): boolean {
  const tokens = styleTokens(value);
  return !!tokens && tokens.length >= 1 && tokens.length <= max && tokens.every((token) => color(token));
}

function border(value: string): boolean {
  const tokens = styleTokens(value);
  return !!tokens && tokens.length >= 1 && tokens.length <= 3 &&
    tokens.every((token) => styleLength(token) || color(token) || BORDER_STYLES.includes(token) || BORDER_WIDTHS.includes(token));
}

function borderWidth(value: string): boolean {
  const tokens = styleTokens(value);
  return !!tokens && tokens.length >= 1 && tokens.length <= 4 &&
    tokens.every((token) => styleLength(token) || BORDER_WIDTHS.includes(token));
}

function borderStyle(value: string): boolean {
  const tokens = styleTokens(value);
  return !!tokens && tokens.length >= 1 && tokens.length <= 4 && tokens.every((token) => BORDER_STYLES.includes(token));
}

function borderRadius(value: string): boolean {
  const halves = value.split('/');
  return halves.length <= 2 && halves.length >= 1 && halves.every((half) => lengthList(4)(half.trim()));
}

function fontFamily(value: string): boolean {
  const names = value.split(',').map((name) => name.trim());
  return value.length <= 200 && names.length >= 1 && names.every((name) =>
    /^"[A-Za-z0-9 ._-]+"$/.test(name) || /^'[A-Za-z0-9 ._-]+'$/.test(name) || /^[A-Za-z][A-Za-z0-9 ._-]*$/.test(name));
}

function tracks(value: string): boolean {
  if (value.length === 0 || value.length > 200 || !/^[\[\]A-Za-z0-9_.,%()\-\s]+$/.test(value)) return false;
  for (const match of value.matchAll(/([A-Za-z-]+)\s*\(/g)) {
    if (!TRACK_FUNCTIONS.includes(match[1].toLowerCase())) return false;
  }
  return true;
}

function textDecoration(value: string): boolean {
  const tokens = styleTokens(value);
  if (!tokens || tokens.length < 1 || tokens.length > 3) return false;
  return tokens.every((token) =>
    ['none', 'underline', 'overline', 'line-through', 'solid', 'double', 'dotted', 'dashed', 'wavy'].includes(token) || color(token));
}

const strokeDasharray = (v: string) => v === 'none' || (v.length <= 64 && /^[0-9eE+.,\-\s%]+$/.test(v));

const STYLE_CHECK: Record<string, (v: string) => boolean> = {
  display: oneOf(['block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'none']),
  'flex-direction': oneOf(['row', 'row-reverse', 'column', 'column-reverse']),
  'flex-wrap': oneOf(['nowrap', 'wrap', 'wrap-reverse']),
  'align-items': oneOf(['normal', 'stretch', 'center', 'start', 'end', 'flex-start', 'flex-end', 'baseline', 'self-start', 'self-end']),
  'align-content': oneOf(['normal', 'center', 'start', 'end', 'flex-start', 'flex-end', 'space-between', 'space-around', 'space-evenly', 'stretch', 'baseline']),
  'justify-content': oneOf(['normal', 'center', 'start', 'end', 'flex-start', 'flex-end', 'space-between', 'space-around', 'space-evenly', 'stretch', 'left', 'right']),
  'justify-items': oneOf(['normal', 'stretch', 'center', 'start', 'end', 'left', 'right', 'baseline']),
  'grid-auto-flow': oneOf(['row', 'column', 'dense', 'row dense', 'column dense']),
  'grid-template-columns': tracks,
  'grid-template-rows': tracks,
  gap: lengthList(2),
  'row-gap': lengthList(2),
  'column-gap': lengthList(2),
  width: (v) => styleLength(v) || v === 'auto',
  height: (v) => styleLength(v) || v === 'auto',
  'min-width': (v) => styleLength(v) || v === 'auto',
  'min-height': (v) => styleLength(v) || v === 'auto',
  'max-width': (v) => styleLength(v) || v === 'auto' || v === 'none',
  'max-height': (v) => styleLength(v) || v === 'auto' || v === 'none',
  'box-sizing': oneOf(['content-box', 'border-box']),
  padding: lengthList(4),
  'padding-top': lengthList(1),
  'padding-right': lengthList(1),
  'padding-bottom': lengthList(1),
  'padding-left': lengthList(1),
  margin: lengthList(4, ['auto']),
  'margin-top': lengthList(1, ['auto']),
  'margin-right': lengthList(1, ['auto']),
  'margin-bottom': lengthList(1, ['auto']),
  'margin-left': lengthList(1, ['auto']),
  overflow: oneOf(['visible', 'hidden', 'auto', 'clip', 'scroll']),
  'overflow-x': oneOf(['visible', 'hidden', 'auto', 'clip', 'scroll']),
  'overflow-y': oneOf(['visible', 'hidden', 'auto', 'clip', 'scroll']),
  color,
  'background-color': color,
  'font-size': (v) => styleLength(v) || oneOf(['xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'smaller', 'larger'])(v),
  'font-family': fontFamily,
  'font-style': oneOf(['normal', 'italic', 'oblique']),
  'font-weight': (v) => oneOf(['normal', 'bold', 'bolder', 'lighter'])(v) || /^[1-9]00$/.test(v),
  'line-height': (v) => v === 'normal' || styleLength(v),
  'letter-spacing': (v) => v === 'normal' || styleLength(v),
  'text-align': oneOf(['start', 'end', 'left', 'right', 'center', 'justify']),
  'white-space': oneOf(['normal', 'nowrap', 'pre', 'pre-wrap', 'pre-line', 'break-spaces']),
  'text-decoration': textDecoration,
  'vertical-align': (v) => oneOf(['baseline', 'sub', 'super', 'text-top', 'text-bottom', 'middle', 'top', 'bottom'])(v) || styleLength(v),
  'list-style-type': oneOf(['disc', 'circle', 'square', 'decimal', 'lower-alpha', 'upper-alpha', 'lower-roman', 'upper-roman', 'none']),
  border,
  'border-top': border,
  'border-right': border,
  'border-bottom': border,
  'border-left': border,
  'border-color': colorList,
  'border-style': borderStyle,
  'border-width': borderWidth,
  'border-radius': borderRadius,
  fill: color,
  'fill-opacity': alpha,
  stroke: color,
  'stroke-width': styleLength,
  'stroke-dasharray': strokeDasharray,
  'stroke-linecap': oneOf(['butt', 'round', 'square']),
  'stroke-linejoin': oneOf(['miter', 'round', 'bevel']),
  'stroke-opacity': alpha,
  opacity: alpha,
  'text-anchor': oneOf(['start', 'middle', 'end']),
  'dominant-baseline': oneOf(['auto', 'middle', 'hanging', 'central', 'text-top', 'text-bottom', 'alphabetic']),
};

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

let nextMarker = 0;
type ViewContext = {
  markers: Map<string, string>;
  refs: { attrs: SafeNode['attrs']; name: string; id: string }[];
  count: number;
};

/** Resolve only markers defined by this view, under fresh host ids. */
export function sanitizeView(raw: unknown): SafeNode {
  const ctx: ViewContext = { markers: new Map(), refs: [], count: 0 };
  const root = visit(raw, 'html', 1, false, ctx);
  for (const { attrs, name, id } of ctx.refs) {
    const local = ctx.markers.get(id);
    if (!local) throw new VisualError('shape');
    attrs[name] = `url(#${local})`;
  }
  return root;
}

function visit(raw: unknown, parent: SafeNode['ns'], level: number, inMarker: boolean, ctx: ViewContext): SafeNode {
  if (level > LIMITS.maxDepth) throw new VisualError('shape');
  if (++ctx.count > LIMITS.maxNodes) throw new VisualError('shape');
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
      if (!inMarker && ['path', 'line', 'polyline', 'polygon'].includes(tag) &&
          ['marker-start', 'marker-mid', 'marker-end'].includes(name)) {
        const match = typeof value === 'string' && /^url\(#([A-Za-z0-9_-]{1,64})\)$/.exec(value);
        if (!match) throw new VisualError('shape');
        ctx.refs.push({ attrs, name, id: match[1] });
        continue;
      }
      if (!allowedAttrs.has(name)) throw new VisualError('shape');
      const check = ATTR_CHECK[name];
      if (typeof value !== 'string' || !check || !check(value)) throw new VisualError('shape');
      attrs[name] = value;
    }
  }
  if (tag === 'marker') {
    if (inMarker || !attrs.id || ctx.markers.has(attrs.id)) throw new VisualError('shape');
    const local = `vto-marker-${++nextMarker}`;
    ctx.markers.set(attrs.id, local);
    attrs.id = local;
  }
  if (tag === 'input' && attrs.type === undefined) attrs.type = 'text';
  if (tag === 'button') attrs.type = 'button';

  const style: Record<string, string> = {};
  if (raw.style !== undefined) {
    if (!plain(raw.style)) throw new VisualError('shape');
    for (const [name, value] of Object.entries(raw.style)) {
      const property = name === 'background' ? 'background-color' : name;
      const check = Object.hasOwn(STYLE_CHECK, property) && STYLE_CHECK[property];
      if (!check || typeof value !== 'string' || !check(value)) throw new VisualError('shape');
      style[property] = value;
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
    for (const child of raw.children) children.push(visit(child, ns, level + 1, inMarker || tag === 'marker', ctx));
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
