# Subtitle selection and explanation readability

Watch ran on Windows 11 x64 in Chromium and in the app's own WebView2 window.
Both opened the saved video from the library, paused at 0.2 seconds, opened
the explanation tab and selected the function in the active subtitle.
The original subtitle remained visible above the buttons.

The picker and drag selection share one rule at two points, before
analysis and after removing the Korean suffix. Only whitespace and
sentence or clause marks are stripped. Closing punctuation and symbols
can be part of the term. The regression test
`chips_and_drag_keep_technical_symbols_and_delimiters` checks both paths
after an emoji. It failed before the repair with an end offset one UTF-16
unit short. The contract test
`local_chips_and_saved_explanations_resolve_the_same_utf16_suffix` also
checks the passage received by the local provider for a longer raw range.

| Watch rail | Before, `b947843` | After, `426f229` |
| --- | --- | --- |
| Chromium 149.0.7827.55 | [Selection](chromium-chips-before.png) · [Prose](chromium-prose-before.png) | [Selection](chromium-chips-after.png) · [Prose](chromium-prose-after.png) |
| Tauri on WebView2 159.0.4402.55 | [Selection](webview2-chips-before.png) · [Prose](webview2-prose-before.png) | [Selection](webview2-chips-after.png) · [Prose](webview2-prose-after.png) |

| Measurement in both hosts | Before | After |
| --- | --- | --- |
| Saved selection, UTF-16 | “softmax(x)를” [7, 18) | “softmax(x)” [7, 17) |
| Body font | Noto Sans KR | Bundled Pretendard Regular and Bold |
| Size and letter spacing | 16 px, 0.352 px | 16 px, 0.56 px |
| Line height | 28.48 px | 30.4 px |
| Prose | One paragraph with formatting marks | Heading, two paragraphs, list and final paragraph with inline code |

## What ran

[Before](before.json) and [after](after.json) record the two builds, host
processes, executable SHA-256s, page and native revisions, inputs, button
labels, SQLite readback, font requests, rendered glyph counts and PNG hashes.
The collector compares the browser server's `/build` revision and PID to the
checkout and child process, and both pages' build metadata to the checkout.
For Windows it also checks the executable's embedded revision and the digest
of its disposable profile directory before installing a local test key.

The browser used the built `dist` and `vto-web --stand-ins`. The desktop run
used the debug Tauri executable with its embedded screens, a fresh WebView2
profile and a loopback provider. The app's real P23 handler stored each
answer. The desktop provider recorded the selected wording it received.
The collector removed the disposable key through the app when finished.
Both hosts used the repository's local MP4. No live provider was used.

The browser receipt includes the Watch token request's HTTP result. The
native run also called the actual tokenizer with the current account
generation and a stale one. It checked the stale refusal and compared the
current reply with the displayed buttons and original subtitle slices.

For a direct typography comparison the collector then opened the same
seeded answer in History via the app's conversation list and detail reads.
The font observations cover the Watch page during the flow. Neither page
requested an external resource. The bundled files are the static web subsets
from `pretendard@1.3.9` with the [upstream license](../../../../src/ui/visual/fonts/LICENSE.txt).

## Reproduction and revision binding

[Focused results](focused.json) include exact commands, test names, exit
codes, compiler versions and binary hashes. [The collector](focused.mjs)
runs only the affected suites. The ignored live provider test remains
opt-in. All 62 Chromium tests passed. Vitest reported a Vite shutdown
delay after closing the tests and exited with status zero. A process
check found no remaining Vitest or collector process. The repository
round and final verification belong to the server.

From the repository root on Windows with the desktop build prerequisites
in [the development guide](../../../development.md), run these commands
on the source revision. The desktop build also builds the screens.

```text
cargo build --locked -p video-translate-overlay --features app --bin video-translate-overlay --jobs 2
node docs/evidence/subtitle-explainer/typography-selection/focused.mjs
node docs/evidence/subtitle-explainer/typography-selection/capture.mjs
node docs/evidence/subtitle-explainer/typography-selection/check.mjs
```

For the baseline, build the desktop executable and `vto-web` in a detached
checkout of `b947843cb36a` at `artifacts/typo-base`. Copy the two executables
to `artifacts/typo-native-base.exe` and `artifacts/typo-web-base.exe`
respectively and run [the capture script](capture.mjs) with `--before`.
The native builds used Visual Studio 2022 x64, Ninja, Vulkan SDK 1.4.363.1
and a short drive alias for the repository's target directory to keep the
shader compiler's temporary paths within Windows limits.

[The check](check.mjs) verifies ancestry, tree IDs, collector and image
hashes, runtime identities and expected observations. It rejects tracked
changes after the measured revision outside this directory and wiki
metadata, and checks for outstanding changes in the same scope.
