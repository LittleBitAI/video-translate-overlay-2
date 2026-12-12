import { expect } from 'vitest';

/** The fixture server has taken up to 26 s under disk load. Wait for the
 * player document before timing overlay selection. The initial about:blank
 * document can already be complete, so also require the fixture's video. */
export async function waitForFramePlayer(player: () => Document | null) {
  await expect.poll(() => {
    const doc = player();
    return doc?.readyState === 'complete' && !!doc.querySelector('video');
  }, { timeout: 45_000, message: 'The embedded player fixture did not finish loading' }).toBe(true);
}
