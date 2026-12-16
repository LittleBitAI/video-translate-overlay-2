import type { DiagramBlock, DiagramStep } from './contract';

export type SceneText = {
  x: number;
  y: number;
  text: string;
  anchor?: 'start' | 'middle' | 'end';
  class?: string;
  fill?: string;
  weight?: number;
  size?: number;
};
export type SceneRect = {
  x: number;
  y: number;
  w: number;
  h: number;
  rx?: number;
  fill: string;
  fillOpacity?: number;
  stroke?: string;
  strokeWidth?: number;
};
export type SceneCircle = { x: number; y: number; r: number; fill: string; stroke?: string; strokeWidth?: number };
export type SceneGroup = { active?: boolean; rects?: SceneRect[]; circles?: SceneCircle[]; texts: SceneText[] };
export type ScenePath = { d: string; fill: string; stroke?: string; width?: number };
export type Scene = { width: number; height: number; groups: SceneGroup[]; paths: ScenePath[]; texts: SceneText[]; step?: DiagramStep };

const ACCENT = '#ffd24a';
const PRIMARY = '#4f8cff';
const NEUTRAL = '#8995a8';
const PANEL = '#1d242e';
const CELL = '#161b22';

type Ctx = CanvasRenderingContext2D;

function wrap(text: string, limit: number, ctx: Ctx): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.trim().split(/\s+/)) {
    if (line && ctx.measureText(line + ' ' + word).width > limit) {
      lines.push(line);
      line = '';
    }
    if (line) line += ' ';
    for (const char of word) {
      if (line && ctx.measureText(line + char).width > limit) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  return [...lines, line];
}

function toneColor(tone: string, active: boolean) {
  return tone === 'accent' ? ACCENT : active || tone === 'primary' ? PRIMARY : NEUTRAL;
}

function overrideValue(step: DiagramStep | undefined, id: string, original: string | number | undefined) {
  return step?.values && Object.hasOwn(step.values, id) ? step.values[id] : original;
}

function boxHeight(lines: string[], values: string[], extra = 0) {
  return 16 + 21 * (lines.length + values.length) + extra;
}

function nodeGroup(
  lines: string[],
  values: string[],
  active: boolean,
  color: string,
  x: number,
  y: number,
  w: number,
  h: number,
  extraRects: SceneRect[] = [],
  extra = 0,
): SceneGroup {
  const texts: SceneText[] = [];
  const center = x + w / 2;
  const fill = color === ACCENT ? ACCENT : undefined;
  lines.forEach((line, j) => texts.push({ x: center, y: y + 23 + j * 21, text: line, fill }));
  values.forEach((value, j) => texts.push({ x: center, y: y + 23 + (lines.length + j) * 21, text: value, class: 'value' }));
  return {
    active,
    rects: [
      { x, y, w, h, rx: 8, fill: active ? color : PANEL, fillOpacity: active ? 0.18 : 1, stroke: color, strokeWidth: active ? 2 : 1.2 },
      ...extraRects,
    ],
    texts,
  };
}

function flowLayout(block: Extract<DiagramBlock, { layout: 'flow' }>, index: number, available: number, ctx: Ctx): Scene {
  const step = block.steps?.[index];
  const byId = new Map(block.nodes.map((n, i) => [n.id, i]));
  const links = block.edges.map((e) => ({ ...e, a: byId.get(e.from)!, b: byId.get(e.to)! }));
  const ranks = block.nodes.map(() => 0);
  for (let i = ranks.length - 1; i >= 0; i--) {
    for (const { a, b } of links) if (a === i) ranks[a] = Math.max(ranks[a], ranks[b] + 1);
  }
  const maxRank = Math.max(...ranks);
  const layers: number[][] = Array.from({ length: maxRank + 1 }, () => []);
  block.nodes.forEach((_, i) => layers[maxRank - ranks[i]].push(i));
  const columns = layers.length;
  const labelWidths = links.filter((e) => e.label).map((e) => ctx.measureText(e.label!).width + 16);
  const gap = Math.max(48, Math.min(160, Math.ceil(Math.max(0, ...labelWidths))));
  const boxW = Math.max(84, Math.min(180, (available - 24 - gap * (columns - 1)) / columns));
  const width = Math.ceil(Math.max(available, 24 + columns * boxW + (columns - 1) * gap));
  const itemData = block.nodes.map((n) => {
    const value = overrideValue(step, n.id, n.value);
    const lines = wrap(n.label, boxW - 20, ctx);
    const values = value === undefined ? [] : wrap(String(value), boxW - 20, ctx);
    const active = step?.active.includes(n.id) ?? false;
    return { lines, values, active, color: toneColor(n.tone, active), h: boxHeight(lines, values) };
  });
  const columnHeights = layers.map((layer) => layer.reduce((sum, i) => sum + itemData[i].h + 12, -12));
  const contentH = Math.max(...columnHeights);
  const positions: { x: number; y: number; w: number; h: number; col: number }[] = [];
  layers.forEach((layer, col) => {
    let y = 12 + (contentH - columnHeights[col]) / 2;
    for (const i of layer) {
      positions[i] = { x: 12 + col * (boxW + gap), y, w: boxW, h: itemData[i].h, col };
      y += itemData[i].h + 12;
    }
  });
  const skips = links.filter((e) => positions[e.b].col - positions[e.a].col > 1);
  const height = Math.ceil(24 + contentH + (skips.length ? skips.length * 18 + 10 : 0));
  const groups = block.nodes.map((_, i) =>
    nodeGroup(itemData[i].lines, itemData[i].values, itemData[i].active, itemData[i].color,
      positions[i].x, positions[i].y, positions[i].w, positions[i].h));
  const outgoing = new Map<number, typeof links>();
  const incoming = new Map<number, typeof links>();
  for (const e of links) {
    if (!outgoing.has(e.a)) outgoing.set(e.a, []);
    if (!incoming.has(e.b)) incoming.set(e.b, []);
    outgoing.get(e.a)!.push(e);
    incoming.get(e.b)!.push(e);
  }
  const paths: ScenePath[] = [];
  const texts: SceneText[] = [];
  for (const e of links) {
    const a = positions[e.a];
    const b = positions[e.b];
    const out = outgoing.get(e.a)!;
    const into = incoming.get(e.b)!;
    const sy = a.y + a.h * ((out.indexOf(e) + 1) / (out.length + 1));
    const ty = b.y + b.h * ((into.indexOf(e) + 1) / (into.length + 1));
    const sx = a.x + a.w;
    const tx = b.x;
    const color = itemData[e.b].color;
    if (b.col - a.col > 1) {
      const lane = skips.indexOf(e);
      const laneY = 24 + contentH + 10 + lane * 18;
      paths.push({ d: `M${sx} ${sy} V${laneY} H${tx - 10} V${ty}`, fill: 'none', stroke: color, width: 1.7 });
      paths.push({ d: `M${tx} ${ty}l-8 -4v8Z`, fill: color });
      if (e.label) texts.push({ x: (sx + tx) / 2, y: laneY - 4, text: e.label, class: 'edge' });
    } else {
      const mid = (sx + tx) / 2;
      paths.push({ d: `M${sx} ${sy} C${sx + gap * 0.45} ${sy} ${tx - gap * 0.45} ${ty} ${tx - 8} ${ty}`, fill: 'none', stroke: color, width: 1.7 });
      paths.push({ d: `M${tx} ${ty}l-8 -4v8Z`, fill: color });
      if (e.label) {
        const lines = wrap(e.label, Math.max(40, gap - 10), ctx);
        const startY = (sy + ty) / 2 - ((lines.length - 1) * 18) / 2 + 4;
        lines.forEach((line, j) => texts.push({ x: mid, y: startY + j * 18, text: line, class: 'edge' }));
      }
    }
  }
  return { width, height, groups, paths, texts, step };
}

function sequenceLayout(block: Extract<DiagramBlock, { layout: 'sequence' }>, index: number, available: number, ctx: Ctx): Scene {
  const step = block.steps?.[index];
  const n = block.nodes.length;
  const gap = 40;
  const boxW = Math.max(92, Math.min(170, (available - 24 - gap * (n - 1)) / n));
  const width = Math.ceil(Math.max(available, 24 + n * boxW + (n - 1) * gap));
  const itemData = block.nodes.map((node, i) => {
    const value = overrideValue(step, node.id, node.value);
    const lines = wrap(`${i + 1}. ${node.label}`, boxW - 20, ctx);
    const values = value === undefined ? [] : wrap(String(value), boxW - 20, ctx);
    const active = step?.active.includes(node.id) ?? false;
    return { lines, values, active, color: toneColor(node.tone, active), h: boxHeight(lines, values) };
  });
  const contentH = Math.max(...itemData.map((d) => d.h));
  const height = Math.ceil(24 + contentH);
  const positions = itemData.map((d, i) => ({ x: 12 + i * (boxW + gap), y: 12 + (contentH - d.h) / 2, w: boxW, h: d.h }));
  const groups = block.nodes.map((_, i) =>
    nodeGroup(itemData[i].lines, itemData[i].values, itemData[i].active, itemData[i].color,
      positions[i].x, positions[i].y, positions[i].w, positions[i].h));
  const paths: ScenePath[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const a = positions[i];
    const b = positions[i + 1];
    const sx = a.x + a.w;
    const sy = a.y + a.h / 2;
    const ty = b.y + b.h / 2;
    const color = itemData[i + 1].color;
    paths.push({ d: `M${sx} ${sy} C${sx + gap * 0.4} ${sy} ${b.x - gap * 0.4} ${ty} ${b.x - 8} ${ty}`, fill: 'none', stroke: color, width: 1.7 });
    paths.push({ d: `M${b.x} ${ty}l-8 -4v8Z`, fill: color });
  }
  return { width, height, groups, paths, texts: [], step };
}

function barsLayout(block: Extract<DiagramBlock, { layout: 'bars' }>, index: number, available: number, ctx: Ctx): Scene {
  const step = block.steps?.[index];
  const width = Math.ceil(Math.max(available, 200));
  const inner = width - 24;
  const scale = Math.max(
    1,
    ...block.nodes.map((n) => Number(overrideValue(step, n.id, n.value))),
    ...(block.steps ?? []).flatMap((s) => Object.values(s.values ?? {}).map(Number)).filter(Number.isFinite),
  ) || 1;
  const groups: SceneGroup[] = [];
  let y = 12;
  for (const node of block.nodes) {
    const value = overrideValue(step, node.id, node.value);
    const lines = wrap(node.label, inner - 20, ctx);
    const values = wrap(String(value), inner - 20, ctx);
    const active = step?.active.includes(node.id) ?? false;
    const color = toneColor(node.tone, active);
    const h = boxHeight(lines, values, 14);
    const fraction = Math.max(0, Math.min(1, Number(value) / scale));
    const barX = 22;
    const barW = Math.max(0, inner - 20);
    groups.push(nodeGroup(lines, values, active, color, 12, y, inner, h, [
      { x: barX, y: y + h - 16, w: barW, h: 7, rx: 3.5, fill: '#10141a' },
      { x: barX, y: y + h - 16, w: barW * fraction, h: 7, rx: 3.5, fill: color },
    ]));
    y += h + 12;
  }
  return { width, height: Math.ceil(y - 12 + 12), groups, paths: [], texts: [], step };
}

function compareLayout(block: Extract<DiagramBlock, { layout: 'compare' }>, index: number, available: number, ctx: Ctx): Scene {
  const step = block.steps?.[index];
  const alternatives = block.nodes;
  const labelW = Math.max(64, Math.min(120, available * 0.28));
  const altW = Math.max(72, Math.min(170, (available - 24 - labelW) / alternatives.length));
  const width = Math.ceil(Math.max(available, 24 + labelW + altW * alternatives.length));
  const active = (id: string) => step?.active.includes(id) ?? false;
  const headers = alternatives.map((node) => {
    const value = overrideValue(step, node.id, node.value);
    const lines = wrap(node.label, altW - 14, ctx);
    const values = value === undefined ? [] : wrap(String(value), altW - 14, ctx);
    return { node, lines, values };
  });
  const headerH = 14 + 18 * Math.max(1, ...headers.map((h) => h.lines.length + h.values.length));
  const rows = block.attributes.map((attr) => {
    const label = wrap(attr.label, labelW - 16, ctx);
    const cells = alternatives.map((node) => wrap(attr.values[node.id] ?? '', altW - 14, ctx));
    return { label, cells, h: 12 + 18 * Math.max(label.length, ...cells.map((c) => c.length), 1) };
  });
  const height = Math.ceil(12 + headerH + rows.reduce((sum, r) => sum + r.h, 0) + 12);
  const groups: SceneGroup[] = [];
  const paths: ScenePath[] = [];
  const texts: SceneText[] = [];
  alternatives.forEach((node, col) => {
    const x = 12 + labelW + col * altW;
    const on = active(node.id);
    const color = toneColor(node.tone, on);
    const cell: SceneGroup = {
      active: on,
      rects: [{ x: x + 1, y: 12, w: altW - 2, h: headerH - 2, rx: 8, fill: on ? color : PANEL, fillOpacity: on ? 0.22 : 1, stroke: color, strokeWidth: on ? 2 : 1.2 }],
      texts: [],
    };
    let ty = 12 + 22;
    for (const line of headers[col].lines) {
      cell.texts.push({ x: x + altW / 2, y: ty, text: line, weight: 700 });
      ty += 18;
    }
    for (const value of headers[col].values) {
      cell.texts.push({ x: x + altW / 2, y: ty, text: value, class: 'value' });
      ty += 18;
    }
    groups.push(cell);
  });
  let y = 12 + headerH;
  for (const row of rows) {
    const labelGroup: SceneGroup = {
      texts: row.label.map((line, j) => ({ x: 20, y: y + 20 + j * 18, text: line, anchor: 'start' as const, class: 'cell' })),
    };
    groups.push(labelGroup);
    alternatives.forEach((node, col) => {
      const x = 12 + labelW + col * altW;
      const on = active(node.id);
      const cell: SceneGroup = {
        active: on,
        rects: [{ x: x + 1, y: y + 1, w: altW - 2, h: row.h - 2, rx: 6, fill: CELL, stroke: on ? toneColor(node.tone, on) : '#2f3945', strokeWidth: 1 }],
        texts: row.cells[col].map((line, j) => ({ x: x + altW / 2, y: y + 20 + j * 18, text: line, class: 'cell' })),
      };
      groups.push(cell);
    });
    y += row.h;
    paths.push({ d: `M12 ${y} H${width - 12}`, fill: 'none', stroke: '#25303d', width: 1 });
  }
  return { width, height, groups, paths, texts, step };
}

function matrixLayout(block: Extract<DiagramBlock, { layout: 'matrix' }>, index: number, available: number, ctx: Ctx): Scene {
  const step = block.steps?.[index];
  const rows = block.nodes;
  const columns = block.columns;
  const labelW = Math.max(56, Math.min(120, available * 0.26));
  const cellW = Math.max(52, Math.min(120, (available - 24 - labelW) / columns.length));
  const width = Math.ceil(Math.max(24 + labelW + cellW * columns.length, available));
  const headerLines = columns.map((c) => wrap(c.label, cellW - 12, ctx));
  const headerH = 12 + 18 * Math.max(1, ...headerLines.map((l) => l.length));
  const overrides = step?.values ?? {};
  const rowData = rows.map((row) => {
    const label = wrap(row.label, labelW - 14, ctx);
    const cells = columns.map((column) => {
      const cell = block.cells.find((c) => c.row === row.id && c.column === column.id)!;
      const key = `${row.id}:${column.id}`;
      const value = Object.hasOwn(overrides, key) ? overrides[key] : cell.value;
      return { lines: wrap(String(value), cellW - 12, ctx), tone: cell.tone };
    });
    return { row, label, cells, active: step?.active.includes(row.id) ?? false, h: 12 + 18 * Math.max(label.length, ...cells.map((c) => c.lines.length), 1) };
  });
  const height = Math.ceil(12 + headerH + rowData.reduce((sum, r) => sum + r.h, 0) + 12);
  const groups: SceneGroup[] = [];
  const paths: ScenePath[] = [];
  columns.forEach((_, ci) => {
    const x = 12 + labelW + ci * cellW;
    groups.push({
      rects: [{ x: x + 1, y: 12, w: cellW - 2, h: headerH - 2, rx: 6, fill: PANEL, stroke: '#39414c', strokeWidth: 1 }],
      texts: headerLines[ci].map((line, j) => ({ x: x + cellW / 2, y: 12 + 20 + j * 18, text: line, weight: 700, class: 'cell' })),
    });
  });
  let y = 12 + headerH;
  for (const data of rowData) {
    const color = toneColor(data.row.tone, data.active);
    groups.push({
      active: data.active,
      rects: [{ x: 12, y: y + 1, w: labelW - 2, h: data.h - 2, rx: 6, fill: data.active ? color : PANEL, fillOpacity: data.active ? 0.2 : 1, stroke: color, strokeWidth: data.active ? 2 : 1.2 }],
      texts: data.label.map((line, j) => ({ x: 20, y: y + 20 + j * 18, text: line, anchor: 'start' as const, class: 'cell' })),
    });
    data.cells.forEach((cell, ci) => {
      const x = 12 + labelW + ci * cellW;
      const stroke = cell.tone === 'neutral' ? '#2f3945' : cell.tone === 'accent' ? ACCENT : PRIMARY;
      groups.push({
        active: data.active,
        rects: [{
          x: x + 1, y: y + 1, w: cellW - 2, h: data.h - 2, rx: 6,
          fill: cell.tone === 'neutral' ? CELL : stroke, fillOpacity: cell.tone === 'neutral' ? 1 : 0.16,
          stroke, strokeWidth: 1,
        }],
        texts: cell.lines.map((line, j) => ({ x: x + cellW / 2, y: y + 20 + j * 18, text: line, class: 'cell' })),
      });
    });
    y += data.h;
    paths.push({ d: `M12 ${y} H${width - 12}`, fill: 'none', stroke: '#25303d', width: 1 });
  }
  return { width, height, groups, paths, texts: [], step };
}

function formatTick(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Math.abs(rounded) >= 1000 ? rounded.toLocaleString('en-US', { maximumFractionDigits: 0 }) : String(rounded);
}

function plotLayout(block: Extract<DiagramBlock, { layout: 'plot' }>, index: number, available: number, ctx: Ctx): Scene {
  const step = block.steps?.[index];
  const width = Math.ceil(Math.max(available, 260));
  const left = 46;
  const right = 16;
  const top = 34;
  const plotW = width - left - right;
  const plotH = 146;
  const points = block.nodes.map((node) => {
    const value = Number(overrideValue(step, node.id, node.value));
    return { ...node, y: value, active: step?.active.includes(node.id) ?? false };
  });
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  let x0 = block.axes.x.min ?? Math.min(...xs);
  let x1 = block.axes.x.max ?? Math.max(...xs);
  let y0 = block.axes.y.min ?? Math.min(...ys);
  let y1 = block.axes.y.max ?? Math.max(...ys);
  const pad = (a: number, b: number): [number, number] => {
    if (a !== b) return [a, b];
    const delta = a === 0 ? 1 : Math.abs(a) * 0.1;
    return [a - delta, a + delta];
  };
  [x0, x1] = pad(x0, x1);
  [y0, y1] = pad(y0, y1);
  if (x1 <= x0) x1 = x0 + 1;
  if (y1 <= y0) y1 = y0 + 1;
  const px = (x: number) => left + ((x - x0) / (x1 - x0)) * plotW;
  const py = (y: number) => top + plotH - ((y - y0) / (y1 - y0)) * plotH;
  const paths: ScenePath[] = [];
  for (let i = 0; i <= 4; i++) {
    const y = top + (plotH * i) / 4;
    paths.push({ d: `M${left} ${y} H${left + plotW}`, fill: 'none', stroke: '#25303d', width: 1 });
  }
  paths.push({ d: `M${left} ${top} V${top + plotH} H${left + plotW}`, fill: 'none', stroke: '#4a5666', width: 1.2 });
  const sorted = [...points].sort((a, b) => a.x - b.x);
  if (sorted.length > 1) {
    paths.push({
      d: sorted.map((p, i) => `${i ? 'L' : 'M'}${px(p.x).toFixed(2)} ${py(p.y).toFixed(2)}`).join(' '),
      fill: 'none', stroke: PRIMARY, width: 2,
    });
  }
  const texts: SceneText[] = [];
  for (let i = 0; i <= 4; i++) {
    const yv = y1 - ((y1 - y0) * i) / 4;
    texts.push({ x: left - 6, y: top + (plotH * i) / 4 + 4, text: formatTick(yv), anchor: 'end', class: 'axis' });
    const xv = x0 + ((x1 - x0) * i) / 4;
    texts.push({ x: left + (plotW * i) / 4, y: top + plotH + 22, text: formatTick(xv), anchor: 'middle', class: 'axis' });
  }
  texts.push({ x: left + plotW / 2, y: top + plotH + 46, text: block.axes.x.label, anchor: 'middle', class: 'axis-label' });
  texts.push({ x: 12, y: 18, text: block.axes.y.label, anchor: 'start', class: 'axis-label' });
  const groups: SceneGroup[] = points.map((point) => {
    const x = px(point.x);
    const y = py(point.y);
    const color = toneColor(point.tone, point.active);
    return {
      active: point.active,
      circles: [{ x, y, r: point.active ? 5 : 4, fill: color, stroke: CELL, strokeWidth: 2 }],
      texts: [],
    };
  });
  // Every point's label is listed below the axes in a wrapped legend row, so
  // long Korean labels never collide with each other or with the tick labels.
  let legendY = top + plotH + 58;
  const legendWidth = Math.max(80, width - left - 28);
  for (const point of points) {
    const color = toneColor(point.tone, point.active);
    const lines = wrap(point.label, legendWidth, ctx);
    groups.push({
      active: point.active,
      circles: [{ x: left + 4, y: legendY + 12, r: 3, fill: color }],
      texts: lines.map((line, j) => ({ x: left + 16, y: legendY + 16 + j * 18, text: line, anchor: 'start' as const, class: 'point' })),
    });
    legendY += lines.length * 18 + 6;
  }
  return { width, height: Math.ceil(legendY + 4), groups, paths, texts, step };
}

export function layout(block: DiagramBlock, index: number, available: number, font: string): Scene {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = '700 13px ' + font;
  switch (block.layout) {
    case 'flow':
      return flowLayout(block, index, available, ctx);
    case 'sequence':
      return sequenceLayout(block, index, available, ctx);
    case 'bars':
      return barsLayout(block, index, available, ctx);
    case 'compare':
      return compareLayout(block, index, available, ctx);
    case 'matrix':
      return matrixLayout(block, index, available, ctx);
    case 'plot':
      return plotLayout(block, index, available, ctx);
  }
}
