# Subtitle selection and explanation readability

On 2026-12-16 both engines submitted “창발적 속성” at UTF-16 offsets
`[27, 33)`. The same two buttons previously submitted “창발적 속성입니다.”
at `[27, 37)`. The quote above the buttons still shows the original subtitle.

| Engine and view | Before | After |
| --- | --- | --- |
| Chromium 149.0.7827.55 · selection | [Original chips](chromium-chips-before.png) | [Trimmed chips](chromium-chips-after.png) |
| Chromium · explanation | [Original prose](chromium-prose-before.png) | [Structured prose](chromium-prose-after.png) |
| Windows WebView2 159.0.4402.55 · selection | [Original chips](webview2-chips-before.png) | [Trimmed chips](webview2-chips-after.png) |
| Windows WebView2 · explanation | [Original prose](webview2-prose-before.png) | [Structured prose](webview2-prose-after.png) |

## Reading the captures

The cue at 2:03 was “이 블록을 n번 쌓고 선형 레이어를 추가한 뒤, 창발적 속성입니다.”
The picker kept ten buttons in order. “블록을”, “레이어를” and “뒤,” became
“블록”, “레이어” and “뒤”. Selecting across these words still uses the
original intervening characters. The explanation uses one prose block with
a heading, two paragraphs, bold text, a list and inline code.

| Computed style in both engines | Before | After |
| --- | --- | --- |
| Body size | 16 px | 16 px |
| Letter spacing | 0.352 px (0.022 em) | 0.56 px (0.035 em) |
| Line height | 28.48 px (1.78) | 30.4 px (1.9) |

Playwright blocked requests outside the local origin during reload and
capture. Neither engine attempted an external request. After the fonts
loaded, CDP `CSS.getPlatformFontsForNode` reported 46 glyphs from
`Pretendard-Regular` and six from `Pretendard-Bold` in the first paragraph
in each engine. Both faces reported `isCustomFont: true`. The two WOFF2
files are the static web subsets from `pretendard@1.3.9` with the
[upstream license](../../../../src/ui/visual/fonts/LICENSE.txt).

## Method and limits

A temporary Vite fixture mounted the application's `Explainer.svelte` with
`dock="rail"`, `app.css` and a fixed player session in a 444 × 840 CSS pixel
container. The baseline used `Explainer.svelte`, `types.ts` and `Answer.svelte`
from `b947843`. The second build used the changes in this branch.
Playwright drove Chromium and the installed WebView2 runtime in a WinForms
host over CDP with a fresh profile. The captures show the reader component.

The fixture opened selection, clicked the last two chips, captured the rail,
clicked 선택한 부분 설명 and captured the answer after `document.fonts.ready`.
The new picker called the real `POST /subtitles/tokenize` on loopback
`vto-web --stand-ins` with an isolated data directory. The fixture recorded
the outgoing P23 range and supplied a fixed answer locally. There was no
paid request. The separate Tauri contract test
`local_chips_and_saved_explanations_resolve_the_same_utf16_suffix` exercises
P23 persistence, restart, replay, conflicts, P24 and site refusal.
