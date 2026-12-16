// One running worker for the whole app, across answers and standalone visuals.
// A Visual claims this slot before starting a runtime; claiming preempts the
// holder synchronously, so the previous worker is disposed before the next
// starts. The slot itself holds no state the guest can reach. The static
// snapshot of an initialized visual is kept by its host so the drawing stays
// visible while another visual holds the one worker.

export interface VisualSlot {
  /** Stops this holder's worker, keeping its sanitized static snapshot, and returns its host to the activation state. */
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

let snapshotSerial = 0;

/**
 * A sanitized static copy of a rendered visual's painted tree: the same
 * host-built DOM the sandbox painted, with every interactive control removed,
 * event-handler attributes stripped, and marker IDs renamed so the copy's
 * marker references stay local to it.
 */
export function snapshotVisual(stage: HTMLElement): Node[] {
  const copy = stage.cloneNode(true) as HTMLElement;
  for (const control of [...copy.querySelectorAll('button, input, select, textarea')]) control.remove();
  const ids = new Map<string, string>();
  for (const element of [...copy.querySelectorAll('[id]')]) {
    const old = element.getAttribute('id') ?? '';
    const fresh = `vto-snapshot-${++snapshotSerial}-${old}`;
    ids.set(old, fresh);
    element.setAttribute('id', fresh);
  }
  for (const element of [...copy.querySelectorAll('[marker-start], [marker-mid], [marker-end]')]) {
    for (const attribute of ['marker-start', 'marker-mid', 'marker-end']) {
      const value = element.getAttribute(attribute);
      const match = value ? /^url\(#([^)]+)\)$/.exec(value) : null;
      if (match && ids.has(match[1])) element.setAttribute(attribute, `url(#${ids.get(match[1])})`);
    }
  }
  for (const element of [...copy.querySelectorAll('*')]) {
    for (const attribute of [...element.attributes]) {
      if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
    }
  }
  return [...copy.childNodes];
}
