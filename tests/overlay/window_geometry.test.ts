// A player inside a frame reports its boxes in the frame's viewport; the app's
// companion places the band in the window. The viewport moves with the boxes,
// or a subtitle visible in the window is clamped to zero against the frame's
// origin and the band disappears.
import { expect, test } from 'vitest';
import { intoWindow } from '../../src/overlay/page';

type Rect = { left: number; top: number; width: number; height: number };
const inside = (r: Rect, v: Rect) => r.left >= v.left && r.top >= v.top && r.left + r.width <= v.left + v.width && r.top + r.height <= v.top + v.height;

test('a frame report moves its viewport into window coordinates with its boxes', () => {
  const origin = { x: 100, y: 200 };
  const frame = { width: 800, height: 450 };
  const band = { left: 0, top: 350, width: 640, height: 40 };
  const moved = intoWindow({ video_rect: { left: 0, top: 0, ...frame }, subtitle_rect: band, viewport: frame }, origin);

  expect(moved.viewport).toEqual({ width: frame.width, height: frame.height, left: 100, top: 200 });
  expect(moved.subtitle_rect).toEqual({ left: 100, top: 550, width: 640, height: 40 });
  // The band is inside the window's viewport exactly when it was inside the frame's.
  expect(inside(moved.subtitle_rect, moved.viewport)).toBe(true);
  expect(inside(moved.subtitle_rect, { left: 0, top: 0, ...frame })).toBe(false);
});

test('the shifted geometry stays inside the shifted viewport for every frame position', () => {
  const frame = { left: 0, top: 0, width: 960, height: 540 };
  const cases = [
    { origin: { x: 0, y: 0 }, band: { left: 80, top: 420, width: 800, height: 48 } },
    { origin: { x: 100, y: 200 }, band: { left: 80, top: 220, width: 800, height: 48 } },
    { origin: { x: 640, y: 90 }, band: { left: 20, top: 480, width: 300, height: 40 } },
  ];
  for (const { origin, band } of cases) {
    const moved = intoWindow({ video_rect: frame, subtitle_rect: band, viewport: frame }, origin);
    expect(moved.viewport).toEqual({ ...frame, left: origin.x, top: origin.y });
    expect(inside(moved.subtitle_rect, moved.viewport)).toBe(inside(band, frame));
  }
});
