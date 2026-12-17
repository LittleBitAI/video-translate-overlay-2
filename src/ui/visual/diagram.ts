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

// Flow and sequence diagrams stay left to right while every layer keeps at
// least MIN_BOX of the available width; otherwise they switch to a
// top-to-bottom layered layout that never exceeds the available width.
const MARGIN = 12;
const MIN_BOX = 120;
const MIN_GAP = 24;
const MAX_FLOW_BOX = 180;
const MAX_SEQUENCE_BOX = 170;
const MAX_ROW_BOX = 280;
const ROW_GAP = 16;

type Ctx = CanvasRenderingContext2D;

// Korean and CJK text may break between characters. An ASCII/English run stays
// one token and moves to the next line whole unless it alone exceeds the width.
const BREAKABLE = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af\u3040-\u30ff\u4e00-\u9fff]/;

function tokensOf(word: string): string[] {
  const tokens: string[] = [];
  let run = '';
  for (const char of word) {
    if (BREAKABLE.test(char)) {
      if (run) {
        tokens.push(run);
        run = '';
      }
      tokens.push(char);
    } else {
      run += char;
    }
  }
  if (run) tokens.push(run);
  return tokens;
}

function wrap(text: string, limit: number, ctx: Ctx): string[] {
  const lines: string[] = [];
  let line = '';
  const fits = (value: string) => ctx.measureText(value).width <= limit;
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    const withSpace = line ? `${line} ${word}` : word;
    if (fits(withSpace)) {
      line = withSpace;
      continue;
    }
    if (line) {
      lines.push(line);
      line = '';
    }
    if (fits(word)) {
      line = word;
      continue;
    }
    for (const token of tokensOf(word)) {
      if (fits(line + token)) {
        line += token;
        continue;
      }
      if (line) {
        lines.push(line);
        line = '';
      }
      if (fits(token)) {
        line = token;
        continue;
      }
      for (const char of token) {
        if (line && !fits(line + char)) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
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

type FlowBlock = Extract<DiagramBlock, { layout: 'flow' }>;
type FlowLink = FlowBlock['edges'][number] & { a: number; b: number };

function flowLayers(block: FlowBlock) {
  const byId = new Map(block.nodes.map((node, i) => [node.id, i]));
  const links: FlowLink[] = block.edges.map((edge) => ({ ...edge, a: byId.get(edge.from)!, b: byId.get(edge.to)! }));
  const ranks = block.nodes.map(() => 0);
  for (let i = ranks.length - 1; i >= 0; i--) {
    for (const { a, b } of links) if (a === i) ranks[a] = Math.max(ranks[a], ranks[b] + 1);
  }
  const maxRank = Math.max(...ranks);
  const layers: number[][] = Array.from({ length: maxRank + 1 }, () => []);
  const col: number[] = [];
  block.nodes.forEach((_, i) => {
    col[i] = maxRank - ranks[i];
    layers[col[i]].push(i);
  });
  return { links, layers, col };
}

function flowFitsRow(columns: number, available: number): boolean {
  return columns * MIN_BOX + (columns - 1) * MIN_GAP + 2 * MARGIN <= available;
}

function flowHorizontal(
  block: FlowBlock,
  index: number,
  available: number,
  ctx: Ctx,
  links: FlowLink[],
  layers: number[][],
): Scene {
  const step = block.steps?.[index];
  const columns = layers.length;
  const inner = Math.max(0, available - 2 * MARGIN);
  const labelWidths = links.filter((e) => e.label).map((e) => ctx.measureText(e.label!).width + 16);
  const preferredGap = Math.max(48, Math.min(160, Math.ceil(Math.max(0, ...labelWidths))));
  const gapBudget = columns > 1 ? (inner - columns * MIN_BOX) / (columns - 1) : 0;
  let gap = columns > 1 ? Math.min(preferredGap, gapBudget) : 0;
  let boxW = columns > 0 ? (inner - (columns - 1) * gap) / columns : 0;
  if (boxW > MAX_FLOW_BOX) {
    boxW = MAX_FLOW_BOX;
    gap = columns > 1 ? Math.min(160, (inner - columns * boxW) / (columns - 1)) : 0;
  }
  const contentW = 2 * MARGIN + columns * boxW + (columns - 1) * gap;
  const offsetX = Math.max(0, (available - contentW) / 2);
  const itemData = block.nodes.map((node) => {
    const value = overrideValue(step, node.id, node.value);
    const lines = wrap(node.label, Math.max(1, boxW - 20), ctx);
    const values = value === undefined ? [] : wrap(String(value), Math.max(1, boxW - 20), ctx);
    const active = step?.active.includes(node.id) ?? false;
    return { lines, values, active, color: toneColor(node.tone, active), h: boxHeight(lines, values) };
  });
  const columnHeights = layers.map((layer) => layer.reduce((sum, i) => sum + itemData[i].h + 12, -12));
  const contentH = Math.max(...columnHeights);
  const positions: { x: number; y: number; w: number; h: number; col: number }[] = [];
  layers.forEach((layer, c) => {
    let y = (contentH - columnHeights[c]) / 2;
    for (const i of layer) {
      positions[i] = { x: offsetX + MARGIN + c * (boxW + gap), y, w: boxW, h: itemData[i].h, col: c };
      y += itemData[i].h + 12;
    }
  });
  const skips = links.filter((e) => positions[e.b].col - positions[e.a].col > 1);
  const outgoing = new Map<number, FlowLink[]>();
  const incoming = new Map<number, FlowLink[]>();
  for (const e of links) {
    if (!outgoing.has(e.a)) outgoing.set(e.a, []);
    if (!incoming.has(e.b)) incoming.set(e.b, []);
    outgoing.get(e.a)!.push(e);
    incoming.get(e.b)!.push(e);
  }
  const geo = new Map<FlowLink, { sx: number; sy: number; tx: number; ty: number }>();
  for (const e of links) {
    const a = positions[e.a];
    const b = positions[e.b];
    const out = outgoing.get(e.a)!;
    const into = incoming.get(e.b)!;
    geo.set(e, {
      sx: a.x + a.w,
      sy: a.y + a.h * ((out.indexOf(e) + 1) / (out.length + 1)),
      tx: b.x,
      ty: b.y + b.h * ((into.indexOf(e) + 1) / (into.length + 1)),
    });
  }
  const labels: { x: number; y: number; text: string }[] = [];
  let minTop = 0;
  let maxBottom = contentH;
  const gapLabels = new Map<number, { lines: string[]; mid: number; x: number }[]>();
  for (const e of links) {
    if (!e.label || skips.includes(e)) continue;
    const g = geo.get(e)!;
    // A label may use the box padding beside the gap as well as the gap itself,
    // so words stay whole; the padding keeps it off the box text.
    const lines = wrap(e.label, Math.max(16, gap + 16), ctx);
    const c = positions[e.a].col;
    if (!gapLabels.has(c)) gapLabels.set(c, []);
    gapLabels.get(c)!.push({ lines, mid: (g.sy + g.ty) / 2, x: (g.sx + g.tx) / 2 });
  }
  for (const group of gapLabels.values()) {
    // Labels between the same pair of columns stack in their own bands so two
    // edges through one gap never print over each other.
    group.sort((p, q) => p.mid - q.mid);
    let cursor = Number.NEGATIVE_INFINITY;
    for (const item of group) {
      const h = item.lines.length * 18;
      const top = Math.max(item.mid - h / 2, cursor + 2);
      const first = top + 14;
      item.lines.forEach((text, j) => labels.push({ x: item.x, y: first + j * 18, text }));
      minTop = Math.min(minTop, first - 12);
      maxBottom = Math.max(maxBottom, first + (item.lines.length - 1) * 18 + 5);
      cursor = top + h;
    }
  }
  const skipLaneY = new Map<FlowLink, number>();
  let laneCursor = maxBottom + 14;
  for (const e of skips) {
    const laneY = laneCursor;
    skipLaneY.set(e, laneY);
    // The lane itself is part of the drawing even when it has no label, so the
    // height below has to cover its stroke.
    maxBottom = Math.max(maxBottom, laneY + 2);
    if (!e.label) {
      laneCursor = laneY + 18;
      continue;
    }
    const g = geo.get(e)!;
    const lines = wrap(e.label, Math.max(40, available - 2 * MARGIN - 8), ctx);
    const widest = Math.max(...lines.map((line) => ctx.measureText(line).width));
    const half = widest / 2;
    const center = Math.min(available - MARGIN - half, Math.max(MARGIN + half, (g.sx + g.tx) / 2));
    const first = laneY - 4;
    lines.forEach((text, j) => labels.push({ x: center, y: first + j * 18, text }));
    maxBottom = Math.max(maxBottom, first + (lines.length - 1) * 18 + 5);
    laneCursor = laneY + lines.length * 18 + 6;
  }
  const shift = MARGIN + Math.max(0, -minTop);
  for (const p of positions) p.y += shift;
  const height = Math.ceil(shift + maxBottom + MARGIN);
  const groups = block.nodes.map((_, i) =>
    nodeGroup(itemData[i].lines, itemData[i].values, itemData[i].active, itemData[i].color,
      positions[i].x, positions[i].y, positions[i].w, positions[i].h));
  const paths: ScenePath[] = [];
  const texts: SceneText[] = [];
  for (const e of links) {
    const g = geo.get(e)!;
    const sy = g.sy + shift;
    const ty = g.ty + shift;
    const color = itemData[e.b].color;
    const laneY = skipLaneY.get(e);
    if (laneY !== undefined) {
      // Step into the gap before dropping so the lane never rides a box edge.
      paths.push({ d: `M${g.sx} ${sy} H${g.sx + 6} V${laneY + shift} H${g.tx - 10} V${ty}`, fill: 'none', stroke: color, width: 1.7 });
    } else {
      paths.push({ d: `M${g.sx} ${sy} C${g.sx + gap * 0.45} ${sy} ${g.tx - gap * 0.45} ${ty} ${g.tx - 8} ${ty}`, fill: 'none', stroke: color, width: 1.7 });
    }
    paths.push({ d: `M${g.tx} ${ty}l-8 -4v8Z`, fill: color });
  }
  for (const label of labels) texts.push({ x: label.x, y: label.y + shift, text: label.text, class: 'edge' });
  return { width: Math.ceil(available), height, groups, paths, texts, step };
}

function flowVertical(
  block: FlowBlock,
  index: number,
  available: number,
  ctx: Ctx,
  links: FlowLink[],
  layers: number[][],
  col: number[],
): Scene {
  const step = block.steps?.[index];
  const skips = links.filter((e) => col[e.b] - col[e.a] > 1);
  const corridor = skips.length ? 8 + skips.length * 14 : 0;
  const contentLeft = MARGIN;
  const contentRight = Math.max(contentLeft + 20, available - MARGIN - corridor);
  const contentW = contentRight - contentLeft;
  const laneX = (lane: number) => contentRight + ((available - MARGIN - contentRight) * (lane + 0.5)) / skips.length;
  const rowData = layers.map((layer) => {
    const k = layer.length;
    let hGap = k > 1 ? ROW_GAP : 0;
    let boxW = (contentW - (k - 1) * hGap) / k;
    if (boxW < 48 && k > 1) {
      hGap = 4;
      boxW = (contentW - (k - 1) * hGap) / k;
    }
    boxW = Math.min(boxW, MAX_ROW_BOX);
    if (!(boxW > 0)) boxW = 1;
    const rowW = k * boxW + (k - 1) * hGap;
    const startX = contentLeft + Math.max(0, (contentW - rowW) / 2);
    const nodes = layer.map((i) => {
      const node = block.nodes[i];
      const value = overrideValue(step, node.id, node.value);
      const limit = Math.max(1, boxW - 20);
      const lines = wrap(node.label, limit, ctx);
      const values = value === undefined ? [] : wrap(String(value), limit, ctx);
      const active = step?.active.includes(node.id) ?? false;
      return { lines, values, active, color: toneColor(node.tone, active), h: boxHeight(lines, values) };
    });
    const rowH = Math.max(...nodes.map((d) => d.h));
    return { nodes, boxW, hGap, startX, rowH };
  });
  const items: { lines: string[]; values: string[]; active: boolean; color: string; h: number }[] = [];
  layers.forEach((layer, r) => layer.forEach((i, j) => { items[i] = rowData[r].nodes[j]; }));
  const box = block.nodes.map(() => ({ x: 0, y: 0, w: 0, h: 0 }));
  layers.forEach((layer, r) => {
    const rd = rowData[r];
    layer.forEach((i, j) => {
      box[i].x = rd.startX + j * (rd.boxW + rd.hGap);
      box[i].w = rd.boxW;
      box[i].h = rd.nodes[j].h;
    });
  });
  const center = (i: number) => box[i].x + box[i].w / 2;
  const outgoing = new Map<number, FlowLink[]>();
  const incoming = new Map<number, FlowLink[]>();
  for (const e of links) {
    if (!outgoing.has(e.a)) outgoing.set(e.a, []);
    if (!incoming.has(e.b)) incoming.set(e.b, []);
    outgoing.get(e.a)!.push(e);
    incoming.get(e.b)!.push(e);
  }
  for (const list of outgoing.values()) list.sort((p, q) => center(p.b) - center(q.b));
  for (const list of incoming.values()) list.sort((p, q) => center(p.a) - center(q.a));
  const geo = new Map<FlowLink, { sx: number; tx: number; lane: number }>();
  for (const e of links) {
    const out = outgoing.get(e.a)!;
    const into = incoming.get(e.b)!;
    geo.set(e, {
      sx: box[e.a].x + box[e.a].w * ((out.indexOf(e) + 1) / (out.length + 1)),
      tx: box[e.b].x + box[e.b].w * ((into.indexOf(e) + 1) / (into.length + 1)),
      lane: skips.indexOf(e),
    });
  }
  const labelLimit = Math.max(16, Math.min(contentW - 8, 240));
  const gapCount = Math.max(0, layers.length - 1);
  const bands = Array.from({ length: gapCount }, (_, r) => {
    const entries = links
      .filter((e) => e.label && col[e.a] === r)
      .map((e) => {
        const lines = wrap(e.label!, labelLimit, ctx);
        const width = Math.max(...lines.map((line) => ctx.measureText(line).width));
        return { e, lines, width };
      });
    return { entries, total: entries.reduce((sum, entry) => sum + entry.lines.length * 18 + 6, 0) };
  });
  const skipOut = Array.from({ length: gapCount }, (_, r) => skips.filter((e) => col[e.a] === r).length);
  const skipIn = Array.from({ length: gapCount }, (_, r) => skips.filter((e) => col[e.b] === r + 1).length);
  const padTop = skipOut.map((n) => Math.max(14, 12 + 3 * Math.max(0, n - 1)));
  const padBottom = skipIn.map((n) => Math.max(14, 12 + 3 * Math.max(0, n - 1)));
  const gapH = bands.map((band, r) => Math.max(36, padTop[r] + band.total + padBottom[r]));
  const rowTop: number[] = [];
  let y = MARGIN;
  layers.forEach((_, r) => {
    rowTop.push(y);
    y += rowData[r].rowH;
    if (r < gapCount) y += gapH[r];
  });
  const height = Math.ceil(y + MARGIN);
  const rowBottom = rowTop.map((top, r) => top + rowData[r].rowH);
  layers.forEach((layer, r) => {
    layer.forEach((i) => {
      box[i].y = rowTop[r] + (rowData[r].rowH - box[i].h) / 2;
    });
  });
  const texts: SceneText[] = [];
  for (let r = 0; r < gapCount; r++) {
    const band = bands[r];
    let lineY = rowBottom[r] + Math.max(padTop[r], (gapH[r] - band.total) / 2);
    for (const entry of band.entries) {
      const g = geo.get(entry.e)!;
      const anchor = g.lane >= 0 ? (g.sx + laneX(g.lane)) / 2 : (g.sx + g.tx) / 2;
      const half = Math.min(entry.width / 2, contentW / 2);
      const cx = Math.min(contentRight - half, Math.max(contentLeft + half, anchor));
      entry.lines.forEach((text, j) => texts.push({ x: cx, y: lineY + 14 + j * 18, text, class: 'edge' }));
      lineY += entry.lines.length * 18 + 6;
    }
  }
  const paths: ScenePath[] = [];
  for (const e of links) {
    const g = geo.get(e)!;
    const a = box[e.a];
    const b = box[e.b];
    const sy = a.y + a.h;
    const ty = b.y;
    const color = items[e.b].color;
    if (g.lane >= 0) {
      const siblings = skips.filter((s) => col[s.a] === col[e.a]);
      const arriving = skips.filter((s) => col[s.b] === col[e.b]);
      const y1 = rowBottom[col[e.a]] + 10 + 3 * siblings.indexOf(e);
      const y2 = rowTop[col[e.b]] - 10 - 3 * arriving.indexOf(e);
      paths.push({ d: `M${g.sx} ${sy} V${y1} H${laneX(g.lane)} V${y2} H${g.tx} V${ty - 8}`, fill: 'none', stroke: color, width: 1.7 });
    } else {
      const dy = ty - sy;
      paths.push({ d: `M${g.sx} ${sy} C${g.sx} ${sy + dy * 0.45} ${g.tx} ${ty - dy * 0.45} ${g.tx} ${ty - 8}`, fill: 'none', stroke: color, width: 1.7 });
    }
    paths.push({ d: `M${g.tx} ${ty}l-4 -8h8Z`, fill: color });
  }
  const groups = block.nodes.map((_, i) =>
    nodeGroup(items[i].lines, items[i].values, items[i].active, items[i].color,
      box[i].x, box[i].y, box[i].w, box[i].h));
  return { width: Math.ceil(available), height, groups, paths, texts, step };
}

function flowLayout(block: FlowBlock, index: number, available: number, ctx: Ctx): Scene {
  const { links, layers, col } = flowLayers(block);
  return flowFitsRow(layers.length, available)
    ? flowHorizontal(block, index, available, ctx, links, layers)
    : flowVertical(block, index, available, ctx, links, layers, col);
}

function sequenceFitsRow(stages: number, available: number): boolean {
  return stages * MIN_BOX + (stages - 1) * MIN_GAP + 2 * MARGIN <= available;
}

function sequenceHorizontal(block: Extract<DiagramBlock, { layout: 'sequence' }>, index: number, available: number, ctx: Ctx): Scene {
  const step = block.steps?.[index];
  const n = block.nodes.length;
  const inner = Math.max(0, available - 2 * MARGIN);
  const gapBudget = n > 1 ? (inner - n * MIN_BOX) / (n - 1) : 0;
  let gap = n > 1 ? Math.min(40, gapBudget) : 0;
  let boxW = n > 0 ? (inner - (n - 1) * gap) / n : 0;
  if (boxW > MAX_SEQUENCE_BOX) {
    boxW = MAX_SEQUENCE_BOX;
    gap = n > 1 ? Math.min(160, (inner - n * boxW) / (n - 1)) : 0;
  }
  // contentW spans the boxes and gaps only; the row is centred in the available
  // width so both outer margins hold a stroke box inside the viewBox.
  const contentW = n * boxW + (n - 1) * gap;
  const offsetX = Math.max(0, (available - contentW) / 2);
  const itemData = block.nodes.map((node, i) => {
    const value = overrideValue(step, node.id, node.value);
    const lines = wrap(`${i + 1}. ${node.label}`, Math.max(1, boxW - 20), ctx);
    const values = value === undefined ? [] : wrap(String(value), Math.max(1, boxW - 20), ctx);
    const active = step?.active.includes(node.id) ?? false;
    return { lines, values, active, color: toneColor(node.tone, active), h: boxHeight(lines, values) };
  });
  const contentH = Math.max(...itemData.map((d) => d.h));
  const height = Math.ceil(2 * MARGIN + contentH);
  const positions = itemData.map((d, i) => ({
    x: offsetX + i * (boxW + gap), y: MARGIN + (contentH - d.h) / 2, w: boxW, h: d.h,
  }));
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
  return { width: Math.ceil(available), height, groups, paths, texts: [], step };
}

function sequenceVertical(block: Extract<DiagramBlock, { layout: 'sequence' }>, index: number, available: number, ctx: Ctx): Scene {
  const step = block.steps?.[index];
  const inner = Math.max(0, available - 2 * MARGIN);
  const boxW = Math.max(1, Math.min(inner, 360));
  const x = MARGIN + Math.max(0, (inner - boxW) / 2);
  const gap = 36;
  const itemData = block.nodes.map((node, i) => {
    const value = overrideValue(step, node.id, node.value);
    const lines = wrap(`${i + 1}. ${node.label}`, Math.max(1, boxW - 20), ctx);
    const values = value === undefined ? [] : wrap(String(value), Math.max(1, boxW - 20), ctx);
    const active = step?.active.includes(node.id) ?? false;
    return { lines, values, active, color: toneColor(node.tone, active), h: boxHeight(lines, values) };
  });
  const positions: { x: number; y: number; w: number; h: number }[] = [];
  let y = MARGIN;
  for (const d of itemData) {
    positions.push({ x, y, w: boxW, h: d.h });
    y += d.h + gap;
  }
  const height = Math.ceil(y - gap + MARGIN);
  const groups = block.nodes.map((_, i) =>
    nodeGroup(itemData[i].lines, itemData[i].values, itemData[i].active, itemData[i].color,
      positions[i].x, positions[i].y, positions[i].w, positions[i].h));
  const paths: ScenePath[] = [];
  for (let i = 0; i + 1 < positions.length; i++) {
    const a = positions[i];
    const b = positions[i + 1];
    const cx = a.x + a.w / 2;
    const sy = a.y + a.h;
    const ty = b.y;
    const color = itemData[i + 1].color;
    paths.push({ d: `M${cx} ${sy} C${cx} ${sy + 14} ${cx} ${ty - 14} ${cx} ${ty - 8}`, fill: 'none', stroke: color, width: 1.7 });
    paths.push({ d: `M${cx} ${ty}l-4 -8h8Z`, fill: color });
  }
  return { width: Math.ceil(available), height, groups, paths, texts: [], step };
}

function sequenceLayout(block: Extract<DiagramBlock, { layout: 'sequence' }>, index: number, available: number, ctx: Ctx): Scene {
  return sequenceFitsRow(block.nodes.length, available)
    ? sequenceHorizontal(block, index, available, ctx)
    : sequenceVertical(block, index, available, ctx);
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
