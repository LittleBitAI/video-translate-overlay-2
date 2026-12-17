# Visual runtime — sandboxed generated diagrams

The explanation reader renders model-generated visual blocks with this runtime.
A visual is an executable artifact, not HTML: the program runs in a fresh QuickJS
WebAssembly interpreter inside a dedicated Web Worker, returns a generic view
tree, and only the host builds DOM from that tree after validating it against
explicit allowlists. The reader calls the renderer with stored turns and owns persistence.

This document is the interface and limit contract for that integration. The
envelope shapes come from [the explanation contract](subtitle-explainer.md)
(version 1); this runtime does not change them.

## Blocks and components

`src/ui/visual/Answer.svelte` renders one stored answer: an array of envelope-v1
blocks.

| Block | Rendering |
| --- | --- |
| `prose` | escaped text in a paragraph (`white-space: pre-wrap`); never parsed as HTML |
| `code` | escaped text in `<pre><code>` with the `language` as its accessible label |
| `equation` | escaped text in a monospaced paragraph |
| `diagram` | trusted `Diagram.svelte` SVG and step controls, no worker |
| `visual` | `Visual.svelte` with `id`, `caption`, `fallback`, `program`, `initial_state` |

Props:

```ts
<Answer
  blocks={AnswerBlock[]}
  visualStates={Record<string, unknown>}   // by block id; restored at mount
  onvisualstate={(id, state) => void}      // after every successful init/update
/>
```

An answer without a visual renders no worker. A visual block always shows its
caption; while the guest starts it shows a status line, and if the program cannot
run it shows the model's `fallback` text and a host-owned `다시 시도` button.
A visual is never required for an answer.

The app runs one visual at a time, across every answer on screen and every
standalone visual. Within an answer its first visual block is active; every
other visual block shows its caption and a host-owned `그림 보기` button.
Activating any visual disposes the previous worker before the new one starts,
even when the previous one belongs to another answer, and each answer keeps its
visuals' bounded state so switching back restores the view without a model or
network call.

An initialized visual keeps a sanitized static DOM snapshot of its last
painted view. The snapshot is the host-built tree with every interactive
control removed, event-handler attributes stripped, its own marker IDs renamed
and its container inert and `aria-hidden`; it stays visible while another
visual holds the one worker. Reactivating that visual starts a fresh worker
with its saved state, restores its live view and refreshes its snapshot; the
previous holder then shows its own snapshot in turn.

Saved state is looked up as an own entry of the answer's map. A valid visual id
such as `constructor` is an ordinary key, never an inherited object property,
so an answer with no saved state starts from `initial_state`.

`Visual.svelte` can be used alone with `block`, `active`, `savedState` and
`onstate`. A different `id`/`program` in the same component slot disposes the
previous worker and starts a new one; unmounting (closing the answer, switching
turns, a retired account or view) releases everything the visual owns.

## Declarative diagrams

[Envelope validation](subtitle-explainer.md#declarative-diagrams) limits each
answer to six diagrams and visuals in all, each diagram 16 KiB with 2–12
nodes, up to 16 forward edges and up to eight steps. The six layouts are
`flow`, `sequence`, `bars`, `compare`, `matrix` and `plot`. The renderer
computes positions and wraps labels locally: Korean may break between
characters, while an ASCII/English word stays one token and moves to the next
line whole unless it alone is wider than its box.

Flow ranks run from inputs to outputs with one route per edge and separate
routes for edges spanning layers. While every layer keeps at least 120 px of
the available card width the ranks run left to right in columns; otherwise the
same ranks switch to a top-to-bottom layered layout whose rows fit the
available width, with edges spanning layers routed in side lanes beside the
boxes. Sequence stages are numbered in array order and stay in one row while
each stage keeps 120 px; otherwise they stack top to bottom. Flow and sequence
layouts never exceed the available width in either orientation, so they do not
scroll horizontally. Bars use one scale across all steps. Compare lays the
alternatives across columns and the shared attributes down the rows. Matrix
lays rows and columns as a grid with one cell per pair. Plot draws numeric
points against its two labelled axes with grid lines, ticks and point labels.
Bars, compare, matrix and plot scroll inside their card when wider than it.
All labels and notes render as text. The host owns SVG elements, geometry,
colors and buttons. Diagrams never consume the QuickJS activation slot.

The host reports a zero-based `{step: index}` on each step change using the
same turn-prefixed P26 map and 16 KiB conversation cap as executable visuals.
Missing or invalid saved indices start at zero. Active highlights and value
overrides come from the selected step applied to the original nodes; in a
matrix a step value key is `<row id>:<column id>`.

## Program interface

The program is JavaScript source text. It must define both functions:

```js
function init(input) { return { state, view }; }
function update(state, event) { return { state, view }; }
```

- `init` receives the block's `initial_state` value and runs once.
- `update` receives the state the previous call returned and one control event.
  An event is `{ name, value }`, where `name` is the event name bound by the
  control in the view:

  | Control | Event | `value` |
  | --- | --- | --- |
  | `<button>` | `click` | its `value` attribute, or `null` |
  | `<input type="range">` | `input`, `change` | a finite number |
  | `<input type="checkbox">` | `change`, `input` | a boolean |
  | `<input type="number">` | `input`, `change` | a finite number, or `null` when empty |
  | `<input type="text">` | `input`, `change` | a string of at most 1,024 characters |

- Both calls must return an object with `state` and `view`. `state` is any JSON
  value up to 64 KiB; it is the reader's saved interaction state, never sent to
  the model by the runtime.
- Restoring a saved state calls `update(savedState, { name: '$restore', value: null })`.
  Only an absent entry means "start from `initial_state`"; a visible `null` is a
  real state and is restored. A program that does not special-case `$restore`
  returns its view for the saved state, which is the intended behavior; a plain
  exception keeps the state init produced.

The guest is a fresh QuickJS interpreter with default ECMAScript only. There is
no DOM, `window`, `fetch`, `XMLHttpRequest`, `WebSocket`, storage, `postMessage`,
`import`, Tauri IPC, filesystem or timer API. Programs are synchronous; promises
are never executed. Programs must be self-contained and deterministic.

## View tree

```json
{
  "tag": "div",
  "attrs": { "aria-label": "…" },
  "style": { "display": "flex", "gap": "8px" },
  "children": [],
  "text": "plain text",
  "on": { "click": "event-name" }
}
```

Only these keys are accepted. `tag` is required; the rest are optional. `text`
is text content (never HTML), rendered before the children. `on` may appear only
on controls. An unknown key, element, attribute, style property, style value or
event binding rejects the whole view and shows the fallback; nothing is
partially applied.

Elements. HTML: `div span p h1–h6 ul ol li strong em b i code pre blockquote hr
br table thead tbody tr th td figure figcaption small sup sub dl dt dd section
button input label`. SVG: `svg defs marker g path rect circle ellipse line polyline polygon
text tspan`. MathML: `math mrow mi mn mo msup msub msubsup mfrac msqrt mroot
mtable mtr mtd mtext mspace mover munder munderover ms`. Each namespace stays
inside its own elements; only `svg` and `math` open a subtree.

Attributes. Global: `aria-label`, `aria-hidden`. Per element: geometry and
presentation attributes (`x y cx cy r rx ry width height viewBox d points
transform fill stroke stroke-width stroke-dasharray stroke-linecap stroke-linejoin
fill-opacity stroke-opacity opacity font-size font-weight text-anchor
dominant-baseline`), `disabled`, `checked`, `value`, `type` (`range`, `checkbox`,
`number`, `text`), `min`, `max`, `step`, `colspan`, `rowspan`. Colors are hex,
named, `rgb()`/`hsl()`; geometry is numeric. No general `id`, `class`, `style` attribute,
`href`, `src`, `name`, events as attributes, or `data-*`.

SVG and marker accept bounded `preserveAspectRatio` alignment. Markers accept
viewBox, refX/Y, markerWidth/Height, orient and markerUnits. Only markers can
declare a local ID (1–64 ASCII letters, digits, hyphens or underscores).
Path, line, polyline and polygon marker-start/mid/end attributes may use
only `url(#id)` naming a unique marker in that view. The host replaces
both ends with fresh IDs. Nested markers and references inside markers fail.

Styles. Layout, spacing, borders, type, color and SVG paint properties from a
fixed list (for example `display`, `flex-direction`, `gap`,
`grid-template-columns`, `margin`, `padding`, `width`, `height`, `color`,
`background-color`, `border`, `font-size`, `text-align`, `white-space`, `fill`,
`stroke`). Values are checked per property: a color property takes only a color,
a length property only lengths, `font-family` only family names, and grid tracks
only lengths and `repeat`/`minmax`/`fit-content`. No property may name a
resource-bearing function (`url`, `image-set`, `image`, `cross-fade`, `paint`)
or a quoted image reference. The host maps `background` to
`background-color` with the same color check. `position`, `inset`, `z-index`, `animation`, `transition`
and `!important` are refused. The host's stage is `contain: layout paint` with
horizontal overflow, so a generated drawing cannot escape its block or widen the
page.

## Limits

| Limit | Value |
| --- | --- |
| Guest heap | 32 MiB |
| Guest stack | 512 KiB |
| Initialization (program evaluation + `init`) | 2,000 ms |
| One update | 250 ms |
| Worker watchdog, initialization | 6,000 ms |
| Worker watchdog, update | 1,000 ms |
| View nodes | 512 |
| View depth | 32 levels |
| Serialized view | 256 KiB |
| Interaction state | 64 KiB |
| `initial_state` / program size | 64 KiB each |
| Text in one node | 4,096 characters |

The guest's interrupt handler enforces the deadlines; the main thread's watchdog
is independent and terminates a worker that stops answering. Any failure
terminates the worker, clears the painted tree, and shows the fallback. The
host's retry button is outside the sandbox and stays responsive.

## Isolation and lifecycle

- One dedicated module worker and one QuickJS runtime for the app's one active
  visual. Every answer and standalone visual shares one activation slot;
  claiming it stops the previous worker before the next starts, so opening
  another answer cannot leave two programs running. There is no shared
  interpreter between visuals, conversations or accounts, and no hidden visual
  keeps one running.
- The only values crossing the boundary are JSON: `init(initial_state)` once,
  bounded `{name, value}` events, and `{state, view}` results. Results are
  measured in the worker (node count, depth, state/view sizes) and validated
  again at the DOM boundary with the allowlists above.
- Controls are native elements created by the host. The trust boundary owns
  accessible behavior: every input receives a program `aria-label` or a
  caption-derived one, buttons keep their text/`aria-label`, targets are at least
  44 px, focus is preserved across updates, and `prefers-reduced-motion` removes
  the entrance animation.
- Events are accepted only from a control the renderer created that has that
  event bound; the value is read from the control, never from the event object.
  A forged event on the root or a plain node is ignored. Button clicks, checkbox
  toggles and committed changes all reach the program in order while an update
  is pending; only a live text or slider input value may replace its own last
  queued value.
- Closing, switching, failing, or unmounting terminates the worker, removes its
  listeners and timers, and drops the painted tree. The renderer creates no
  object URLs. There is no background execution after a visual is gone.

## Reader integration

1. Render each stored turn with `<Answer blocks={turn.blocks} …>`; never render a
   model reply from anywhere but stored turns.
2. Keep the answer's `visualStates` keyed by block `id` and persist what
   `onvisualstate` reports with P26. An id is unique only inside its answer, so
   the reader's stored conversation map prefixes each entry with the turn
   (`<turn seq>:<block id>`) and projects it back to the block ids the turn's
   own `Answer` uses; two turns that both call a visual `v1` keep separate
   states. The answer also keeps what it has seen, so switching between its
   visual blocks restores their views on its own. P26 accepts at most 16 KiB for
   the whole conversation state, so store only what fits; a visual's own state
   may be up to 64 KiB and the reader may omit state that would exceed the P26
   bound. Debounce saves: a slider drag reports many states. Never call a model
   to save state; control changes and restoration are local.
3. Restore a saved state by passing it in `visualStates` at mount. A missing
   entry starts from `initial_state`; a stored `null` is restored as null. The
   entries are read as the answer's own map keys, so a valid id that names an
   inherited object property starts from `initial_state` when no state is
   stored. The first visual block is active; `그림 보기` on another block is the
   host activation gesture. Activating a visual in any answer takes the one
   shared slot, and activation starts at most one worker.
4. On account change, video retirement or leaving the screen, unmount the answer.
   The component's disposal is the retirement path; do not keep a visual mounted
   in a hidden view.
5. Prose and equations are trusted app text. Do not pass generated view output
   through any other HTML path; the sandbox is the only renderer for visuals.

## Verification

Offline only; no paid call is made by this runtime.

| Check | File |
| --- | --- |
| Isolation, three demonstrations, stable Softmax, limits, unsafe markup, forged events, resource-bearing style values, edited-control reset, queued clicks, null state | `tests/ui/visual-sandbox.test.ts` |
| Prose integration, keyboard and labels, reduced motion, layouts, fallback, one-active-visual handover within and across answers, inherited-name ids, look-alike keys, served build identity, cleanup | `tests/ui/visual-renderer.test.ts` |
| Fixed programs used by both | `tests/ui/visual-fixtures.ts` |

The Softmax fixture computes probabilities with a max-shifted exponentiation; the
check compares its rendered values at temperatures 0.1, 1 and 5 with an
independent stable softmax in the test to within 0.0001 absolute probability.

The browser page carries the Vite `wiki-build-head` revision and the renderer
test reads it, so a run names the build it exercised. Machine receipts for
these checks, the isolated explanation contract, the environment, the built
head identity and the packaged worker probe are in
[the visual runtime evidence](../evidence/visual-runtime/receipts.md).
