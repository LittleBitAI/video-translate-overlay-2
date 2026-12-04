// One running worker for the whole app, across answers and standalone visuals.
// A Visual claims this slot before starting a runtime; claiming preempts the
// holder synchronously, so the previous worker is disposed before the next
// starts. The slot itself holds no state the guest can reach.

export interface VisualSlot {
  /** Stops this holder's worker and returns its host to the activation state. */
  preempt(): void;
}

let holder: VisualSlot | null = null;

/** Makes `slot` the one running visual, stopping whoever held the slot. */
export function claimSlot(slot: VisualSlot) {
  if (holder === slot) return;
  const previous = holder;
  holder = slot;
  previous?.preempt();
}

/** Frees the slot when its holder stops, so a stopped visual owns no worker. */
export function releaseSlot(slot: VisualSlot) {
  if (holder === slot) holder = null;
}
