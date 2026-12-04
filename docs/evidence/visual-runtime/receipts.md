# Visual runtime: execution receipts

These are the focused offline checks for the sandboxed explanation visual
runtime (envelope v1) in `src/ui/visual/`: the QuickJS worker boundary, the
view sanitizer, the renderer and its interaction behaviour, and the local
explanation interface that stores the envelope it consumes. The application's
final full gate is owned by the server and is not duplicated here. No paid call
is made and no network resource is fetched.

## Identity

- Branch: `sandbox-generated-explanation-visuals`.
- Tested source head: `f762d77758dd65a144a1b9af3961c6dd32278e2a`
  (`receipts/head.txt`). The commit that adds this evidence changes `docs/`
  only; the tested code is that head.
- No tracked source, test, configuration or dependency file differed from that
  head while the checks ran: `git diff --stat -- src tests vitest.ui.config.ts
  package.json package-lock.json` printed nothing after the packaging probe
  was reverted.
- Environment (`receipts/environment.txt`): Windows 11 `10.0.26200` x64
  (MINGW64), Node 24.18.0, npm 11.16.0, Vitest 5.1.0, Vite 8.3.8, Svelte
  5.57.3, Playwright 1.61.0, Chromium 149.0.7827.55,
  `quickjs-emscripten-core` and
  `@jitl/quickjs-singlefile-browser-release-sync` pinned at 0.32.0.
- The branch adds only frontend, test, dependency and documentation files.
  `git diff --name-status main...HEAD` lists no `src-tauri/`, no backend module,
  no route, no command and no capability.

## Focused visual checks

Command (`receipts/visual-tests.txt`):

```
npx vitest run -c vitest.ui.config.ts tests/ui/visual-sandbox.test.ts tests/ui/visual-renderer.test.ts --reporter=default --reporter=junit --outputFile=artifacts/visual-evidence/visual-junit.xml
```

Observed: `Test Files 2 passed (2)`, `Tests 28 passed (28)` in 12.74 s. The
JUnit file is committed as `receipts/visual-junit.xml`, SHA-256
`0924c1d575c7c92cc0c66b8b5eeefb7aa415571a08ad89e9ebd30668b87600d8`.
The browser check named
`the served browser page names its build f762d77758dd65a144a1b9af3961c6dd32278e2a`
read the served `meta[name="wiki-build-head"]` and passed
(`receipts/served-head.txt`), so the receipt names the commit the browser
exercised.

| Test | What it establishes | Result |
| --- | --- | --- |
| `generated code runs with no host capability beyond init and update` | A probe program lists `fetch`, `XMLHttpRequest`, `WebSocket`, storage, `window`, `document`, `process`, `require`, `__TAURI__`, `importScripts`, `postMessage`, `Worker`, `std`, `os`, `console` and `crypto`; every one is unavailable, and only `init`/`update` are invoked. | Passed |
| `process, Softmax and gradient demonstrations share one runtime without topic branches` | Three different mechanisms run through the same `Visual`/worker path with no topic-specific branch; each is activated in turn and its state survives a switch. | Passed |
| `Softmax supports 0.1 to 5 and matches an independent stable softmax within 0.0001` | Logits `[2, 1, 0, -1]`, slider range 0.1–5; the four rendered probabilities agree with a max-shifted softmax at temperatures 0.1, 1 and 5 to within 0.0001 absolute. | Passed |
| `control changes and restored state make no model or network request` | A fetch/`XMLHttpRequest` spy records zero calls across activation, slider and button changes, a switch away and restore. | Passed |
| `an infinite initialization loop fails to the fallback while trusted controls stay responsive` | The guest never returns; the deadline fails the visual, and the host retry and caption still respond. | Passed |
| `an update that never returns fails safely and leaves the screen usable` | A stalled update is terminated by the worker watchdog; the fallback replaces the view and the host remains interactive. | Passed |
| `allocation exhaustion fails to the fallback` | An unbounded allocation exhausts the 32 MiB guest heap and fails as a visual error, not a page fault. | Passed |
| `excessive tree depth and node count are rejected at the sandbox boundary` | A tree deeper than 32 or larger than 512 nodes shows the fallback; the next visual still starts. | Passed |
| `oversized view output and interaction state fail safely` | A view over 256 KiB and a state over 64 KiB are rejected, and the following visual starts normally. | Passed |
| `unsafe markup fails as a whole and no part of it reaches the DOM` | Script-like tags, resource attributes, unsafe style values and handler attributes each reject the entire view; no partial tree is painted. | Passed |
| `a forged event on the root or a plain node never reaches the guest` | Only a control the renderer created with that exact binding can emit; a forged event on the stage or a plain node is ignored. | Passed |
| `resource-bearing style values are denied across every property that could carry one` | A table of 11 forms over `background`, `background-color`, `border`, `font-family`, `fill`, `width`, `grid-template-columns`, `list-style-type` and `text-decoration` is denied, no accepted style reaches the DOM, and an ordinary color on the same property still renders. Test inputs use neutral names. | Passed |
| `a replacement view resets edited text and checkbox state, not only attributes` | After a text edit and a checkbox toggle, a reset view clears the live values and attributes; the person's in-progress typing is not clobbered by an echoed view. | Passed |
| `every rapid button click reaches the program, in order` | With each update held 200 ms, three rapid clicks produce three guest updates; discrete actions are not coalesced. | Passed |
| `a saved null state is restored instead of the initial state` | `visualStates: { id: null }` runs `$restore` with `null`, and the program reports `null`, not its `initial_state`. | Passed |
| `an absent saved state starts from the initial state` | A missing entry runs `init` once and never `$restore`. | Passed |
| `a prose-only answer renders trusted text and starts no visual worker` | No `Worker` constructor call and no worker chunk load for an answer without visuals. | Passed |
| `trusted prose stays text while a visual block renders beside it` | Prose appears as text, never parsed markup, while a visual renders; a visual is not required. | Passed |
| `controls work by keyboard and carry accessible names` | Tab reaches the controls; a program label or caption-derived label names each control; keyboard activation changes the view. | Passed |
| `reduced motion removes the visual entrance animation` | Under `prefers-reduced-motion: reduce` the entrance animation resolves to `none`. | Passed |
| `narrow and wide layouts keep the visual inside the page` | At 360 px and 1280 px wide the stage stays within the page and the drawing cannot widen it. | Passed |
| `a rejected visual shows its caption, fallback text and a trusted retry that still responds` | After failure the model's `fallback` text is shown, and the host-owned retry starts a new worker. | Passed |
| `closing, switching and failure release workers, listeners and object URLs` | Three created workers are all terminated, added listeners equal removed listeners, and no object URL is created. | Passed |
| `an answer runs one visual at a time and restores state after switching` | Activation disposes the previous worker before the next starts; bounded state returns with the earlier view and no model or network call. | Passed |
| `two answers share the one worker slot and hand it over in turn` | Two mounted answers create one worker each only in turn: the second claim terminates the first worker, the first answer falls back to its activation button, and handing back restores its edited step. | Passed |
| `valid visual ids that are inherited object property names start from their initial state` | A table of ten ids that name inherited object properties (`constructor`, `__proto__` and peers) each renders from `initial_state` and reports state, so no inherited value is treated as saved state. | Passed |
| `the served browser page names its build f762d77758dd65a144a1b9af3961c6dd32278e2a` | The browser page's served `wiki-build-head` meta is a full revision and names the tested head; the test name carries the observed value into the JUnit receipt. | Passed |
| `a visual id that resembles a generated prose key does not collide with it` | A visual id that matches a prose-looking key renders beside real prose without duplicate keys. | Passed |

## Full UI regression

Command (`receipts/ui-full.txt`):

```
npm run test:ui
```

Observed: `Test Files 13 passed (13)`, `Tests 181 passed (181)` in 21.24 s,
including the 28 focused checks above. This covers the existing screens and
subtitle sizing and timing; the renderer adds no change to them.

## Build identity

Command (`receipts/build.txt`):

```
npm run build
```

Observed: exit 0, `✓ built`, and the raw log now includes the measured built
page identity
`name="wiki-build-head" content="f762d77758dd65a144a1b9af3961c6dd32278e2a"`
read from `dist/index.html`.
The normal build does not import the visual renderer yet, because the reader
task wires it into a screen. It therefore emits only the app assets; the probe
below proves the packaged worker when imported.

## Packaged worker probe

A temporary change to `src/ui/main.ts` was used to force the renderer into a
production build, then reverted before this evidence was committed:

```ts
import Answer from './visual/Answer.svelte';
(window as any).__vtoAnswerBuildProbe = Answer;
```

`npm run build` (exit 0, `receipts/probe-build.txt`) emitted
`dist/assets/worker-Bq-4CIOD.js`, 732,114 bytes, SHA-256
`6a5dd09e7ee71b80be6bfa4a47be714eaea702b3fb673131a6dd2507f187993a`.
Measured on that output:

- `dist` contains no `.wasm` and no `.data` file (0); the QuickJS wasm is
  inside the worker chunk.
- The worker chunk contains no URL-like string (0), no `importScripts`, no
  `XMLHttpRequest`, no `fetch(`, and contains four `WebAssembly` references
  (`receipts/probe-measurements.txt`); the app chunk contains one
  `new Worker(`.
- `dist/index.html` has no remote `src=` or `href=` reference (0).
- The page meta still names head
  `f762d77758dd65a144a1b9af3961c6dd32278e2a`.
- The probe was then reverted and `npm run build` re-run; the normal output
  again carries the same head and no worker chunk (`receipts/build.txt`).
- `src-tauri/tauri.conf.json` keeps its existing `"csp": null`; this task
  changes no CSP and adds no remote code or additional authority.

## Isolated local interface

The backend interface that produces the stored envelope-v1 turns this renderer
consumes is the explanation API on the local contract host. Its isolated
request/assertion suite was run at this head, with the host built at this head
and no provider call: the fake Gemini stand-in answers in-process.

Command (`receipts/explanation-contract.txt`):

```
VTO_CONTRACT_HOST=C:/Users/dasdk/PycharmProjects/video-translate-overlay-2/target/debug/vto-contract-host.exe cargo test --locked -p vto-contract-tests --test explanation --jobs 2 -- --nocapture --test-threads=1
```

Observed: `test result: ok. 10 passed; 0 failed; 0 ignored` in 51.89 s. The
host build is bound in `receipts/host-build.txt` and
`receipts/host-identity.txt` (SHA-256
`b3453989b1a63237c1a5795ef07c58b07b21f227688125b8ff22f4e3c2ed30dc`), and
every launch record in the raw log names
`head=f762d77758dd65a144a1b9af3961c6dd32278e2a` (14 launches). The requests
and assertions include the stored envelope version 1 with a visual block whose
`kind`, `id` and `program` (containing `function update`) are checked, the
saved interaction state round-trip, and the unasked visual program omitted from
a follow-up request.

## Network and API surface

- The task adds no HTTP route, model call, Tauri command, capability or
  permission. The renderer's own interface is the in-memory envelope-v1 shape
  in `src/ui/visual/contract.ts`, exercised with offline fixtures.
- The isolation and zero-request browser checks above are the runtime's network
  evidence; the isolated explanation contract above is the applicable local
  interface evidence, made offline against a local host.
- No paid call was made. The fixtures are fixed program strings in
  `tests/ui/visual-fixtures.ts`.

## Reused results and owner reports

- Every result above was run at the tested head. The explanation contract
  suite exercises backend code this branch does not change, but it was run
  fresh at this head; nothing from an earlier head is reused.
- The server-owned round gate in `verification.toml` (`cargo test … sync`,
  `cargo test … summary`, `summary-sync-evidence.mjs --round`) is not run or
  duplicated here. This branch changes no sync or summary code. Final
  verification remains the server's and is pending.
