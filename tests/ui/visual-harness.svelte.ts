// Mounts the answer renderer with reactive props so a check can switch the
// rendered blocks (a new turn, a failure, a retired view) without remounting.
import { flushSync, mount, unmount } from 'svelte';
import Answer from '../../src/ui/visual/Answer.svelte';
import type { AnswerBlock } from '../../src/ui/visual/contract';

export type AnswerHarness = ReturnType<typeof mountAnswer>;

export function mountAnswer(
  blocks: AnswerBlock[],
  options: { visualStates?: Record<string, unknown>; onvisualstate?: (id: string, state: unknown) => void } = {},
) {
  const props = $state({
    blocks,
    visualStates: options.visualStates ?? {},
    onvisualstate: options.onvisualstate ?? (() => {}),
  });
  const target = document.createElement('div');
  document.body.append(target);
  const app = mount(Answer, { target, props });
  flushSync();
  let closed = false;
  return {
    target,
    props,
    setBlocks(next: AnswerBlock[]) {
      props.blocks = next;
      flushSync();
    },
    close() {
      if (closed) return;
      closed = true;
      unmount(app);
      target.remove();
    },
  };
}
