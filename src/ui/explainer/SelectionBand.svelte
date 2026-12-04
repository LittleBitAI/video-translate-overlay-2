<!-- One subtitle line that can be right-dragged to select an exact UTF-16 range.
     The gesture is taken at the window's capture phase, so a left click still
     reaches the player underneath; only a right-press that starts inside this
     line is held. The host freezes the cue and pauses its player when
     `onfreeze` returns true, and clears the frozen cue when the reader closes. -->
<script lang="ts">
  import { onDestroy } from 'svelte';
  import { caretOffset, offsetsInside, type Cue } from './types';

  let {
    cue,
    interactive = false,
    textClass = '',
    textStyle = '',
    feature = 'watch-subtitles',
    onfreeze,
    onselect,
    onempty,
    oncancel,
  }: {
    cue: Cue | null;
    interactive?: boolean;
    textClass?: string;
    textStyle?: string;
    feature?: string;
    onfreeze?: (cue: Cue) => boolean;
    onselect?: (cue: Cue, start: number, end: number) => void;
    onempty?: () => void;
    oncancel?: () => void;
  } = $props();

  let line = $state<HTMLParagraphElement>();
  let dragging = false;
  let pointer = -1;
  let anchor = 0;
  let suppressMenu = false;
  let started = false;

  const node = (): Text | null => (line?.firstChild instanceof Text ? line.firstChild : null);

  function inside(x: number, y: number): boolean {
    const r = line?.getBoundingClientRect();
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }

  function clampToLine(x: number, y: number): [number, number] {
    const r = line?.getBoundingClientRect();
    if (!r) return [x, y];
    return [Math.min(Math.max(x, r.left), r.right), Math.min(Math.max(y, r.top), r.bottom)];
  }

  /** The caret API hit-tests; a host that inherits `pointer-events: none` (so
   *  clicks reach its player) must let this line take pointers during a drag. */
  function hitTest(on: boolean): void {
    if (line) line.style.pointerEvents = on ? 'auto' : '';
  }

  function down(e: PointerEvent): void {
    if (!interactive || e.button !== 2 || !cue?.text_ko || !line) return;
    if (!inside(e.clientX, e.clientY)) return;
    if (!onfreeze?.(cue)) return;
    // The page's own player and menus never see this press.
    e.preventDefault();
    e.stopPropagation();
    started = true;
    suppressMenu = true;
    dragging = true;
    pointer = e.pointerId;
    hitTest(true);
    const text = node();
    if (!text) return;
    const [x, y] = clampToLine(e.clientX, e.clientY);
    anchor = caretOffset(text, x, y);
    const range = document.createRange();
    range.setStart(text, anchor);
    range.setEnd(text, anchor);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function move(e: PointerEvent): void {
    if (!dragging || e.pointerId !== pointer) return;
    e.preventDefault();
    const text = node();
    if (!text) return;
    const [x, y] = clampToLine(e.clientX, e.clientY);
    const at = caretOffset(text, x, y);
    const range = document.createRange();
    range.setStart(text, Math.min(anchor, at));
    range.setEnd(text, Math.max(anchor, at));
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function up(e: PointerEvent): void {
    if (!dragging || e.pointerId !== pointer) return;
    e.preventDefault();
    dragging = false;
    pointer = -1;
    hitTest(false);
    const text = node();
    const selection = getSelection();
    const range = text && selection ? offsetsInside(text, selection) : null;
    const picked = range && cue ? cue.text_ko.slice(range.start, range.end) : '';
    if (range && cue && picked.trim()) {
      onselect?.(cue, range.start, range.end);
      return;
    }
    getSelection()?.removeAllRanges();
    onempty?.();
  }

  function cancel(): void {
    if (!dragging) return;
    dragging = false;
    pointer = -1;
    hitTest(false);
    getSelection()?.removeAllRanges();
    oncancel?.();
  }

  function contextmenu(e: MouseEvent): void {
    // An ordinary right-click still takes the freeze; its menu is not shown over the line.
    if (!suppressMenu) return;
    suppressMenu = false;
    e.preventDefault();
    e.stopPropagation();
  }

  function key(e: KeyboardEvent): void {
    if (e.key === 'Escape' && dragging) {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  }

  function pointerupOutside(): void {
    if (dragging) cancel();
  }

  $effect(() => {
    if (!interactive) return;
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('contextmenu', contextmenu, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', pointerupOutside);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('contextmenu', contextmenu, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', pointerupOutside);
    };
  });

  onDestroy(() => {
    if (dragging) oncancel?.();
  });
</script>

<p bind:this={line} class={textClass} style={textStyle} data-feature={feature} data-vto-selection={interactive ? 'on' : 'off'}>{cue?.text_ko ?? ''}</p>
