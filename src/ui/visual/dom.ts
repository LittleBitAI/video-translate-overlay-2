// Builds DOM from an already-validated SafeNode tree. No HTML parsing happens
// anywhere: every element, attribute and style here came through tree.ts.
// A positional patch reuses elements between updates so a focused control (a
// slider mid-drag, a button waiting for Enter again) keeps focus and selection.

import type { SafeNode } from './tree';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MATH_NS = 'http://www.w3.org/1998/Math/MathML';
const BOOLEAN_ATTRS = new Set(['disabled', 'checked']);

/** The guest event names bound to a rendered control, keyed by the element we made. */
export const bindings = new WeakMap<Element, Record<string, string>>();
const appliedAttrs = new WeakMap<Element, Set<string>>();
const appliedStyle = new WeakMap<Element, Set<string>>();

const styled = (el: Element) => el as Element & { style: CSSStyleDeclaration };

function create(node: SafeNode): Element {
  const el =
    node.ns === 'html'
      ? document.createElement(node.tag)
      : document.createElementNS(node.ns === 'svg' ? SVG_NS : MATH_NS, node.tag);
  applyAttrs(el, node, true);
  applyStyle(el, node, true);
  bindings.set(el, node.on);
  if (node.text) el.append(document.createTextNode(node.text));
  for (const child of node.children) el.append(create(child));
  return el;
}

function applyAttrs(el: Element, node: SafeNode, fresh: boolean) {
  const previous = fresh ? undefined : appliedAttrs.get(el);
  if (previous) for (const name of previous) if (!(name in node.attrs)) el.removeAttribute(name);
  // `type` first: an input's value and checked behavior depend on it.
  if (node.attrs.type !== undefined && el.getAttribute('type') !== node.attrs.type) {
    el.setAttribute('type', node.attrs.type);
  }
  for (const [name, value] of Object.entries(node.attrs)) {
    if (name === 'type') continue;
    if (BOOLEAN_ATTRS.has(name)) {
      if (name === 'checked' && el === document.activeElement) continue;
      const want = value === 'true';
      if (el.hasAttribute(name) !== want) {
        if (want) el.setAttribute(name, '');
        else el.removeAttribute(name);
      }
      continue;
    }
    // Never overwrite what the person is typing or dragging.
    if ((name === 'value' || name === 'checked') && el === document.activeElement) continue;
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
  if (el instanceof HTMLInputElement && el.type === 'text' && el.maxLength !== 1024) el.maxLength = 1024;
  appliedAttrs.set(el, new Set(Object.keys(node.attrs)));
}

function applyStyle(el: Element, node: SafeNode, fresh: boolean) {
  const style = styled(el).style;
  const previous = fresh ? undefined : appliedStyle.get(el);
  if (previous) for (const name of previous) if (!(name in node.style)) style.removeProperty(name);
  for (const [name, value] of Object.entries(node.style)) {
    if (style.getPropertyValue(name) !== value) style.setProperty(name, value);
  }
  appliedStyle.set(el, new Set(Object.keys(node.style)));
}

function canReuse(el: Element, node: SafeNode): boolean {
  if (node.ns === 'html') return el.namespaceURI === 'http://www.w3.org/1999/xhtml' && el.localName === node.tag;
  return el.namespaceURI === (node.ns === 'svg' ? SVG_NS : MATH_NS) && el.localName === node.tag;
}

function patch(el: Element, node: SafeNode) {
  applyAttrs(el, node, false);
  applyStyle(el, node, false);
  bindings.set(el, node.on);

  const first = el.firstChild;
  if (node.text) {
    if (first && first.nodeType === Node.TEXT_NODE) {
      if (first.nodeValue !== node.text) first.nodeValue = node.text;
    } else {
      el.insertBefore(document.createTextNode(node.text), first);
    }
  } else if (first && first.nodeType === Node.TEXT_NODE) {
    el.removeChild(first);
  }

  for (let i = 0; i < node.children.length; i++) {
    const current = el.children[i];
    const child = node.children[i];
    if (current && canReuse(current, child)) {
      patch(current, child);
    } else {
      const fresh = create(child);
      if (current) el.replaceChild(fresh, current);
      else el.append(fresh);
    }
  }
  while (el.children.length > node.children.length) el.removeChild(el.lastElementChild!);
}

/** Owns the painted tree of one visual block. */
export class VisualPainter {
  #root: Element | null = null;

  mount(host: HTMLElement, view: SafeNode) {
    if (this.#root && this.#root.parentElement === host && canReuse(this.#root, view)) {
      patch(this.#root, view);
      return;
    }
    this.#root?.remove();
    this.#root = create(view);
    host.replaceChildren(this.#root);
  }

  clear() {
    this.#root?.remove();
    this.#root = null;
  }
}

const CONTROL_VALUE_LIMIT = 1024;

/**
 * Reads a scalar from a control the renderer itself created. The event object
 * is never consulted, so a forged event (or a forged `detail`) cannot choose a
 * value or a name; a control that carries no binding is ignored by the caller.
 */
export function controlValue(el: Element): string | number | boolean | null | undefined {
  if (el instanceof HTMLInputElement) {
    if (el.type === 'range') {
      const n = Number(el.value);
      return Number.isFinite(n) ? n : undefined;
    }
    if (el.type === 'checkbox') return el.checked;
    if (el.type === 'number') {
      if (el.value === '') return null;
      const n = Number(el.value);
      return Number.isFinite(n) ? n : undefined;
    }
    if (el.type === 'text') return el.value.slice(0, CONTROL_VALUE_LIMIT);
    return undefined;
  }
  if (el instanceof HTMLButtonElement) {
    return el.value ? el.value.slice(0, CONTROL_VALUE_LIMIT) : null;
  }
  return undefined;
}
