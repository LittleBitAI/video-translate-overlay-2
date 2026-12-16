# Subtitle diagram verification, 2026-12-16

The [initial diagram](../diagram-initial-2458b04f.json) and [follow-up diagram](../diagram-followup-d2476b08.json)
are the normalized diagram blocks alone from two live gemini-3.8-flash
answers. No credential, full request, or full provider response is included.
The opt-in test used the generic attention passage, device key, application
transport and envelope validator in the working tree committed as 05ae1e6.
The test checked the opening prose, Korean wording 가중합, formatting and
the contextual follow-up comparing near-uniform and concentrated attention.
Both answers used envelope v1.

| Attempt | Blocks | Input | Output including thinking | USD |
| --- | --- | ---: | ---: | ---: |
| diagram-initial-2458b04f | prose, equation, diagram | 2237 | 1865 | 0.0086715 |
| diagram-followup-d2476b08 | prose, diagram | 2914 | 1653 | 0.00838425 |

The [Standard price table](https://aistudio.google.com/docs/pricing#gemini-3.8-flash)
matched the 2026 rates of $0.75 and $3.75 per million tokens. Each call
reserved $0.847872 in the [shared ledger](../live-budget.json) before dispatch
and settled from usage before the next call. Settled to date is $0.02803275
including the December 4 calls. $4.97196725 remains with no holds.
The opt-in command below spends money. It ran once.

```powershell
cargo test --locked -p video-translate-overlay --lib live_gemini_explains_and_follows_up --jobs 2 -- --ignored --nocapture
```

## Stored turn replay

A disposable SQLite library held the exact diagram blocks with short fixture
prose and a separate QuickJS counter. Each host read history in the Watch
reader. The old builds ignored diagram blocks. These are the available
pre-change builds, not identical revisions. Each receipt identifies its
binary and screen revision. The new browser and packaged Windows debug build
with embedded assets both loaded 7873b9f454e23a4b526415198c07ff6162161304.

| Surface | Before | Flow steps | Bar steps | Updated guest | Receipts |
| --- | --- | --- | --- | --- | --- |
| Chromium | [6304394](browser-baseline.png) | [1](browser-flow-0.png), [2](browser-flow-1.png), [3](browser-flow-2.png) | [1](browser-bars-0.png), [2](browser-bars-1.png) | [1](browser-quickjs.png) | [before](browser-baseline.json), [after](browser.json) |
| Windows WebView2 | [51ce285](windows-baseline.png) | [1](windows-flow-0.png), [2](windows-flow-1.png), [3](windows-flow-2.png) | [1](windows-bars-0.png), [2](windows-bars-1.png) | [1](windows-quickjs.png) | [before](windows-baseline.json), [after](windows.json) |

An initial run at 05ae1e6 measured a one-pixel intersection of two 19 px
text boxes. The corrected 21 px spacing passed all five steps on each host.
The checks measured SVG text containment, pairwise overlap and horizontal
overflow, checked notes and active counts, clicked the worker button and
reopened history to verify P26 restoration of both final steps and counter 1.
The normal Windows window passed at 288 px SVG width. The recorded Windows
captures use a maximized window to fit the whole card in the reader.
The sequence layout was checked offline in Chromium.

## Review round 1 focused receipts

The rerun used reviewed commit `2f67dce55d6a2ef150a0385954169059f3efe9d6`.
The [environment record](environment.json) captures UTC times, versions,
commands, exit codes, receipt hashes and the contract host SHA-256 before
and after the tests. The checkout had no changes outside wiki metadata and
evidence at either boundary. File hashes use UTF-8 with LF line endings.

| Suite | Machine observations |
| --- | --- |
| [Rust unit and lifecycle](explanation-lib.txt) | 12 passed including diagram normalization, bounds and shared IDs. Only the paid test was ignored. |
| [Isolated API](explanation-contract.txt) | 10 passed against local stand-ins. All 14 launches including restarts reported the reviewed commit. An earlier attempt used a relative executable path and failed before launch. The recorded run used the absolute path. |
| [Chromium JUnit](visual-junit.xml) | 40 reader, 15 renderer and 16 sandbox cases passed. The served page test names the reviewed commit. The Korean wrapping and step override test uses sequence nodes. The marker test covers local references and color-only backgrounds. |

JUnit retains stage bounds 404 diagnostics and a ResizeObserver notification
warning in the sequence test. All three suites reported zero errors, failures
and skips.

The repair adds only these records and documentation. Compared with the
replay build `7873b9f`, the reviewed commit added evidence and two lines in
the replay script to maximize the Windows window and capture the updated
counter. Application and test sources were unchanged. The browser and
Windows replay receipts above are reused. The provider path under
`src-tauri/src` has no changes since `05ae1e6`, so the live results and
ledger are reused without another paid call. The server's earlier round
gate is a separate owner report covering sync and summary.

## Commands and results

Both mockups were inspected before design in the adopted run
161291a6-da97-45eb-8e77-1590a9b6f47b, using PowerShell zero-based slices
`(Get-Content "$p/6-subtitle-explainer.html")[440..462]` and
`(Get-Content "$p/11-companion-reader.html")[252..274]`. Both end in
`</figure>`. The baseline command ran before rebuilding. The final probe
adds maximization and counter captures to the replay at the same app head.

```powershell
node scripts/verification/explanation-diagrams.mjs artifacts/diagram-before C:/vto35/debug/video-translate-overlay.exe --baseline
$env:LIBCLANG_PATH="$env:LOCALAPPDATA/Programs/Python/Python310/Lib/site-packages/clang/native"
$env:CARGO_PROFILE_DEV_DEBUG="0"
npm run build && cargo build --locked -p video-translate-overlay --features app --bin video-translate-overlay --jobs 2 --target-dir C:/vto35
# In a fresh shell with the default dev profile
cargo build --locked -p video-translate-overlay --bin vto-web --bin vto-contract-host --jobs 2
node scripts/verification/explanation-diagrams.mjs artifacts/diagram-check C:/vto35/debug/video-translate-overlay.exe
node scripts/verification/explanation-diagrams.mjs artifacts/diagram-captures C:/vto35/debug/video-translate-overlay.exe
cargo test --locked -p video-translate-overlay --lib explanation --jobs 2
$env:VTO_CONTRACT_HOST=(Resolve-Path target/debug/vto-contract-host.exe).Path
cargo test --locked -p vto-contract-tests --test explanation --jobs 2 -- --test-threads=1
npx vitest run -c vitest.ui.config.ts tests/ui/visual-renderer.test.ts tests/ui/visual-sandbox.test.ts tests/ui/explainer.test.ts
```

Both hosts passed. The explanation unit and lifecycle run passed 12 tests
with the opt-in test ignored. The isolated API run passed 10 including
mixed-block normalization and persistence after restart. Chromium passed
71 tests across three files. These focused results exclude the server gate.
