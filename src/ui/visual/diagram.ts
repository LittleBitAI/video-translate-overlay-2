import type { DiagramBlock, DiagramEdge } from './contract';

function wrap(text: string, limit: number, ctx: CanvasRenderingContext2D) {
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

export function layout(block: DiagramBlock, index: number, available: number, font: string) {
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = '700 13px ' + font;
  const step = block.steps?.[index];
  const bars = block.layout === 'bars';
  const edges: DiagramEdge[] = block.layout === 'flow' ? block.edges :
    bars ? [] : block.nodes.slice(1).map((node, i) => ({ from: block.nodes[i].id, to: node.id }));
  const byId = new Map(block.nodes.map((n, i) => [n.id, i]));
  const links = edges.map(e => ({ ...e, a: byId.get(e.from)!, b: byId.get(e.to)! }));
  // Edges always point forward. Align inputs to their nearest consumer.
  const ranks = block.nodes.map(() => 0);
  for (let i = ranks.length - 1; i >= 0; i--) {
    for (const { a, b } of links) if (a === i) ranks[a] = Math.max(ranks[a], ranks[b] + 1);
  }
  const rows = Array.from({ length: Math.max(...ranks) + 1 }, (_, i) =>
    ranks.flatMap((rank, j) => rank === Math.max(...ranks) - i ? [j] : []));
  const skips = links.filter(e => ranks[e.a] - ranks[e.b] > 1);
  const horizontal = !bars && !skips.length && !links.some(e => e.label) &&
    rows.length <= 3 && available >= rows.length * 108;
  const columns = bars ? 1 : horizontal ? rows.length : Math.max(...rows.map(r => r.length));
  const gutter = skips.length * 12;
  const gap = horizontal ? 32 : 12;
  const width = Math.ceil(Math.max(available, columns * 92 + (columns - 1) * gap + 24 + gutter,
    ...links.map(e => ctx.measureText(e.label ?? '').width + 20)));
  const inner = width - 24 - gutter;
  const cell = (inner - gap * (columns - 1)) / columns;
  const scale = bars ? Math.max(...block.nodes.map(n => Number(n.value)),
    ...(block.steps ?? []).flatMap(s => Object.values(s.values ?? {}).map(Number))) || 1 : 1;
  const items = block.nodes.map((n, i) => {
    const value = step?.values && Object.hasOwn(step.values, n.id) ? step.values[n.id] : n.value;
    const w = bars ? inner : Math.min(cell, horizontal ? 160 : 220);
    const label = block.layout === 'sequence' ? (i + 1) + '. ' + n.label : n.label;
    const lines = wrap(label, w - 20, ctx);
    const values = value === undefined ? [] : wrap(String(value), w - 20, ctx);
    const active = step?.active.includes(n.id) ?? false;
    const color = n.tone === 'accent' ? '#ffd24a' : active || n.tone === 'primary' ? '#4f8cff' : '#8995a8';
    return { x: 0, y: 0, w, h: 16 + 21 * (lines.length + values.length) + (bars ? 14 : 0),
      lines, values, active, color, fraction: bars ? Number(value) / scale : 0 };
  });
  const stack = (row: number[]) => row.reduce((h, i) => h + items[i].h + 12, -12);
  let height = 24;
  const routes: { d: string; arrow: string; x: number; y: number; label?: string; color: string }[] = [];
  if (bars || horizontal) {
    height += Math.max(...rows.map(stack));
    rows.forEach((row, col) => {
      let y = (height - stack(row)) / 2;
      for (const i of row) {
        Object.assign(items[i], { x: 12 + cell / 2 + col * (cell + gap), y });
        y += items[i].h + 12;
      }
    });
  } else {
    for (const row of rows) {
      const h = Math.max(...row.map(i => items[i].h));
      row.forEach((i, j) => Object.assign(items[i], {
        x: 12 + inner / 2 + (j - (row.length - 1) / 2) * (items[i].w + gap),
        y: height - 12, h,
      }));
      const outgoing = links.filter(e => row.includes(e.a));
      const labels = outgoing.filter(e => e.label);
      height += h + (outgoing.length ? 28 + labels.length * 20 : 0);
    }
  }
  for (const e of links) {
    const a = items[e.a], b = items[e.b];
    const color = b.color;
    const incoming = links.filter(l => l.b === e.b);
    const port = (incoming.indexOf(e) + 1) / (incoming.length + 1) - 0.5;
    const y1 = a.y + a.h;
    if (horizontal) {
      const x = b.x - b.w / 2, y = b.y + b.h * (0.5 + port);
      routes.push({ color, x, y, d: `M${a.x + a.w / 2} ${a.y + a.h / 2} L${x - 7} ${y}`, arrow: `M${x} ${y}l-8 -4v8Z` });
      continue;
    }
    const lane = links.filter(l => ranks[l.a] === ranks[e.a] && l.label).indexOf(e);
    const y = y1 + (lane < 0 ? 14 : 24 + lane * 20);
    const skip = skips.indexOf(e);
    const via = skip < 0 ? '' : `H${width - gutter + skip * 12} V${b.y - 12}`;
    const target = b.x + port * b.w;
    const x = skip < 0 ? (a.x + target) / 2 : (a.x + width - gutter) / 2;
    const half = e.label ? ctx.measureText(e.label).width / 2 + 8 : 0;
    routes.push({ color, label: e.label, x: Math.max(half, Math.min(width - half, x)), y,
      d: `M${a.x} ${y1} V${y} ${via} H${target} V${b.y - 7}`, arrow: `M${target} ${b.y}l-4 -8h8Z` });
  }
  return { width, height, items, routes, step };
}
