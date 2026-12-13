import { expect } from 'vitest';

// Diffusion Transformers (jNPmSjrxGtY), the cue playing at 3:57 and its successor.
export const VIT_CUES = [{
  seq: 50, start_ms: 234080, end_ms: 238460,
  text_ko: 'ViT 저자들이 언급했듯이, 이미지 하나는 16x16개의 단어와 맞먹습니다.',
}, {
  seq: 51, start_ms: 239160, end_ms: 244560,
  text_ko: '픽셀 대신 패치 단위로 연산하면 셀프 어텐션의 계산량을 수십억 회에서 대폭 줄일 수 있습니다.',
}];

export function expectSubtitleFits(line: HTMLElement, area: DOMRect) {
  const box = line.getBoundingClientRect();
  expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth);
  expect(line.scrollHeight).toBeLessThanOrEqual(line.clientHeight);
  expect(box.left).toBeGreaterThanOrEqual(area.left);
  expect(box.right).toBeLessThanOrEqual(area.right);
  expect(box.top).toBeGreaterThanOrEqual(area.top);
  expect(box.bottom).toBeLessThanOrEqual(area.bottom);
  // Centered overflow can escape the top and left without adding scroll extent.
  const range = document.createRange();
  range.selectNodeContents(line);
  const text = range.getBoundingClientRect();
  expect(text.left).toBeGreaterThan(box.left);
  expect(text.right).toBeLessThan(box.right);
  expect(text.top).toBeGreaterThan(box.top);
  expect(text.bottom).toBeLessThan(box.bottom);
}

/** The widths of the lines `el`'s text is laid out on, top to bottom. */
export function lineWidths(el: Element): number[] {
  const range = document.createRange();
  range.selectNodeContents(el);
  const lines = new Map<number, { left: number; right: number }>();
  for (const r of range.getClientRects()) {
    if (r.width < 1) continue;
    const top = [...lines.keys()].find((t) => Math.abs(t - r.top) < r.height / 2) ?? r.top;
    const line = lines.get(top) ?? { left: r.left, right: r.right };
    lines.set(top, { left: Math.min(line.left, r.left), right: Math.max(line.right, r.right) });
  }
  return [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l.right - l.left);
}

/** A long cue (49 characters): one sentence part at the cap, two lines on a phone. */
export const LONG_CUE = '학습률이 너무 높으면 손실이 크게 흔들리며 한 값으로 수렴하지 못하므로 조금씩 낮춥니다.';
