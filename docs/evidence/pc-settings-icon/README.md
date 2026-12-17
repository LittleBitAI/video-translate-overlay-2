# PC Settings gear and the centered 680 px Settings column

On PC (768 px and wider) Settings left the left navigation tabs: 영상 and 보관함
are the only tabs there, and a 44 px gear link to `/preferences` sits at the far
right of the top bar with `aria-label="설정"` and `aria-current="page"` when
current. Phones keep the three-tab bottom bar. `/preferences` is now one
centered column at most 680 px wide, with the Gemini key, the YouTube session,
the Google app account and the update section stacked in that order.

## Tested head and environment

- Source commit: `21374d3a772364d5e1f99ed893d945e615412e5d`
  (`fix-pc-settings-icon-and-layout`).
- Environment: Windows 11 Home 10.0.26200, rustc 1.98.1 (48a229cea
  2026-09-01), cargo 1.98.1 (797e8a9bc 2026-08-05), Node v24.18.0,
  Playwright 1.61.0, Chromium 149.0.7827.55, WebView2 159.0.4402.55.
- The two binaries that answered the runs, built at that commit:
  `vto-web.exe` `3c0d3b3820a142f065bf6e77c2f53f7f290a16fed8b8aaa17790a4903566ee8f`
  and the Windows app `video-translate-overlay.exe`
  `4a3e7eb5fd07612e3d9d3a038fe5e2f2e2011dd3bb784c62eacf50c9737e84b7`
  (`--features app`, `CARGO_TARGET_DIR=C:/vto35`, `CARGO_PROFILE_DEV_DEBUG=0`).
- Every command below ran at that commit. This README, the receipts and the
  PNGs are added in a documentation-only commit after it; no application, test
  or script file changed between them.

## Receipts on disk

| File | What it holds |
| --- | --- |
| [receipts/browser.json](receipts/browser.json) | `settings-icon-layout.mjs` Chromium receipt: head `21374d3`, the three sizes, the menu and Settings boxes of `/` and `/preferences`, zero console errors |
| [receipts/windows.json](receipts/windows.json) | The same run on the Windows WebView2 app: screen head and native build head at `21374d3`, the wide window at a real 1280×720 client, 1920×1080 and 384×854 emulated |
| [receipts/layout-browser.json](receipts/layout-browser.json) | `frontend-layout.mjs` browser receipt at `21374d3`: 610 expected/observed assertions across 768×760, 800×760, 1024×760, 1280×720, 1920×1080 and 384×854, 31 request rows |
| [receipts/ui-settings.log](receipts/ui-settings.log) | Vitest output for `tests/ui/preferences.test.ts`, `library-layout.test.ts` and `watch.test.ts`: 3 files, 123 tests passed |
| [receipts/ui-all.log](receipts/ui-all.log) | `npm run test:ui`: 17 files, 360 tests passed |
| [receipts/unit-sync.log](receipts/unit-sync.log), [receipts/unit-summary.log](receipts/unit-summary.log) | `cargo test --lib sync`: 59 passed, 381 filtered out; `--lib summary`: 27 passed, 413 filtered out |
| [receipts/summary-sync-evidence.log](receipts/summary-sync-evidence.log) | `node scripts/verification/summary-sync-evidence.mjs --round` |
| [receipts/settings-run.log](receipts/settings-run.log), [receipts/frontend-layout-run.log](receipts/frontend-layout-run.log) | Raw output of the two verification scripts |
| [receipts/build.log](receipts/build.log) | `npm run build`, the `vto-web` build and the Windows app build at the head |

## Focused checks

| Command | Result |
| --- | --- |
| `cargo test --locked -p video-translate-overlay --lib sync --jobs 2` | 59 passed; 381 filtered out |
| `cargo test --locked -p video-translate-overlay --lib summary --jobs 2` | 27 passed; 413 filtered out |
| `node scripts/verification/summary-sync-evidence.mjs --round` | `Summary sync native receipt verified for c81ea98916ad35508f262bd74f17fecb1272ade7 at 21374d3a772364d5e1f99ed893d945e615412e5d: 1 Windows request, 0 Galaxy requests, 6.6993625 KRW.` |
| `npx vitest run -c vitest.ui.config.ts tests/ui/preferences.test.ts tests/ui/library-layout.test.ts tests/ui/watch.test.ts` | 3 files, 123 tests passed |
| `npm run test:ui` | 17 files, 360 tests passed |
| `node scripts/verification/frontend-layout.mjs` | `PASS browser 21374d3a772364d5e1f99ed893d945e615412e5d 31 requests 610 assertions` |
| `node scripts/verification/settings-icon-layout.mjs artifacts/settings-icon C:/vto35/debug/video-translate-overlay.exe` | `PASS browser 21374d3... 3 sizes 149.0.7827.55`; `PASS windows 21374d3... 3 sizes 159.0.4402.55` |

## Measurements at 1280×720, 1920×1080 and 384×854

The box values are CSS px read from `getBoundingClientRect()` in the live
document; `centered` is the distance between the Settings column's centre and
the page's centre. Both hosts report zero horizontal overflow
(`scrollWidth <= clientWidth` for `html`, `body` and `main`), a shortest target
of at least 44 px on every sampled control, and zero console errors.

| Host | Size | Settings column x, width | Centered | Key field | Settings gear x, y, size | Current | Overflow | Shortest target |
| --- | --- | --- | ---: | --- | --- | --- | ---: | ---: |
| Chromium | 1280×720 | 292.5, 680 | 0 | 512×44 | 1205, 4, 44×44 | `aria-current="page"`, blue tint | 0 | 44 |
| Chromium | 1920×1080 | 612.5, 680 | 0 | 512×44 | 1845, 4, 44×44 | `aria-current="page"`, blue tint | 0 | 44 |
| Chromium | 384×854 | 0, 384 | 0 | 352×44 | hidden | bottom tab `aria-current="page"` | 0 | 44 |
| WebView2 | 1280×720 | 292.5, 680 | 0 | 512×44 | 1205, 4, 44×44 | `aria-current="page"`, blue tint | 0 | 44 |
| WebView2 | 1920×1080 | 612.5, 680 | 0 | 512×44 | 1845, 4, 44×44 | `aria-current="page"`, blue tint | 0 | 44 |
| WebView2 | 384×854 | 0, 369 | 0 | 337×44 | hidden | bottom tab `aria-current="page"` | 0 | 44 |

On the empty Watch screen at 1280 and 1920 the left navigation shows exactly
영상 and 보관함; the gear sits 16 px from the page's right edge, is 44×44 and
has a transparent background until it is current, when it carries
`aria-current="page"` and `rgba(79, 140, 255, 0.16)` with the blue border. At
384 the gear has zero size and the fixed bottom bar holds the three tabs
(영상, 보관함, 설정) with 설정 current on `/preferences`. The Settings sections
share the column's edges (x = column + 16, right = column right − 16), stack in
the order Gemini key, YouTube sign-in, Google app account, app updates, and
the key field stays 512 px wide rather than stretching with the window.

The 384 WebView2 column is 369 px wide because the native vertical scrollbar
reserves 15 px; Chromium headless uses overlay scrollbars, so its column is the
full 384 px. The WebView2 Settings column is 84 px taller than Chromium's
because the two hosts hold different states: `vto-web --stand-ins` reads the
seeded stand-in key (a masked saved key, no missing-key hint) while the
Windows app's credential store is empty (the hint line adds 32 px) and its
Google account section shows the sign-in button (52 px).

## Captures

| Capture | Confirms |
| --- | --- |
| [browser-1280x720-watch](shots/browser-1280x720-watch.png) | Two left tabs and the quiet gear at 1280×720 |
| [browser-1280x720-settings](shots/browser-1280x720-settings.png) | Centered 680 px Settings column with the active gear |
| [browser-1920x1080-watch](shots/browser-1920x1080-watch.png) | The gear at the far right of a 1920 px top bar |
| [browser-1920x1080-settings](shots/browser-1920x1080-settings.png) | 680 px column centered across 1920 px, 512 px key field |
| [browser-384x854-watch](shots/browser-384x854-watch.png) | Three-tab bottom bar, no gear on phones |
| [browser-384x854-settings](shots/browser-384x854-settings.png) | Stacked phone Settings, 352 px field |
| [windows-1280x720-watch](shots/windows-1280x720-watch.png) | The same menu in the Windows WebView2 app |
| [windows-1280x720-settings](shots/windows-1280x720-settings.png) | WebView2 Settings column and active gear |
| [windows-1920x1080-watch](shots/windows-1920x1080-watch.png) | Emulated 1920×1080 in WebView2 |
| [windows-1920x1080-settings](shots/windows-1920x1080-settings.png) | Emulated 1920×1080 Settings column |
| [windows-384x854-watch](shots/windows-384x854-watch.png) | Emulated phone menu in WebView2 |
| [windows-384x854-settings](shots/windows-384x854-settings.png) | Emulated phone Settings in WebView2 |

## Method and limits

`scripts/verification/settings-icon-layout.mjs` drove both hosts: `vto-web
--stand-ins` in Chromium for the browser sizes, and the Windows app through
WebView2 CDP. The Windows window was resized to a real 1280×720 client with
`scripts/verification/layout-window.py`; the 1920×1080 and 384×854 sizes were
CSS viewport emulation on the same page. Each size started from the empty
Watch screen, read the menu, opened `/preferences` by clicking the accessible
link named 설정 (the gear on PC, the third tab on phones), read the column and
captured both screens. `scripts/verification/frontend-layout.mjs` ran as the
broader browser sweep and passed all 610 assertions, including the Settings
column and menu checks at 768×760, 800×760, 1024×760, 1280×720, 1920×1080 and
384×854.

The Windows branch of `frontend-layout.mjs` stops later at its
`child player owns subtitles` assertion, which expects no `.script-grid` in the
main document during native child playback. The main screen has published the
remote player's cues to the lecture dock since #38 (`(!remote || !!nativeReport)`
in `src/ui/Overlay.svelte`), and this change does not touch Watch, Stage or
Overlay, so that assertion already fails at the base commit `f96216a`; the
focused script above covers the WebView2 measurements this change requires.

No paid Gemini call, real YouTube request or physical handset was exercised:
the hosts used vto-web's stand-ins, the phone sizes are CSS viewports, and the
Windows 1920×1080 and 384×854 sizes are emulated viewports.
